import { Router } from 'express';
import { getChat, requireMember, requireRoomAdmin, requireRoomOwner, type Role } from '../access.js';
import { isUniqueViolation, q, q1, tx } from '../db.js';
import { removeStoredFiles } from '../files.js';
import { badRequest, conflict, forbidden, intParam, notFound, str, userAuth } from '../http.js';
import { closeChat, emitToChat, emitToUser, joinChat, leaveChat } from '../realtime.js';

export const roomsRouter = Router();

function roomFields(body: any, partial = false) {
  const out: { name?: string; description?: string; visibility?: 'public' | 'private' } = {};
  if (!partial || body?.name !== undefined) {
    out.name = str(body, 'name', { max: 64 });
    if (/[\r\n\t]/.test(out.name)) throw badRequest('Room name cannot contain line breaks');
  }
  if (!partial || body?.description !== undefined) out.description = str(body, 'description', { optional: true, max: 1000 });
  if (!partial || body?.visibility !== undefined) {
    const v = body?.visibility ?? 'public';
    if (v !== 'public' && v !== 'private') throw badRequest('visibility must be "public" or "private"');
    out.visibility = v;
  }
  return out;
}

const nameTaken = (e: unknown) => {
  if (isUniqueViolation(e)) return conflict('A room with this name already exists');
  return e;
};

/** Public catalog with simple search over name and description. */
roomsRouter.get('/rooms/public', async (req, res) => {
  const me = userAuth(req).userId;
  const term = String(req.query.q ?? '').trim().toLowerCase();
  const rows = await q(
    `SELECT c.id, c.name, c.description,
            (SELECT count(*) FROM chat_members m WHERE m.chat_id = c.id)::int AS member_count,
            EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id = c.id AND m.user_id = $1) AS is_member,
            EXISTS (SELECT 1 FROM room_bans b WHERE b.chat_id = c.id AND b.user_id = $1) AS is_banned
       FROM chats c
      WHERE c.kind = 'room' AND c.visibility = 'public'
        AND ($2 = '' OR position($2 IN lower(c.name)) > 0 OR position($2 IN lower(c.description)) > 0)
      ORDER BY member_count DESC, lower(c.name)
      LIMIT 200`,
    [me, term],
  );
  res.json({
    rooms: rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      memberCount: r.member_count,
      isMember: r.is_member,
      isBanned: r.is_banned,
    })),
  });
});

