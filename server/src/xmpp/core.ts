/**
 * Maps XMPP onto the chat: the roster is the friend list, presence subscriptions are friend
 * requests, one-to-one messages are personal dialogs (stored and shown in the web UI), and chat
 * presence (online / AFK / offline) is XMPP presence (available / away / unavailable).
 *
 * Stanzas come from local Jabber clients (c2s.ts) and from other servers (s2s.ts); changes made in
 * the web UI reach Jabber clients and other servers through the in-process hooks.
 */
import { areFriends, canMessage } from '../access.js';
import { config } from '../config.js';
import { q, q1 } from '../db.js';
import { postDirectText } from '../dm.js';
import { hooks, type SubscriptionType } from '../hooks.js';
import type { HttpError } from '../http.js';
import type { MessageDto } from '../messages.js';
import {
  emitToUser,
  getPresence,
  removeExternalPresence,
  setExternalPresence,
  setRemotePresence,
  type PresenceStatus,
} from '../realtime.js';
import { applySubscription, cancelFriendRequest, removeFriend } from '../social.js';
import { findLocalUser, getUser, jidOf, parseJid, getOrCreateRemoteUser, type UserRef } from '../users.js';
import { sessionByFullJid, sessionsOf, type C2SSession } from './c2s.js';
import { sendToRemote } from './s2s.js';
import { totals } from './stats.js';
import { bareJid, errorReply, NS, xml, type Element } from './stream.js';

const SUBSCRIPTION_TYPES = new Set(['subscribe', 'subscribed', 'unsubscribe', 'unsubscribed']);
const federationOn = () => config.xmpp.federation;

// ---- helpers ------------------------------------------------------------------------------------

async function friendsOf(userId: number): Promise<UserRef[]> {
  return q<UserRef>(
    `SELECT u.id, u.username, u.remote_jid FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END
      WHERE f.user_a = $1 OR f.user_b = $1`,
    [userId],
  );
}

/** Local user for a JID on this domain, or (when federation is on) the mirror of a remote user. */
async function resolveJid(jid: string | undefined, createRemote: boolean): Promise<UserRef | null> {
  const p = jid ? parseJid(jid) : null;
  if (!p || !p.local) return null;
  if (p.domain === config.xmpp.domain) return findLocalUser(p.local);
  if (!federationOn()) return null;
  const bare = `${p.local}@${p.domain}`;
  if (createRemote) return getOrCreateRemoteUser(bare);
  return q1<UserRef>('SELECT id, username, remote_jid FROM users WHERE remote_jid = $1', [bare]);
}

function presenceStanza(from: string, to: string, status: PresenceStatus): Element {
  if (status === 'offline') return xml('presence', { from, to, type: 'unavailable' });
  return xml('presence', { from, to }, status === 'afk' ? xml('show', {}, 'away') : null);
}

const statusFromShow = (show: string | null): PresenceStatus => (show === 'away' || show === 'xa' ? 'afk' : 'online');

function iqResult(el: Element, ...children: Element[]): Element {
  return xml('iq', { type: 'result', id: el.attrs.id, to: el.attrs.from, from: el.attrs.to }, ...children);
}

/** Message text for Jabber clients: replies and attachments are rendered as plain text. */
function renderBody(m: MessageDto): string {
  const lines: string[] = [];
  if (m.replyTo) lines.push(`> ${m.replyTo.authorName ?? 'Deleted user'}: ${m.replyTo.body.split('\n')[0].slice(0, 100)}`);
  if (m.body) lines.push(m.body);
  for (const a of m.attachments) {
    lines.push(`📎 ${a.name} (${Math.max(1, Math.round(a.size / 1024))} KB)${a.comment ? ` — ${a.comment}` : ''}`);
  }
  return lines.join('\n');
}

/** Sends `who`'s current presence to `viewer`, wherever `viewer` is (local Jabber clients or another server). */
function sendPresenceTo(who: UserRef, viewer: UserRef, status = getPresence(who.id)) {
  if (viewer.remote_jid) {
    if (!who.remote_jid && federationOn()) sendToRemote(presenceStanza(jidOf(who), viewer.remote_jid, status));
    return;
  }
  for (const s of sessionsOf(viewer.id)) if (s.available) s.send(presenceStanza(jidOf(who), s.fullJid, status));
}

// ---- roster ------------------------------------------------------------------------------------

interface RosterItem {
  name: string;
  subscription: 'both' | 'none';
  ask?: 'subscribe';
}

