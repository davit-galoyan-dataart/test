import { Router } from 'express';
import { q } from '../db.js';
import { getOrCreateDialog } from '../dm.js';
import { intParam, notFound, str, userAuth } from '../http.js';
import {
  acceptFriendRequest,
  banUser,
  cancelFriendRequest,
  declineFriendRequest,
  removeFriend,
  sendFriendRequest,
  unbanUser,
} from '../social.js';
import { getUser, resolveHandle } from '../users.js';

export const friendsRouter = Router();

// Remote (federated) users are listed by their full address, local users by username.
const PERSON = `u.id, u.username, u.remote_jid IS NOT NULL AS remote`;

friendsRouter.get('/users', async (req, res) => {
  const a = userAuth(req);
  const term = String(req.query.q ?? '').trim().toLowerCase();
  if (!term) return res.json({ users: [] });
  const users = await q(
    `SELECT id, username FROM users WHERE id <> $1 AND remote_jid IS NULL AND starts_with(lower(username), $2)
      ORDER BY lower(username) LIMIT 20`,
    [a.userId, term],
  );
  res.json({ users });
});

friendsRouter.get('/friends', async (req, res) => {
  const me = userAuth(req).userId;
  const [friends, incoming, outgoing, banned] = await Promise.all([
    q(
      `SELECT ${PERSON}, f.created_at AS since
         FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_a = $1 THEN f.user_b ELSE f.user_a END
        WHERE f.user_a = $1 OR f.user_b = $1 ORDER BY lower(u.username)`,
      [me],
    ),
    q(
      `SELECT ${PERSON}, r.message, r.created_at FROM friend_requests r JOIN users u ON u.id = r.from_id
        WHERE r.to_id = $1 ORDER BY r.created_at DESC`,
      [me],
    ),
    q(
      `SELECT ${PERSON}, r.message, r.created_at FROM friend_requests r JOIN users u ON u.id = r.to_id
        WHERE r.from_id = $1 ORDER BY r.created_at DESC`,
      [me],
    ),
    q(
      `SELECT ${PERSON}, b.created_at FROM user_bans b JOIN users u ON u.id = b.banned_id
        WHERE b.banner_id = $1 ORDER BY lower(u.username)`,
      [me],
    ),
  ]);
  res.json({ friends, incoming, outgoing, banned });
});

/** Body: { username } (a local username or user@other-server) or { userId }, plus optional message. */
friendsRouter.post('/friends/requests', async (req, res) => {
  const me = userAuth(req).userId;
  const message = str(req.body, 'message', { optional: true, max: 500 });
  let targetId: number;
  if (req.body?.userId !== undefined) {
    const u = await getUser(Number(req.body.userId));
    if (!u) throw notFound('User not found');
    targetId = u.id;
  } else {
    targetId = (await resolveHandle(str(req.body, 'username', { max: 320 }), { create: true })).id;
  }
  const status = await sendFriendRequest(me, targetId, message);
  res.status(status === 'requested' ? 201 : 200).json({ status });
});

friendsRouter.post('/friends/requests/:userId/accept', async (req, res) => {
  await acceptFriendRequest(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

friendsRouter.post('/friends/requests/:userId/decline', async (req, res) => {
  await declineFriendRequest(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

friendsRouter.delete('/friends/requests/:userId', async (req, res) => {
  await cancelFriendRequest(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

friendsRouter.delete('/friends/:userId', async (req, res) => {
  await removeFriend(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

friendsRouter.post('/bans/:userId', async (req, res) => {
  await banUser(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

friendsRouter.delete('/bans/:userId', async (req, res) => {
  await unbanUser(userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

/** Returns the dialog with a user, creating it if they are friends and no ban is in place. */
friendsRouter.post('/dialogs/:userId', async (req, res) => {
  const { chatId, created } = await getOrCreateDialog(userAuth(req).userId, intParam(req, 'userId'));
  res.status(created ? 201 : 200).json({ chatId });
});
