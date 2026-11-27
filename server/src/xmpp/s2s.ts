/**
 * Server-to-server XMPP (federation). Servers authenticate each other with Server Dialback
 * (XEP-0220): the receiving server calls the sender's authoritative server back to verify a key
 * derived from a per-process secret (XEP-0185). Streams are one-way: we open an outgoing link per
 * remote domain to send, and accept incoming links on port 5269 to receive.
 *
 * The s2s connections are plain TCP: this is meant for a private network between known servers.
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { config } from '../config.js';
import { domainStats, recordS2S, recordS2SError, totals } from './stats.js';
import { bareJid, domainOf, newId, NS, xml, XmppStream, type Element } from './stream.js';

const secretKey = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');

/** XEP-0185 dialback key. */
function dialbackKey(receiving: string, originating: string, streamId: string): string {
  return crypto.createHmac('sha256', secretKey).update(`${receiving} ${originating} ${streamId}`).digest('hex');
}

let inbound: (el: Element, domain: string) => Promise<void> = async () => {};
export function setInboundHandler(fn: (el: Element, domain: string) => Promise<void>) {
  inbound = fn;
}

const ours = () => config.xmpp.domain;
const isFeatures = (el: Element) => el.name === 'stream:features' || el.is('features', NS.stream);
const isStreamError = (el: Element) => el.name === 'stream:error' || el.is('error', NS.stream);

async function resolveServer(domain: string): Promise<{ host: string; port: number }> {
  const fixed = config.xmpp.peers[domain];
  if (fixed) return fixed;
  try {
    const srv = (await dns.resolveSrv(`_xmpp-server._tcp.${domain}`)).sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    if (srv.length) return { host: srv[0].name, port: srv[0].port };
  } catch {
    /* no SRV record: fall back to the domain itself */
  }
  return { host: domain, port: 5269 };
}

function openServerStream(socket: net.Socket, to: string): XmppStream {
  const stream = new XmppStream(socket, config.xmpp.maxStanzaBytes);
  if (config.xmpp.debug) stream.debugLabel = `s2s out ${to}`;
  stream.open({ xmlns: NS.server, 'xmlns:db': NS.dialback, from: ours(), to });
  return stream;
}

function errorText(el: Element): string {
  return el.getChildElements().map((c) => c.name).join(', ') || 'stream error';
}

// ---- outgoing links -----------------------------------------------------------------------------

type LinkState = 'connecting' | 'dialback' | 'ready' | 'closed';

class OutgoingLink {
  state: LinkState = 'closed';
  stream: XmppStream | null = null;
  queue: Element[] = [];
  attempts = 0;
  since = new Date();
  address = '';
  lastError: string | null = null;

  constructor(readonly domain: string) {}

  send(el: Element) {
    if (this.state === 'ready' && this.stream) this.write(el);
    else {
      this.queue.push(el);
      if (this.queue.length > 10_000) this.queue.shift();
    }
  }

  private write(el: Element) {
    const text = el.toString();
    this.stream!.send(el);
    recordS2S('out', this.domain, el.name, el.attrs.type, Buffer.byteLength(text));
  }

  async connect() {
    this.state = 'connecting';
    this.attempts++;
    let addr: { host: string; port: number };
    try {
      addr = await resolveServer(this.domain);
    } catch (e) {
      return this.failed(`DNS: ${(e as Error).message}`);
    }
    this.address = `${addr.host}:${addr.port}`;
    const socket = net.connect(addr.port, addr.host);
    socket.setTimeout(15_000, () => socket.destroy(new Error('connect timeout')));
    socket.once('error', (e) => this.lastError ?? (this.lastError = e.message));
    socket.once('connect', () => {
      socket.setTimeout(0);
      totals.s2sConnectionsOut++;
      const stream = openServerStream(socket, this.domain);
      this.stream = stream;
      let streamId = '';
      let sentResult = false;
      const sendDialback = () => {
        if (sentResult) return;
        sentResult = true;
        this.state = 'dialback';
        stream.send(xml('db:result', { from: ours(), to: this.domain }, dialbackKey(this.domain, ours(), streamId)));
      };
      stream.on('streamStart', (attrs) => {
        streamId = attrs.id ?? '';
        if (attrs.version !== '1.0') sendDialback(); // pre-1.0 servers send no features
      });
      stream.on('stanza', (el) => {
        if (isFeatures(el)) {
          if (el.getChild('starttls', NS.tls)?.getChild('required')) {
            this.lastError = 'remote server requires TLS for federation (not supported)';
            return stream.end();
          }
          return sendDialback();
        }
        if (el.is('result', NS.dialback)) {
          if (el.attrs.type === 'valid') {
            this.state = 'ready';
            this.attempts = 0;
            this.lastError = null;
            domainStats(this.domain).dialbackOk++;
            const queued = this.queue.splice(0);
            queued.forEach((q) => this.write(q));
          } else {
            domainStats(this.domain).dialbackFailed++;
            this.lastError = 'dialback rejected by remote server';
            stream.end();
          }
          return;
        }
        if (isStreamError(el)) this.lastError = errorText(el);
      });
      stream.on('close', () => this.closed());
    });
    socket.once('close', () => {
      if (!this.stream) this.failed(this.lastError ?? 'connection failed');
    });
  }