async function rosterOf(userId: number): Promise<Map<string, RosterItem>> {
  const items = new Map<string, RosterItem>();
  for (const f of await friendsOf(userId)) items.set(jidOf(f), { name: f.username, subscription: 'both' });
  const outgoing = await q<UserRef>(
    `SELECT u.id, u.username, u.remote_jid FROM friend_requests r JOIN users u ON u.id = r.to_id WHERE r.from_id = $1`,
    [userId],
  );
  for (const u of outgoing) items.set(jidOf(u), { name: u.username, subscription: 'none', ask: 'subscribe' });
  return items;
}

const itemXml = (jid: string, item: RosterItem | null) =>
  item
    ? xml('item', { jid, name: item.name, subscription: item.subscription, ask: item.ask })
    : xml('item', { jid, subscription: 'remove' });
const signature = (i: RosterItem) => `${i.subscription}/${i.ask ?? ''}/${i.name}`;

async function sendRoster(s: C2SSession, el: Element) {
  const roster = await rosterOf(s.userId);
  s.rosterRequested = true;
  s.roster = new Map([...roster].map(([jid, item]) => [jid, signature(item)]));
  s.send(iqResult(el, xml('query', { xmlns: NS.roster }, ...[...roster].map(([jid, item]) => itemXml(jid, item)))));
}

/** Roster pushes (RFC 6121 §2.1.6) so Jabber clients follow friend-list changes made anywhere. */
async function pushRoster(userId: number) {
  const sessions = sessionsOf(userId).filter((s) => s.rosterRequested);
  if (!sessions.length) return;
  const roster = await rosterOf(userId);
  for (const s of sessions) {
    const pushes: Element[] = [];
    for (const [jid, item] of roster) if (s.roster.get(jid) !== signature(item)) pushes.push(itemXml(jid, item));
    for (const jid of s.roster.keys()) if (!roster.has(jid)) pushes.push(itemXml(jid, null));
    for (const item of pushes) {
      s.send(xml('iq', { type: 'set', id: `push-${Math.random().toString(36).slice(2, 10)}`, to: s.fullJid }, xml('query', { xmlns: NS.roster }, item)));
    }
    s.roster = new Map([...roster].map(([jid, item]) => [jid, signature(item)]));
  }
}

// ---- stanzas from local Jabber clients --------------------------------------------------------------

export async function onClientStanza(s: C2SSession, el: Element) {
  el.attrs.from = s.fullJid; // never trust a client-supplied "from"
  try {
    if (el.is('iq')) await clientIq(s, el);
    else if (el.is('message')) await clientMessage(s, el);
    else if (el.is('presence')) await clientPresence(s, el);
    else s.stream.fail('unsupported-stanza-type');
  } catch (e) {
    console.error('[xmpp] failed to handle client stanza', e);
    if (el.attrs.type !== 'error' && el.attrs.type !== 'result') s.send(errorReply(el, 'wait', 'internal-server-error'));
  }
}

async function clientIq(s: C2SSession, el: Element) {
  const type = el.attrs.type;
  const to: string | undefined = el.attrs.to;
  const child = el.getChildElements()[0];
  const toSelfOrServer = !to || to.toLowerCase() === config.xmpp.domain || bareJid(to) === s.bareJid;

  if (!toSelfOrServer) {
    const target = parseJid(to!);
    if (target && target.domain !== config.xmpp.domain) {
      if (federationOn()) return sendToRemote(el);
      if (type === 'get' || type === 'set') s.send(errorReply(el, 'cancel', 'remote-server-not-found'));
      return;
    }
    if (target?.resource) {
      const dest = sessionByFullJid(to!);
      if (dest) return dest.send(el);
    }
    if (type !== 'get' && type !== 'set') return;
    const user = await resolveJid(to, false);
    if (user && type === 'get' && child?.is('vCard', NS.vcard)) {
      return s.send(iqResult(el, xml('vCard', { xmlns: NS.vcard }, xml('NICKNAME', {}, user.username))));
    }
    return s.send(errorReply(el, 'cancel', user ? 'service-unavailable' : 'item-not-found'));
  }

  if (type !== 'get' && type !== 'set') return;
  if (child?.is('query', NS.roster)) return type === 'get' ? sendRoster(s, el) : rosterSet(s, el, child);
  if (child?.is('ping', NS.ping) || child?.is('session', NS.session)) return s.send(iqResult(el));
  if (type === 'get' && child?.is('query', NS.discoInfo)) {
    const server = !to || to.toLowerCase() === config.xmpp.domain;
    return s.send(
      iqResult(
        el,
        xml(
          'query',
          { xmlns: NS.discoInfo },
          server
            ? [
                xml('identity', { category: 'server', type: 'im', name: 'Classic Chat' }),
                ...[NS.discoInfo, NS.discoItems, NS.ping, NS.version, NS.roster, NS.vcard].map((v) => xml('feature', { var: v })),
              ]
            : [xml('identity', { category: 'account', type: 'registered' })],
        ),
      ),
    );
  }
  if (type === 'get' && child?.is('query', NS.discoItems)) return s.send(iqResult(el, xml('query', { xmlns: NS.discoItems })));
  if (type === 'get' && child?.is('query', NS.version)) {
    return s.send(iqResult(el, xml('query', { xmlns: NS.version }, xml('name', {}, 'Classic Chat'), xml('version', {}, '1.0'))));
  }
  if (child?.is('vCard', NS.vcard)) {
    // Profiles are not stored; answer with the nickname so clients have something to show.
    return s.send(type === 'get' ? iqResult(el, xml('vCard', { xmlns: NS.vcard }, xml('NICKNAME', {}, s.username))) : iqResult(el));
  }
  s.send(errorReply(el, 'cancel', 'service-unavailable'));
}

