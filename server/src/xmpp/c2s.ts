/**
 * Client-to-server XMPP (RFC 6120): Jabber clients connect on port 5222, upgrade with STARTTLS,
 * authenticate with SASL PLAIN using their chat username and password, and bind a resource.
 * Everything after that (roster, presence, messages) is handled by core.ts.
 */
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { generate } from 'selfsigned';
import { verifyPassword } from '../auth.js';
import { config } from '../config.js';
import { q1 } from '../db.js';
import { totals } from './stats.js';
import { NS, newId, xml, XmppStream, type Element } from './stream.js';

export class C2SSession {
  readonly stream: XmppStream;
  authed = false;
  bound = false;
  userId = 0;
  username = '';
  resource = '';
  available = false;
  show = '';
  rosterRequested = false;
  /** Roster as last sent to the client: bare JID -> "subscription/ask", for computing pushes. */
  roster = new Map<string, string>();
  private authFailures = 0;
  /** Stanzas of one connection are handled strictly in order (message order, auth before use). */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    socket: net.Socket,
    private readonly tlsContext: tls.SecureContext | null,
    private readonly onReady: (s: C2SSession) => void,
    private readonly onStanza: (s: C2SSession, el: Element) => Promise<void>,
    private readonly onGone: (s: C2SSession) => void,
  ) {
    this.stream = new XmppStream(socket, config.xmpp.maxStanzaBytes);
    this.stream.on('streamStart', (attrs) => this.onStreamStart(attrs));
    this.stream.on('stanza', (el) => {
      this.queue = this.queue.then(() => this.onElement(el)).catch((e) => this.internalError(e));
    });
    this.stream.on('streamEnd', () => this.stream.end());
    this.stream.on('close', () => this.onGone(this));
    // Unauthenticated connections get a minute to log in.
    setTimeout(() => !this.bound && this.stream.fail('connection-timeout'), 60_000).unref();
  }

  get id() {
    return this.stream.id;
  }
  get bareJid() {
    return `${this.username.toLowerCase()}@${config.xmpp.domain}`;
  }
  get fullJid() {
    return `${this.bareJid}/${this.resource}`;
  }

  send(el: Element) {
    this.stream.send(el);
  }

  private internalError(e: unknown) {
    console.error('[xmpp] c2s error', e);
    this.stream.fail('internal-server-error');
  }

  private onStreamStart(attrs: Record<string, string>) {
    const to = (attrs.to ?? '').toLowerCase();
    this.stream.open({ xmlns: NS.client, id: newId(), from: config.xmpp.domain });
    if (attrs.xmlns !== NS.client) return this.stream.fail('invalid-namespace');
    if (to !== config.xmpp.domain) return this.stream.fail('host-unknown', `This server is ${config.xmpp.domain}`);

    const features = xml('stream:features');
    const tlsMode = config.xmpp.tls;
    if (!this.authed) {
      if (!this.stream.secure && this.tlsContext && tlsMode !== 'off') {
        features.append(xml('starttls', { xmlns: NS.tls }, tlsMode === 'required' ? xml('required') : null));
      }
      if (this.stream.secure || tlsMode !== 'required') {
        features.append(xml('mechanisms', { xmlns: NS.sasl }, xml('mechanism', {}, 'PLAIN')));
      }
    } else {
      features.append(xml('bind', { xmlns: NS.bind }), xml('session', { xmlns: NS.session }, xml('optional')));
    }
    this.stream.send(features);
  }

  private async onElement(el: Element) {
    if (!this.authed) return this.preAuth(el);
    if (!this.bound) {
      if (el.is('iq') && el.getChild('bind', NS.bind)) return this.bind(el);
      if (el.is('iq') && el.getChild('session', NS.session)) return this.send(xml('iq', { type: 'result', id: el.attrs.id }));
      return this.stream.fail('not-authorized');
    }
    await this.onStanza(this, el);
  }

  private async preAuth(el: Element) {
    if (el.is('starttls', NS.tls)) {
      if (!this.tlsContext || this.stream.secure || config.xmpp.tls === 'off') return this.stream.fail('policy-violation');
      this.stream.writeRaw(`<proceed xmlns='${NS.tls}'/>`);
      this.stream.upgradeToTls(this.tlsContext);
      return;
    }
    if (el.is('auth', NS.sasl) || el.is('response', NS.sasl)) {
      if (!this.stream.secure && config.xmpp.tls === 'required') return this.stream.fail('policy-violation', 'STARTTLS first');
      if (el.is('auth') && el.attrs.mechanism !== 'PLAIN') {
        return this.send(xml('failure', { xmlns: NS.sasl }, xml('invalid-mechanism')));
      }
      const payload = el.getText().trim();
      // PLAIN without an initial response: ask for it with an empty challenge.
      if (el.is('auth') && (payload === '' || payload === '=')) return this.stream.writeRaw(`<challenge xmlns='${NS.sasl}'/>`);
      return this.authenticatePlain(payload);
    }
    if (el.is('abort', NS.sasl)) return this.send(xml('failure', { xmlns: NS.sasl }, xml('aborted')));
    this.stream.fail('not-authorized');
  }

  private async authenticatePlain(payload: string) {
    const [, authcid = '', password = ''] = Buffer.from(payload, 'base64').toString('utf8').split('\0');
    // Accept "alice" as well as "alice@domain".
    const at = authcid.lastIndexOf('@');
    const username = at >= 0 && authcid.slice(at + 1).toLowerCase() === config.xmpp.domain ? authcid.slice(0, at) : authcid;
    const user = username
      ? await q1<{ id: number; username: string; password_hash: string }>(
          'SELECT id, username, password_hash FROM users WHERE lower(username) = lower($1) AND remote_jid IS NULL',
          [username],
        )
      : null;
    if (!user || !password || !(await verifyPassword(password, user.password_hash))) {
      totals.c2sAuthFailures++;
      this.send(xml('failure', { xmlns: NS.sasl }, xml('not-authorized')));
      if (++this.authFailures >= 3) this.stream.end();
      return;
    }
    this.authed = true;
    this.userId = user.id;
    this.username = user.username;
    this.stream.writeRaw(`<success xmlns='${NS.sasl}'/>`);
    this.stream.restart();
  }

  private bind(el: Element) {
    const requested = (el.getChild('bind', NS.bind)?.getChildText('resource') ?? '').trim().slice(0, 64);
    this.resource = requested.replace(/[\s/]/g, '') || `client-${newId().slice(0, 6)}`;
    this.bound = true;
    this.onReady(this); // may rename the resource on conflict
    this.send(
      xml('iq', { type: 'result', id: el.attrs.id }, xml('bind', { xmlns: NS.bind }, xml('jid', {}, this.fullJid))),
    );
  }
}

