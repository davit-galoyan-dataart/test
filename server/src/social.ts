/**
 * Friendships, friend requests and user bans. Used by the HTTP API, by local XMPP clients and by
 * federated servers, so every path follows the same rules and emits the same notifications.
 *
 * In XMPP terms a friend request is a presence subscription: request = "subscribe", accept =
 * "subscribed", decline = "unsubscribed", cancel = "unsubscribe". Friendship is always mutual here.
 */
import { areFriends, isBlocked, pair } from './access.js';
import { q, q1, tx } from './db.js';
import { hooks, type SubscriptionType } from './hooks.js';
import { badRequest, conflict, forbidden, notFound } from './http.js';
import { emitToUser } from './realtime.js';

/** Friendship changes also flip whether a personal dialog is writable, so refresh both lists. */
function notifyRelation(...userIds: number[]) {
  emitToUser(userIds, 'friends:changed');
  emitToUser(userIds, 'chats:changed');
  hooks.emit('friends', userIds);
}

function signal(type: SubscriptionType, fromId: number, toId: number, message?: string) {
  hooks.emit('subscription', { type, fromId, toId, message });
}

async function makeFriends(a: number, b: number) {
  await tx(async (c) => {
    await q('DELETE FROM friend_requests WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)', [a, b], c);
    await q('INSERT INTO friendships (user_a, user_b) VALUES ($1, $2) ON CONFLICT DO NOTHING', pair(a, b), c);
  });
}

export async function sendFriendRequest(me: number, target: number, message = ''): Promise<'requested' | 'friends'> {
  if (target === me) throw badRequest('You cannot add yourself');
  if (await isBlocked(me, target)) throw forbidden('You cannot send a friend request to this user');
  if (await areFriends(me, target)) throw conflict('You are already friends');

  // If they already asked us, accepting is the natural outcome.
  if (await q1('SELECT 1 FROM friend_requests WHERE from_id = $1 AND to_id = $2', [target, me])) {
    await makeFriends(me, target);
    notifyRelation(me, target);
    signal('subscribed', me, target);
    return 'friends';
  }
  await q(
    `INSERT INTO friend_requests (from_id, to_id, message) VALUES ($1, $2, $3)
     ON CONFLICT (from_id, to_id) DO UPDATE SET message = EXCLUDED.message, created_at = now()`,
    [me, target, message],
  );
  emitToUser([me, target], 'friends:changed');
  hooks.emit('friends', [me, target]);
  signal('subscribe', me, target, message);
  return 'requested';
}

export async function acceptFriendRequest(me: number, from: number) {
  if (!(await q1('SELECT 1 FROM friend_requests WHERE from_id = $1 AND to_id = $2', [from, me]))) {
    throw notFound('Friend request not found');
  }
  if (await isBlocked(me, from)) throw forbidden('You cannot befriend this user');
  await makeFriends(me, from);
  notifyRelation(me, from);
  signal('subscribed', me, from);
}

export async function declineFriendRequest(me: number, from: number) {
  const r = await q1('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2 RETURNING 1', [from, me]);
  emitToUser([me, from], 'friends:changed');
  hooks.emit('friends', [me, from]);
  if (r) signal('unsubscribed', me, from);
}

export async function cancelFriendRequest(me: number, to: number) {
  const r = await q1('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2 RETURNING 1', [me, to]);
  emitToUser([me, to], 'friends:changed');
  hooks.emit('friends', [me, to]);
  if (r) signal('unsubscribe', me, to);
}

export async function removeFriend(me: number, other: number) {
  const r = await q1('DELETE FROM friendships WHERE user_a = $1 AND user_b = $2 RETURNING 1', pair(me, other));
  notifyRelation(me, other);
  if (r) {
    signal('unsubscribe', me, other);
    signal('unsubscribed', me, other);
  }
}

export async function banUser(me: number, other: number) {
  if (other === me) throw badRequest('You cannot ban yourself');
  if (!(await q1('SELECT 1 FROM users WHERE id = $1', [other]))) throw notFound('User not found');
  await tx(async (c) => {
    await q('INSERT INTO user_bans (banner_id, banned_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me, other], c);
    await q('DELETE FROM friendships WHERE user_a = $1 AND user_b = $2', pair(me, other), c);
    await q('DELETE FROM friend_requests WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)', [me, other], c);
  });
  notifyRelation(me, other);
  signal('unsubscribe', me, other);
  signal('unsubscribed', me, other);
}

export async function unbanUser(me: number, other: number) {
  await q('DELETE FROM user_bans WHERE banner_id = $1 AND banned_id = $2', [me, other]);
  notifyRelation(me, other);
}

// ---- inbound from XMPP (local Jabber clients and federated servers) ---------------------------

/**
 * Applies a subscription stanza `type` sent by `from` to `to`. Mirrors the HTTP actions but is
 * lenient: stanzas that don't apply (duplicates, unknown requests) are ignored instead of failing.
 */
export async function applySubscription(type: SubscriptionType, from: number, to: number, message = '') {
  if (from === to) return;
  switch (type) {
    case 'subscribe': {
      if (await isBlocked(from, to)) return;
      if (await areFriends(from, to)) {
        signal('subscribed', to, from); // already friends: confirm, as XMPP servers expect
        return;
      }
      await sendFriendRequest(from, to, message).catch(() => {});
      return;
    }
    case 'subscribed': {
      // Only meaningful as an answer to a request `to` sent to `from`.
      if (await q1('SELECT 1 FROM friend_requests WHERE from_id = $1 AND to_id = $2', [to, from])) {
        if (await isBlocked(from, to)) return;
        await makeFriends(from, to);
        notifyRelation(from, to);
        signal('subscribed', from, to);
      }
      return;
    }
    case 'unsubscribe':
    case 'unsubscribed': {
      const changed = await tx(async (c) => {
        const f = await q('DELETE FROM friendships WHERE user_a = $1 AND user_b = $2 RETURNING 1', pair(from, to), c);
        const r = await q(
          'DELETE FROM friend_requests WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1) RETURNING 1',
          [from, to],
          c,
        );
        return f.length + r.length > 0;
      });
      if (changed) {
        notifyRelation(from, to);
        signal(type, from, to);
      }
      return;
    }
  }
}