async function rosterSet(s: C2SSession, el: Element, query: Element) {
  const item = query.getChild('item');
  if (!item?.attrs.jid) return s.send(errorReply(el, 'modify', 'bad-request'));
  if (item.attrs.subscription === 'remove') {
    const target = await resolveJid(item.attrs.jid, false);
    if (target) {
      if (await areFriends(s.userId, target.id)) await removeFriend(s.userId, target.id);
      else await cancelFriendRequest(s.userId, target.id);
    }
  }
  // Adding a contact only becomes real with a subscription request (presence type="subscribe").
  s.send(iqResult(el));
}

async function clientMessage(s: C2SSession, el: Element) {
  const type = el.attrs.type;
  if (type === 'error') return;
  if (type === 'groupchat') return s.send(errorReply(el, 'cancel', 'feature-not-implemented', 'Group chat is not supported over XMPP'));
  const target = await resolveJid(el.attrs.to, false);
  if (!target) return s.send(errorReply(el, 'cancel', 'item-not-found', 'Unknown user (add them as a friend first)'));
  if (target.id === s.userId) return;
  const body = el.getChildText('body');
  if (body !== null && body.trim() !== '') {
    try {
      await postDirectText(s.userId, target.id, body, s.id);
      totals.c2sMessagesIn++;
    } catch (e) {
      const status = (e as HttpError).status;
      s.send(errorReply(el, 'cancel', status === 403 ? 'not-allowed' : 'not-acceptable', (e as Error).message));
    }
    return;
  }
  // Body-less messages (chat states, receipts) pass through between people who may talk.
  if (!(await canMessage(s.userId, target.id))) return;
  if (target.remote_jid) {
    if (federationOn()) sendToRemote(el);
    return;
  }
  for (const dest of sessionsOf(target.id)) if (dest.available) dest.send(el);
}

async function clientPresence(s: C2SSession, el: Element) {
  const type: string | undefined = el.attrs.type;
  if (type && SUBSCRIPTION_TYPES.has(type)) {
    const target = await resolveJid(el.attrs.to, type === 'subscribe');
    if (!target || target.id === s.userId) return;
    await applySubscription(type as SubscriptionType, s.userId, target.id, el.getChildText('status') ?? '');
    return;
  }
  if (type === 'probe' || type === 'error' || el.attrs.to) return; // directed presence is not supported
  const key = `xmpp:${s.id}`;
  if (type === 'unavailable') {
    s.available = false;
    removeExternalPresence(s.userId, key);
    return;
  }
  const first = !s.available;
  s.available = true;
  s.show = el.getChildText('show') ?? '';
  setExternalPresence(s.userId, key, statusFromShow(s.show) === 'online');
  if (first) await initialPresence(s);
}

/** First available presence of a session: send friends' presence, pending requests and unread messages. */
async function initialPresence(s: C2SSession) {
  for (const f of await friendsOf(s.userId)) {
    const status = getPresence(f.id);
    if (status !== 'offline') s.send(presenceStanza(jidOf(f), s.fullJid, status));
  }
  const incoming = await q<UserRef & { message: string }>(
    `SELECT u.id, u.username, u.remote_jid, r.message FROM friend_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = $1`,
    [s.userId],
  );
  for (const r of incoming) {
    s.send(xml('presence', { type: 'subscribe', from: jidOf(r), to: s.bareJid }, r.message ? xml('status', {}, r.message) : null));
  }
  await deliverUnread(s);
}

