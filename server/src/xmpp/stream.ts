import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type net from 'node:net';
import tls from 'node:tls';
import { StringDecoder } from 'node:string_decoder';
import { Parser, xml, type Element } from '@xmpp/xml';

export const NS = {
  client: 'jabber:client',
  server: 'jabber:server',
  stream: 'http://etherx.jabber.org/streams',
  streams: 'urn:ietf:params:xml:ns:xmpp-streams',
  stanzas: 'urn:ietf:params:xml:ns:xmpp-stanzas',
  tls: 'urn:ietf:params:xml:ns:xmpp-tls',
  sasl: 'urn:ietf:params:xml:ns:xmpp-sasl',
  bind: 'urn:ietf:params:xml:ns:xmpp-bind',
  session: 'urn:ietf:params:xml:ns:xmpp-session',
  roster: 'jabber:iq:roster',
  dialback: 'jabber:server:dialback',
  dialbackFeature: 'urn:xmpp:features:dialback',
  discoInfo: 'http://jabber.org/protocol/disco#info',
  discoItems: 'http://jabber.org/protocol/disco#items',
  ping: 'urn:xmpp:ping',
  version: 'jabber:iq:version',
  vcard: 'vcard-temp',
  delay: 'urn:xmpp:delay',
} as const;

export { xml, type Element };

export const newId = () => crypto.randomBytes(8).toString('hex');

/**
 * One XML stream over a TCP (optionally TLS-upgraded) socket: parses incoming stanzas, writes
 * outgoing ones, counts traffic, enforces a stanza size limit and supports stream restarts.
 */
export class XmppStream extends EventEmitter<{
  streamStart: [attrs: Record<string, string>];
  stanza: [el: Element];
  streamEnd: [];
  close: [];
}> {
  readonly id = newId();
  socket: net.Socket;
  secure = false;
  closed = false;
  bytesIn = 0;
  bytesOut = 0;
  stanzasIn = 0;
  stanzasOut = 0;
  readonly since = new Date();
  lastActivity = Date.now();
  readonly remoteAddress: string;
  /** Prefix for raw traffic logging (XMPP_DEBUG), or null. */
  debugLabel: string | null = null;
  private parser!: Parser;
  private decoder = new StringDecoder('utf8');
  private bytesInStanza = 0;

  constructor(
    socket: net.Socket,
    private readonly maxStanzaBytes: number,
  ) {
    super();
    this.socket = socket;
    this.remoteAddress = (socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    socket.setKeepAlive(true, 30_000);
    this.attach(socket);
    this.restart();
  }

  private attach(socket: net.Socket) {
    socket.on('data', (d: Buffer) => this.onData(d));
    socket.on('error', () => this.onClose());
    socket.on('close', () => this.onClose());
  }

  /** Starts a fresh XML parser, as required after STARTTLS and SASL success. */
  restart() {
    const parser = new Parser();
    parser.on('start', (el: Element) => this.emit('streamStart', el.attrs as Record<string, string>));
    parser.on('element', (el: Element) => {
      this.stanzasIn++;
      this.bytesInStanza = 0;
      this.emit('stanza', el);
    });
    parser.on('end', () => this.emit('streamEnd'));
    parser.on('error', () => this.fail('not-well-formed'));
    this.parser = parser;
    this.decoder = new StringDecoder('utf8');
  }

  private onData(d: Buffer) {
    if (this.closed) return;
    this.bytesIn += d.length;
    this.bytesInStanza += d.length;
    if (this.debugLabel) console.log(`[xmpp ${this.debugLabel} <<] ${d.toString('utf8')}`);
    this.lastActivity = Date.now();
    if (this.bytesInStanza > this.maxStanzaBytes) return this.fail('policy-violation', 'Stanza too large');
    try {
      const parser = this.parser;
      parser.write(this.decoder.write(d));
      // Whitespace keep-alives are attached to the stream root; don't let them pile up.
      const root = (parser as unknown as { root?: Element }).root;
      if (root) root.children.length = 0;
    } catch {
      this.fail('not-well-formed');
    }
  }

  private onClose() {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.emit('close');
  }

  writeRaw(text: string) {
    if (this.closed || this.socket.destroyed) return;
    this.bytesOut += Buffer.byteLength(text);
    if (this.debugLabel) console.log(`[xmpp ${this.debugLabel} >>] ${text}`);
    this.lastActivity = Date.now();
    this.socket.write(text);
  }

  send(el: Element) {
    this.stanzasOut++;
    this.writeRaw(el.toString());
  }

  /** Writes our stream header. */
  open(attrs: Record<string, string>) {
    const a = Object.entries({ 'xmlns:stream': NS.stream, version: '1.0', 'xml:lang': 'en', ...attrs })
      .map(([k, v]) => `${k}='${xml.escapeXML(v)}'`)
      .join(' ');
    this.writeRaw(`<?xml version='1.0'?><stream:stream ${a}>`);
  }

  /** Sends a stream error and closes the stream (RFC 6120 §4.9). */
  fail(condition: string, text?: string) {
    if (this.closed) return;
    const err = xml('stream:error', {}, xml(condition, { xmlns: NS.streams }), text ? xml('text', { xmlns: NS.streams }, text) : null);
    this.writeRaw(err.toString() + '</stream:stream>');
    this.end();
  }

  end() {
    if (this.closed) return;
    this.writeRaw('</stream:stream>');
    this.socket.end();
    setTimeout(() => this.onClose(), 2000).unref();
  }

  /** Server side of STARTTLS: wraps the socket in TLS and expects a new stream header. */
  upgradeToTls(context: tls.SecureContext) {
    const raw = this.socket;
    raw.removeAllListeners('data');
    const secure = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
    this.socket = secure;
    this.secure = true;
    this.attach(secure);
    this.restart();
  }
}

/** `<error>` child for a stanza error reply. */
export function stanzaError(type: 'cancel' | 'modify' | 'auth' | 'wait', condition: string, text?: string): Element {
  return xml('error', { type }, xml(condition, { xmlns: NS.stanzas }), text ? xml('text', { xmlns: NS.stanzas }, text) : null);
}

/** Builds an error reply to `el` (to/from swapped, original children kept as RFC 6120 allows). */
export function errorReply(el: Element, type: 'cancel' | 'modify' | 'auth' | 'wait', condition: string, text?: string): Element {
  const reply = xml(el.name, { type: 'error', id: el.attrs.id, to: el.attrs.from, from: el.attrs.to });
  reply.append(stanzaError(type, condition, text));
  return reply;
}

export function bareJid(jid: string | undefined): string {
  if (!jid) return '';
  const i = jid.indexOf('/');
  return (i >= 0 ? jid.slice(0, i) : jid).toLowerCase();
}

export function domainOf(jid: string | undefined): string {
  const bare = bareJid(jid);
  return bare.slice(bare.lastIndexOf('@') + 1);
}