  private closed() {
    const wasReady = this.state === 'ready';
    this.stream = null;
    if (this.queue.length && !wasReady) return this.failed(this.lastError ?? 'connection closed during dialback');
    this.state = 'closed';
    if (this.queue.length) void this.connect();
  }

  /** Connection or dialback failed: retry with back-off, then give up on what was queued. */
  private failed(reason: string) {
    if (config.xmpp.debug) console.log(`[xmpp] link to ${this.domain} failed: ${reason}`);
    this.state = 'closed';
    this.stream = null;
    recordS2SError(this.domain, reason);
    if (this.attempts < 5 && this.queue.length) {
      setTimeout(() => void this.connect(), 1000 * 2 ** (this.attempts - 1)).unref();
      return;
    }
    if (this.queue.length) recordS2SError(this.domain, `dropped ${this.queue.length} stanza(s) after ${this.attempts} attempts`);
    this.queue = [];
    this.attempts = 0;
  }

  close() {
    this.stream?.end();
  }
}

const outgoing = new Map<string, OutgoingLink>();

/** Sends a stanza to another server; the destination is taken from its "to" attribute. */
export function sendToRemote(el: Element) {
  const domain = domainOf(el.attrs.to);
  if (!domain || domain === ours() || !config.xmpp.federation) return;
  let link = outgoing.get(domain);
  if (!link) outgoing.set(domain, (link = new OutgoingLink(domain)));
  link.send(el);
  if (link.state === 'closed' && link.queue.length) void link.connect();
}

// ---- incoming links -----------------------------------------------------------------------------

/** Asks `domain`'s authoritative server whether `key` is one it issued for our stream `streamId`. */
async function verifyKey(domain: string, streamId: string, key: string): Promise<boolean> {
  const addr = await resolveServer(domain).catch(() => null);
  if (!addr) return false;
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(addr.port, addr.host);
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve(ok);
      socket.end();
      setTimeout(() => socket.destroy(), 1000).unref();
    };
    socket.setTimeout(15_000, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
    socket.once('connect', () => {
      const stream = openServerStream(socket, domain);
      let asked = false;
      const ask = () => {
        if (asked) return;
        asked = true;
        stream.send(xml('db:verify', { from: ours(), to: domain, id: streamId }, key));
      };
      stream.on('streamStart', (attrs) => attrs.version !== '1.0' && ask());
      stream.on('stanza', (el) => {
        if (isFeatures(el)) return ask();
        if (el.is('verify', NS.dialback) && el.attrs.id === streamId) finish(el.attrs.type === 'valid');
      });
    });
  });
}

class IncomingLink {
  readonly stream: XmppStream;
  readonly streamId = newId();
  /** Domains that passed dialback on this stream and may send stanzas over it. */
  readonly verified = new Set<string>();
  verifyOnly = true;
  /**
   * Stanzas between the same two users are handled in arrival order (so a conversation keeps its
   * order); different conversations are handled concurrently.
   */
  private queues = new Map<string, Promise<void>>();