/** Unread personal messages, delivered with their original time (XEP-0203) and then marked read. */
async function deliverUnread(s: C2SSession) {
  const rows = await q<{ id: number; chat_id: number; body: string; created_at: Date; author_id: number }>(
    `SELECT m.id, m.chat_id, m.body, m.created_at, m.author_id
       FROM chat_members cm
       JOIN chats c ON c.id = cm.chat_id AND c.kind = 'dm'
       JOIN messages m ON m.chat_id = c.id AND m.id > cm.last_read_id AND m.author_id IS DISTINCT FROM $1
      WHERE cm.user_id = $1
      ORDER BY m.id LIMIT 500`,
    [s.userId],
  );
  if (!rows.length) return;
  const authors = new Map<number, UserRef | null>();
  const lastByChat = new Map<number, number>();
  for (const r of rows) {
    if (!authors.has(r.author_id)) authors.set(r.author_id, await getUser(r.author_id));
    const author = authors.get(r.author_id);
    if (!author) continue;
    s.send(
      xml(
        'message',
        { type: 'chat', from: jidOf(author), to: s.fullJid, id: `m${r.id}` },
        xml('body', {}, r.body || '📎 (attachment)'),
        xml('delay', { xmlns: NS.delay, from: config.xmpp.domain, stamp: r.created_at.toISOString() }),
      ),
    );
    lastByChat.set(r.chat_id, r.id);
  }
  for (const [chatId, id] of lastByChat) {
    await q('UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE chat_id = $1 AND user_id = $2', [chatId, s.userId, id]);
    emitToUser(s.userId, 'chat:read', { chatId, messageId: id });
  }
}

// ---- stanzas from other servers ---------------------------------------------------------------

export async function onRemoteStanza(el: Element, domain: string) {
  try {
    await remoteStanza(el, domain);
  } catch (e) {
    console.error('[xmpp] failed to handle federated stanza', e);
  }
}

async function remoteStanza(el: Element, domain: string) {
  const type: string | undefined = el.attrs.type;
  const to = parseJid(el.attrs.to ?? '');
  const from = parseJid(el.attrs.from ?? '');
  if (!to || to.domain !== config.xmpp.domain || !from || from.domain !== domain) return;
  const bounce = (t: 'cancel' | 'wait', condition: string, text?: string) => {
    if (type !== 'error' && type !== 'result') sendToRemote(errorReply(el, t, condition, text));
  };

  if (el.is('iq')) {
    if (type === 'result' || type === 'error') {
      const dest = sessionByFullJid(el.attrs.to);
      if (dest) dest.send(el);
      return;
    }
    if (to.resource) {
      const dest = sessionByFullJid(el.attrs.to);
      if (dest) return dest.send(el);
    }
    if (el.getChild('ping', NS.ping)) return sendToRemote(iqResult(el));
    return bounce('cancel', 'service-unavailable');
  }

  if (!from.local) return bounce('cancel', 'not-allowed');
  const local = to.local ? await findLocalUser(to.local) : null;
  if (!local) return bounce('cancel', 'item-not-found');
  const remoteJid = `${from.local}@${from.domain}`;

  if (el.is('presence')) {
    if (type && SUBSCRIPTION_TYPES.has(type)) {
      const remote = await getOrCreateRemoteUser(remoteJid);
      await applySubscription(type as SubscriptionType, remote.id, local.id, el.getChildText('status') ?? '');
      return;
    }
    const remote = await resolveJid(remoteJid, false);
    if (!remote || !(await areFriends(remote.id, local.id))) return;
    if (type === 'probe') return sendPresenceTo(local, remote);
    if (type === 'error') return;
    setRemotePresence(remote.id, type === 'unavailable' ? 'offline' : statusFromShow(el.getChildText('show')));
    return;
  }

  if (el.is('message')) {
    if (type === 'error' || type === 'groupchat') return;
    const remote = await resolveJid(remoteJid, false);
    if (!remote) return bounce('cancel', 'not-allowed', 'You can only message friends');
    const body = el.getChildText('body');
    if (body !== null && body.trim() !== '') {
      try {
        await postDirectText(remote.id, local.id, body);
      } catch (e) {
        bounce('cancel', (e as HttpError).status === 403 ? 'not-allowed' : 'not-acceptable', (e as Error).message);
      }
      return;
    }
    if (await canMessage(remote.id, local.id)) for (const s of sessionsOf(local.id)) if (s.available) s.send(el);
  }
}