roomsRouter.post('/rooms', async (req, res) => {
  const me = userAuth(req).userId;
  const f = roomFields(req.body);
  try {
    const id = await tx(async (c) => {
      const room = await q1<{ id: number }>(
        `INSERT INTO chats (kind, name, description, visibility, owner_id) VALUES ('room', $1, $2, $3, $4) RETURNING id`,
        [f.name, f.description, f.visibility, me],
        c,
      );
      await q(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1, $2, 'owner')`, [room!.id, me], c);
      return room!.id;
    });
    joinChat(me, id);
    emitToUser(me, 'chats:changed');
    res.status(201).json({ id });
  } catch (e) {
    throw nameTaken(e);
  }
});

roomsRouter.patch('/rooms/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  await requireRoomOwner(id, me);
  const f = roomFields(req.body, true);
  try {
    await q(
      `UPDATE chats SET name = COALESCE($2, name), description = COALESCE($3, description),
              visibility = COALESCE($4, visibility) WHERE id = $1`,
      [id, f.name ?? null, f.description ?? null, f.visibility ?? null],
    );
  } catch (e) {
    throw nameTaken(e);
  }
  emitToChat(id, 'chat:members', { chatId: id });
  emitToChat(id, 'chats:changed', {});
  res.json({ ok: true });
});

roomsRouter.delete('/rooms/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  await requireRoomOwner(id, me);
  const files = await tx(async (c) => {
    const f = await q<{ storage_name: string }>('SELECT storage_name FROM attachments WHERE chat_id = $1', [id], c);
    await q('DELETE FROM chats WHERE id = $1', [id], c);
    return f.map((x) => x.storage_name);
  });
  closeChat(id, 'deleted');
  await removeStoredFiles(files);
  res.json({ ok: true });
});

roomsRouter.post('/rooms/:id/join', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const chat = await getChat(id);
  if (chat.kind !== 'room') throw notFound('Room not found');
  await tx(async (c) => {
    if (await q1('SELECT 1 FROM room_bans WHERE chat_id = $1 AND user_id = $2', [id, me], c)) {
      throw forbidden('You are banned from this room');
    }
    const invited = await q1('DELETE FROM room_invitations WHERE chat_id = $1 AND user_id = $2 RETURNING 1', [id, me], c);
    if (chat.visibility === 'private' && !invited) {
      if (!(await q1('SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2', [id, me], c))) {
        throw notFound('Room not found');
      }
    }
    await q('INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, me], c);
  });
  joinChat(me, id);
  emitToUser(me, 'chats:changed');
  emitToUser(me, 'invitations:changed');
  emitToChat(id, 'chat:members', { chatId: id });
  res.json({ ok: true });
});

roomsRouter.post('/rooms/:id/leave', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const { chat, role } = await requireMember(id, me);
  if (chat.kind !== 'room') throw badRequest('You can only leave rooms');
  if (role === 'owner') throw forbidden('The owner cannot leave the room; delete it instead');
  await q('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [id, me]);
  leaveChat(me, id);
  emitToUser(me, 'chat:removed', { chatId: id, reason: 'left' });
  emitToChat(id, 'chat:members', { chatId: id });
  res.json({ ok: true });
});

// ---- moderation ------------------------------------------------------------------------------

/** Removing a member is a ban: they are removed and cannot rejoin until unbanned. */
async function banFromRoom(chatId: number, actorId: number, targetId: number) {
  const { role: actorRole } = await requireRoomAdmin(chatId, actorId);
  if (targetId === actorId) throw badRequest('You cannot ban yourself');
  await tx(async (c) => {
    const target = await q1<{ role: Role }>(
      'SELECT role FROM chat_members WHERE chat_id = $1 AND user_id = $2 FOR UPDATE',
      [chatId, targetId],
      c,
    );
    if (target?.role === 'owner') throw forbidden('The owner cannot be banned');
    if (target?.role === 'admin' && actorRole !== 'owner') {
      throw forbidden('Only the owner can ban an admin; remove their admin rights first');
    }
    if (!target && !(await q1('SELECT 1 FROM users WHERE id = $1', [targetId], c))) throw notFound('User not found');
    await q('DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2', [chatId, targetId], c);
    await q('DELETE FROM room_invitations WHERE chat_id = $1 AND user_id = $2', [chatId, targetId], c);
    await q(
      `INSERT INTO room_bans (chat_id, user_id, banned_by) VALUES ($1, $2, $3)
       ON CONFLICT (chat_id, user_id) DO UPDATE SET banned_by = EXCLUDED.banned_by, created_at = now()`,
      [chatId, targetId, actorId],
      c,
    );
  });
  leaveChat(targetId, chatId);
  emitToUser(targetId, 'chat:removed', { chatId, reason: 'banned' });
  emitToChat(chatId, 'chat:members', { chatId });
}

roomsRouter.post('/rooms/:id/bans', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  let targetId = Number(req.body?.userId);
  if (!Number.isSafeInteger(targetId)) {
    const u = await q1<{ id: number }>('SELECT id FROM users WHERE lower(username) = lower($1) AND remote_jid IS NULL', [
      str(req.body, 'username', { max: 64 }),
    ]);
    if (!u) throw notFound('User not found');
    targetId = u.id;
  }
  await banFromRoom(id, me, targetId);
  res.json({ ok: true });
});

roomsRouter.delete('/rooms/:id/members/:userId', async (req, res) => {
  await banFromRoom(intParam(req, 'id'), userAuth(req).userId, intParam(req, 'userId'));
  res.json({ ok: true });
});

roomsRouter.get('/rooms/:id/bans', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  await requireRoomAdmin(id, me);
  const bans = await q(
    `SELECT u.id, u.username, b.banned_by AS banned_by_id, bu.username AS banned_by, b.created_at
       FROM room_bans b JOIN users u ON u.id = b.user_id LEFT JOIN users bu ON bu.id = b.banned_by
      WHERE b.chat_id = $1 ORDER BY b.created_at DESC`,
    [id],
  );
  res.json({ bans });
});

roomsRouter.delete('/rooms/:id/bans/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  await requireRoomAdmin(id, me);
  await q('DELETE FROM room_bans WHERE chat_id = $1 AND user_id = $2', [id, intParam(req, 'userId')]);
  emitToChat(id, 'chat:members', { chatId: id });
  res.json({ ok: true });
});

roomsRouter.post('/rooms/:id/admins/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const target = intParam(req, 'userId');
  await requireRoomAdmin(id, me);
  const row = await q1(
    `UPDATE chat_members SET role = 'admin' WHERE chat_id = $1 AND user_id = $2 AND role = 'member' RETURNING 1`,
    [id, target],
  );
  if (!row) throw badRequest('User is not a regular member of this room');
  emitToChat(id, 'chat:members', { chatId: id });
  res.json({ ok: true });
});

roomsRouter.delete('/rooms/:id/admins/:userId', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const target = intParam(req, 'userId');
  await requireRoomAdmin(id, me);
  const row = await q1<{ role: Role }>('SELECT role FROM chat_members WHERE chat_id = $1 AND user_id = $2', [id, target]);
  if (!row || row.role === 'member') throw badRequest('User is not an admin');
  if (row.role === 'owner') throw forbidden('The owner always keeps admin rights');
  await q(`UPDATE chat_members SET role = 'member' WHERE chat_id = $1 AND user_id = $2`, [id, target]);
  emitToChat(id, 'chat:members', { chatId: id });
  res.json({ ok: true });
});

// ---- invitations -----------------------------------------------------------------------------

roomsRouter.post('/rooms/:id/invitations', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const { chat } = await requireMember(id, me);
  if (chat.kind !== 'room') throw badRequest('Only rooms accept invitations');
  const username = str(req.body, 'username', { max: 64 });
  const target = await q1<{ id: number }>('SELECT id FROM users WHERE lower(username) = lower($1) AND remote_jid IS NULL', [username]);
  if (!target) throw notFound('User not found');
  if (await q1('SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2', [id, target.id])) {
    throw conflict('User is already a member');
  }
  if (await q1('SELECT 1 FROM room_bans WHERE chat_id = $1 AND user_id = $2', [id, target.id])) {
    throw forbidden('User is banned from this room; an admin must unban them first');
  }
  await q(
    `INSERT INTO room_invitations (chat_id, user_id, invited_by) VALUES ($1, $2, $3)
     ON CONFLICT (chat_id, user_id) DO UPDATE SET invited_by = EXCLUDED.invited_by, created_at = now()`,
    [id, target.id, me],
  );
  emitToUser(target.id, 'invitations:changed');
  res.status(201).json({ ok: true });
});

roomsRouter.get('/invitations', async (req, res) => {
  const me = userAuth(req).userId;
  const rows = await q(
    `SELECT c.id AS room_id, c.name, c.description, c.visibility, u.username AS invited_by, i.created_at
       FROM room_invitations i JOIN chats c ON c.id = i.chat_id LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.user_id = $1 ORDER BY i.created_at DESC`,
    [me],
  );
  res.json({ invitations: rows });
});

roomsRouter.delete('/invitations/:roomId', async (req, res) => {
  const me = userAuth(req).userId;
  await q('DELETE FROM room_invitations WHERE chat_id = $1 AND user_id = $2', [intParam(req, 'roomId'), me]);
  emitToUser(me, 'invitations:changed');
  res.json({ ok: true });
});