  constructor(socket: net.Socket) {
    totals.s2sConnectionsIn++;
    this.stream = new XmppStream(socket, config.xmpp.maxStanzaBytes);
    if (config.xmpp.debug) this.stream.debugLabel = `s2s in ${this.stream.remoteAddress}`;
    this.stream.on('streamStart', (attrs) => {
      this.stream.open({ xmlns: NS.server, 'xmlns:db': NS.dialback, id: this.streamId, from: ours() });
      if (attrs.to && attrs.to.toLowerCase() !== ours()) return this.stream.fail('host-unknown');
      if (attrs.version === '1.0') this.stream.send(xml('stream:features', {}, xml('dialback', { xmlns: NS.dialbackFeature }, xml('errors'))));
    });
    this.stream.on('stanza', (el) => {
      if (el.is('result', NS.dialback) || el.is('verify', NS.dialback)) return void this.onStanza(el);
      const key = `${bareJid(el.attrs.from)}|${bareJid(el.attrs.to)}`;
      const next = (this.queues.get(key) ?? Promise.resolve())
        .then(() => this.onStanza(el))
        .catch((e) => console.error('[xmpp] s2s stanza failed', e));
      this.queues.set(key, next);
      void next.then(() => this.queues.get(key) === next && this.queues.delete(key));
    });
    this.stream.on('streamEnd', () => this.stream.end());
    this.stream.on('close', () => incoming.delete(this));
    // A link that never authenticates is dropped.
    setTimeout(() => this.verified.size === 0 && !this.verifyOnly && this.stream.fail('connection-timeout'), 60_000).unref();
  }

  private async onStanza(el: Element) {
    if (el.is('result', NS.dialback)) {
      // A server wants to send to us: check its key with its authoritative server.
      this.verifyOnly = false;
      const remote = (el.attrs.from ?? '').toLowerCase();
      const ok = remote !== '' && el.attrs.to?.toLowerCase() === ours() && (await verifyKey(remote, this.streamId, el.getText().trim()));
      this.stream.send(xml('db:result', { from: ours(), to: remote, type: ok ? 'valid' : 'invalid' }));
      if (ok) {
        this.verified.add(remote);
        domainStats(remote).dialbackOk++;
      } else {
        domainStats(remote).dialbackFailed++;
        recordS2SError(remote, 'incoming dialback failed');
        this.stream.end();
      }
      return;
    }
    if (el.is('verify', NS.dialback)) {
      // We are the authoritative server: was this key issued by us?
      const from = (el.attrs.from ?? '').toLowerCase();
      const valid = el.getText().trim() === dialbackKey(from, ours(), el.attrs.id ?? '');
      this.stream.send(xml('db:verify', { from: ours(), to: from, id: el.attrs.id, type: valid ? 'valid' : 'invalid' }));
      return;
    }
    const domain = domainOf(el.attrs.from);
    if (!this.verified.has(domain)) return this.stream.fail('not-authorized');
    recordS2S('in', domain, el.name, el.attrs.type, Buffer.byteLength(el.toString()));
    await inbound(el, domain);
  }
}

const incoming = new Set<IncomingLink>();

export function s2sSnapshot() {
  const out = [...outgoing.values()]
    .filter((l) => l.state !== 'closed' || l.queue.length)
    .map((l) => ({
      direction: 'out' as const,
      domain: l.domain,
      address: l.address,
      state: l.state,
      queued: l.queue.length,
      since: l.stream?.since.toISOString() ?? null,
      stanzasIn: l.stream?.stanzasIn ?? 0,
      stanzasOut: l.stream?.stanzasOut ?? 0,
      bytesIn: l.stream?.bytesIn ?? 0,
      bytesOut: l.stream?.bytesOut ?? 0,
      lastError: l.lastError,
    }));
  const inc = [...incoming]
    .filter((l) => l.verified.size)
    .map((l) => ({
      direction: 'in' as const,
      domain: [...l.verified].join(', '),
      address: l.stream.remoteAddress,
      state: 'ready',
      queued: 0,
      since: l.stream.since.toISOString(),
      stanzasIn: l.stream.stanzasIn,
      stanzasOut: l.stream.stanzasOut,
      bytesIn: l.stream.bytesIn,
      bytesOut: l.stream.bytesOut,
      lastError: null,
    }));
  return [...out, ...inc];
}

export async function startS2S() {
  const server = net.createServer((socket) => incoming.add(new IncomingLink(socket)));
  server.on('error', (e) => console.error('[xmpp] s2s listener error', e));
  await new Promise<void>((resolve) => server.listen(config.xmpp.s2sPort, resolve));
  // Close outgoing links that have been idle for a while.
  setInterval(() => {
    for (const link of outgoing.values()) {
      if (link.state === 'ready' && link.stream && Date.now() - link.stream.lastActivity > 10 * 60_000) link.close();
    }
  }, 60_000).unref();
  console.log(`[xmpp] federation on :${config.xmpp.s2sPort}`);
}