// ---- following the chat core -------------------------------------------------------------------

const lastStatus = new Map<number, PresenceStatus>();

async function onPresence(userId: number, status: PresenceStatus) {
  const prev = lastStatus.get(userId) ?? 'offline';
  if (status === 'offline') lastStatus.delete(userId);
  else lastStatus.set(userId, status);
  const user = await getUser(userId);
  if (!user) return;
  for (const f of await friendsOf(userId)) {
    if (f.remote_jid && user.remote_jid) continue; // never relay one server's users to another
    sendPresenceTo(user, f, status);
    // A local user just came online: ask other servers for their friends' current presence.
    if (f.remote_jid && prev === 'offline' && status !== 'offline' && federationOn()) {
      sendToRemote(xml('presence', { type: 'probe', from: jidOf(user), to: f.remote_jid }));
    }
  }
}

async function onDm(e: { authorId: number; peerId: number; chatId: number; message: MessageDto }) {
  const [author, peer] = await Promise.all([getUser(e.authorId), getUser(e.peerId)]);
  if (!author || !peer) return;
  const body = renderBody(e.message);
  if (!body) return;
  if (peer.remote_jid) {
    if (!author.remote_jid && federationOn()) {
      sendToRemote(xml('message', { type: 'chat', from: jidOf(author), to: peer.remote_jid, id: `m${e.message.id}` }, xml('body', {}, body)));
    }
    return;
  }
  let delivered = false;
  for (const s of sessionsOf(peer.id)) {
    if (!s.available) continue;
    s.send(xml('message', { type: 'chat', from: jidOf(author), to: s.fullJid, id: `m${e.message.id}` }, xml('body', {}, body)));
    totals.c2sMessagesOut++;
    delivered = true;
  }
  // Seen in a Jabber client counts as read, so it isn't delivered again as "unread" on next login.
  if (delivered) {
    await q('UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE chat_id = $1 AND user_id = $2', [
      e.chatId,
      peer.id,
      e.message.id,
    ]);
    emitToUser(peer.id, 'chat:read', { chatId: e.chatId, messageId: e.message.id });
  }
}

async function onSubscription(e: { type: SubscriptionType; fromId: number; toId: number; message?: string }) {
  const [from, to] = await Promise.all([getUser(e.fromId), getUser(e.toId)]);
  if (!from || !to) return;
  if (to.remote_jid) {
    if (from.remote_jid || !federationOn()) return;
    sendToRemote(xml('presence', { type: e.type, from: jidOf(from), to: to.remote_jid }, e.message ? xml('status', {}, e.message) : null));
  } else {
    for (const s of sessionsOf(to.id)) {
      if (s.available) s.send(xml('presence', { type: e.type, from: jidOf(from), to: s.bareJid }, e.message ? xml('status', {}, e.message) : null));
    }
  }
  // New friends see each other's presence right away; former friends see each other go offline.
  if (e.type === 'subscribed') {
    sendPresenceTo(from, to);
    sendPresenceTo(to, from);
  } else if (e.type === 'unsubscribed') {
    sendPresenceTo(from, to, 'offline');
    sendPresenceTo(to, from, 'offline');
  }
}

export function onSessionGone(s: C2SSession) {
  removeExternalPresence(s.userId, `xmpp:${s.id}`);
}

export function registerHooks() {
  const safe =
    <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) =>
    (...a: A) =>
      void fn(...a).catch((e) => console.error('[xmpp] hook failed', e));
  hooks.on('presence', safe(onPresence));
  // Per-dialog queue: delivery to Jabber clients and other servers keeps the order messages were stored in.
  const dmQueues = new Map<number, Promise<void>>();
  hooks.on('dm', (e) => {
    const next = (dmQueues.get(e.chatId) ?? Promise.resolve())
      .then(() => onDm(e))
      .catch((err) => console.error('[xmpp] hook failed', err));
    dmQueues.set(e.chatId, next);
    void next.then(() => dmQueues.get(e.chatId) === next && dmQueues.delete(e.chatId));
  });
  hooks.on('subscription', safe(onSubscription));
  hooks.on('friends', safe(async (ids: number[]) => Promise.all(ids.map(pushRoster))));
}