// ---- registry -----------------------------------------------------------------------------------

const sessions = new Map<string, C2SSession>();
const byUser = new Map<number, Set<C2SSession>>();

export function sessionsOf(userId: number): C2SSession[] {
  return [...(byUser.get(userId) ?? [])];
}

export function sessionByFullJid(jid: string): C2SSession | undefined {
  const lower = jid.toLowerCase();
  for (const s of sessions.values()) if (s.bound && s.fullJid.toLowerCase() === lower) return s;
  return undefined;
}

export function c2sSnapshot() {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    jid: s.bound ? s.fullJid : null,
    username: s.authed ? s.username : null,
    ip: s.stream.remoteAddress,
    secure: s.stream.secure,
    available: s.available,
    show: s.show,
    since: s.stream.since.toISOString(),
    stanzasIn: s.stream.stanzasIn,
    stanzasOut: s.stream.stanzasOut,
    bytesIn: s.stream.bytesIn,
    bytesOut: s.stream.bytesOut,
  }));
}

async function loadTlsContext(): Promise<tls.SecureContext | null> {
  if (config.xmpp.tls === 'off') return null;
  if (config.xmpp.tlsCert && config.xmpp.tlsKey) {
    return tls.createSecureContext({ cert: fs.readFileSync(config.xmpp.tlsCert), key: fs.readFileSync(config.xmpp.tlsKey) });
  }
  // No certificate configured: generate a self-signed one for the XMPP domain.
  // (selfsigned adds a DNS subjectAltName matching the common name.)
  const pems = await generate([{ name: 'commonName', value: config.xmpp.domain }], { keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(Date.now() + 10 * 365 * 86_400_000) });
  console.log('[xmpp] using a self-signed TLS certificate for', config.xmpp.domain);
  return tls.createSecureContext({ cert: pems.cert, key: pems.private });
}

export async function startC2S(handlers: {
  ready(s: C2SSession): void;
  stanza(s: C2SSession, el: Element): Promise<void>;
  gone(s: C2SSession): void;
}) {
  const tlsContext = await loadTlsContext();
  const server = net.createServer((socket) => {
    totals.c2sConnections++;
    const session = new C2SSession(
      socket,
      tlsContext,
      (s) => {
        // Resource conflict: keep both sessions, give the new one a unique resource.
        if (sessionsOf(s.userId).some((o) => o.resource === s.resource)) s.resource = `${s.resource}-${newId().slice(0, 4)}`;
        let set = byUser.get(s.userId);
        if (!set) byUser.set(s.userId, (set = new Set()));
        set.add(s);
        handlers.ready(s);
      },
      handlers.stanza,
      (s) => {
        sessions.delete(s.id);
        const set = byUser.get(s.userId);
        if (set?.delete(s)) {
          if (set.size === 0) byUser.delete(s.userId);
          handlers.gone(s);
        }
      },
    );
    sessions.set(session.id, session);
  });
  server.on('error', (e) => console.error('[xmpp] c2s listener error', e));
  await new Promise<void>((resolve) => server.listen(config.xmpp.c2sPort, resolve));
  console.log(`[xmpp] client connections on :${config.xmpp.c2sPort} (${config.xmpp.domain}, TLS ${config.xmpp.tls})`);
}
