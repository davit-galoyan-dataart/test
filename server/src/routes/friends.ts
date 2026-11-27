import { Router } from 'express';
import { areFriends, dmKey, isBlocked, pair } from '../access.js';
import { q, q1, tx } from '../db.js';
import { badRequest, conflict, forbidden, intParam, notFound, str, userAuth } from '../http.js';
import { emitToUser, joinChat } from '../realtime.js';

export const friendsRouter = Router();

/** Friendship changes also flip whether a personal dialog is writable, so refresh both lists. */
function notifyRelation(...userIds: number[]) {
  emitToUser(userIds, 'friends:changed');
  emitToUser(userIds, 'chats:changed');
}

friendsRouter.get('/users', async (req, res) => {
  const a = userAuth(req);
  const term = String(req.query.q ?? '').trim().toLowerCase();
  if (!term) return res.json({ users: [] });
  const users = await q(
    `SELECT id, username FROM users WHERE id <> $1 AND starts_with(lower(username), $2) ORDER BY lower(username) LIMIT 20`,
    [a.userId, term],
  );
  res.json({ users });
});

friendsRouter.get('/friends', async (req, res) => {
  const me = userAuth(req).userId;
  const [friends, incoming, outgoing, banned] = await Promise.all([
    q(
      `SELECT u.id, u.username, f.created_at AS since
         FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END
        WHERE f.user_a = $1 OR f.user_b = $1 ORDER BY lower(u.username)`,
      [me],
    ),
    q(
      `SELECT u.id, u.username, r.message, r.created_at FROM friend_requests r JOIN users u ON u.id = r.from_id
        WHERE r.to_id = $1 ORDER BY r.created_at DESC`,
      [me],
    ),
    q(
      `SELECT u.id, u.username, r.message, r.created_at FROM friend_requests r JOIN users u ON u.id = r.to_id
        WHERE r.from_id = $1 ORDER BY r.created_at DESC`,
      [me],
    ),
    q(
      `SELECT u.id, u.username, b.created_at FROM user_bans b JOIN users u ON u.id = b.banned_id
        WHERE b.banner_id = $1 ORDER BY lower(u.username)`,
      [me],
    ),
  ]);
  res.json({ friends, incoming, outgoing, banned });
});

friendsRouter.post('/friends/requests', async (req, res) => {
  const me = userAuth(req).userId;
  const message = str(req.body, 'message', { optional: true, max: 500 });
  let target: { id: number } | null = null;
  if (req.body?.userId !== undefined) {
    target = await q1('SELECT id FROM users WHERE id = $1', [Number(req.body.userId)]);
  } else {
    const username = str(req.body, 'username', { max: 64 });
    target = await q1('SELECT id FROM users WHERE lower(username) = lower($1)', [username]);
  }
  if (!target) throw notFound('User not found');
  if (target.id === me) throw badRequest('You cannot add yourself');
  if (await isBlocked(me, target.id)) throw forbidden('You cannot send a friend request to this user');
  if (await areFriends(me, target.id)) throw conflict('You are already friends');

  // If they already asked us, accepting is the natural outcome.
  const reverse = await q1('SELECT 1 FROM friend_requests WHERE from_id = $1 AND to_id = $2', [target.id, me]);
  if (reverse) {
    await tx(async (c) => {
      await q('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2', [target.id, me], c);
      await q('INSERT INTO friendships (user_a, user_b) VALUES ($1, $2) ON CONFLICT DO NOTHING', pair(me, target.id), c);
    });
    notifyRelation(me, target.id);
    return res.json({ status: 'friends' });
  }
  await q(
    `INSERT INTO friend_requests (from_id, to_id, message) VALUES ($1, $2, $3)
     ON CONFLICT (from_id, to_id) DO UPDATE SET message = EXCLUDED.message, created_at = now()`,
    [me, target.id, message],
  );
  emitToUser([me, target.id], 'friends:changed');
  res.status(201).json({ status: 'requested' });
});

friendsRouter.post('/friends/requests/:userId/accept', async (req, res) => {
  const me = userAuth(req).userId;
  const from = intParam(req, 'userId');
  await tx(async (c) => {
    const r = await q1('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2 RETURNING 1', [from, me], c);
    if (!r) throw notFound('Friend request not found');
    if (await isBlocked(me, from, c)) throw forbidden('You cannot befriend this user');
    await q('INSERT INTO friendships (user_a, user_b) VALUES ($1, $2) ON CONFLICT DO NOTHING', pair(me, from), c);
  });
  notifyRelation(me, from);
  res.json({ ok: true });
});

friendsRouter.post('/friends/requests/:userId/decline', async (req, res) => {
  const me = userAuth(req).userId;
  const from = intParam(req, 'userId');
  await q('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2', [from, me]);
  emitToUser([me, from], 'friends:changed');
  res.json({ ok: true });
});

friendsRouter.delete('/friends/requests/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const to = intParam(req, 'userId');
  await q('DELETE FROM friend_requests WHERE from_id = $1 AND to_id = $2', [me, to]);
  emitToUser([me, to], 'friends:changed');
  res.json({ ok: true });
});

friendsRouter.delete('/friends/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const other = intParam(req, 'userId');
  await q('DELETE FROM friendships WHERE user_a = $1 AND user_b = $2', pair(me, other));
  notifyRelation(me, other);
  res.json({ ok: true });
});

// ---- user-to-user bans ------------------------------------------------------------------------

friendsRouter.post('/bans/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const other = intParam(req, 'userId');
  if (other === me) throw badRequest('You cannot ban yourself');
  if (!(await q1('SELECT 1 FROM users WHERE id = $1', [other]))) throw notFound('User not found');
  await tx(async (c) => {
    await q('INSERT INTO user_bans (banner_id, banned_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [me, other], c);
    await q('DELETE FROM friendships WHERE user_a = $1 AND user_b = $2', pair(me, other), c);
    await q(
      'DELETE FROM friend_requests WHERE (from_id = $1 AND to_id = $2) OR (from_id = $2 AND to_id = $1)',
      [me, other],
      c,
    );
  });
  notifyRelation(me, other);
  res.json({ ok: true });
});

friendsRouter.delete('/bans/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const other = intParam(req, 'userId');
  await q('DELETE FROM user_bans WHERE banner_id = $1 AND banned_id = $2', [me, other]);
  notifyRelation(me, other);
  res.json({ ok: true });
});

// ---- personal dialogs ------------------------------------------------------------------------

/** Returns the dialog with a user, creating it if they are friends and no ban is in place. */
friendsRouter.post('/dialogs/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const other = intParam(req, 'userId');
  if (other === me) throw badRequest('You cannot message yourself');
  const key = dmKey(me, other);
  const existing = await q1<{ id: number }>('SELECT id FROM chats WHERE dm_key = $1', [key]);
  if (existing) return res.json({ chatId: existing.id });

  if (!(await areFriends(me, other)) || (await isBlocked(me, other))) {
    throw forbidden('You can only message friends');
  }
  const chatId = await tx(async (c) => {
    const chat = await q1<{ id: number }>(
      `INSERT INTO chats (kind, dm_key) VALUES ('dm', $1) ON CONFLICT (dm_key) DO UPDATE SET dm_key = EXCLUDED.dm_key RETURNING id`,
      [key],
      c,
    );
    await q(
      `INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`,
      [chat!.id, me, other],
      c,
    );
    return chat!.id;
  });
  joinChat(me, chatId);
  joinChat(other, chatId);
  emitToUser([me, other], 'chats:changed');
  res.status(201).json({ chatId });
});
