import { Router } from 'express';
import {
  clearSessionCookie,
  createSession,
  hashPassword,
  newToken,
  requireAuth,
  setSessionCookie,
  sha256,
  verifyPassword,
} from '../auth.js';
import { config } from '../config.js';
import { isUniqueViolation, q, q1, tx } from '../db.js';
import { removeStoredFiles } from '../files.js';
import { badRequest, conflict, HttpError, notFound, str, userAuth } from '../http.js';
import { sendMail } from '../mail.js';
import { closeChat, disconnectUser, emitToChat, emitToUser, revokeSession } from '../realtime.js';

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

function password(body: any, key: string): string {
  const p = str(body, key, { trim: false, min: 1, max: 200 });
  if (p.length < 6) throw badRequest('Password must be at least 6 characters');
  return p;
}

authRouter.post('/auth/register', async (req, res) => {
  const email = str(req.body, 'email', { max: 254 }).toLowerCase();
  const username = str(req.body, 'username', { max: 32 });
  const pass = password(req.body, 'password');
  if (!EMAIL_RE.test(email)) throw badRequest('Invalid email address');
  if (!USERNAME_RE.test(username)) {
    throw badRequest('Username must be 3-32 characters: letters, digits, "_", "." or "-"');
  }
  const hash = await hashPassword(pass);
  try {
    const user = await tx(async (c) => {
      // The first account on a fresh server, and any listed in ADMIN_USERNAMES, administer the server.
      const u = await q1<{ id: number; is_admin: boolean }>(
        `INSERT INTO users (email, username, password_hash, is_admin)
         VALUES ($1, $2, $3, NOT EXISTS (SELECT 1 FROM users WHERE remote_jid IS NULL) OR lower($2) = ANY($4::text[]))
         RETURNING id, is_admin`,
        [email, username, hash, config.adminUsernames],
        c,
      );
      const s = await createSession(u!.id, req, c);
      return { id: u!.id, isAdmin: u!.is_admin, token: s.token };
    });
    setSessionCookie(res, user.token, true);
    res.status(201).json({ user: { id: user.id, username, email, isAdmin: user.isAdmin } });
  } catch (e) {
    if (isUniqueViolation(e)) {
      const taken = (e as any).constraint === 'users_email_uq' ? 'Email' : 'Username';
      throw conflict(`${taken} is already taken`);
    }
    throw e;
  }
});

authRouter.post('/auth/login', async (req, res) => {
  const email = str(req.body, 'email').toLowerCase();
  const pass = str(req.body, 'password', { trim: false });
  const remember = req.body?.remember !== false;
  const user = await q1<{ id: number; username: string; email: string; password_hash: string; is_admin: boolean }>(
    'SELECT id, username, email, password_hash, is_admin FROM users WHERE lower(email) = $1 AND remote_jid IS NULL',
    [email],
  );
  if (!user || !(await verifyPassword(pass, user.password_hash))) {
    throw new HttpError(401, 'Invalid email or password');
  }
  const s = await createSession(user.id, req);
  setSessionCookie(res, s.token, remember);
  res.json({ user: { id: user.id, username: user.username, email: user.email, isAdmin: user.is_admin } });
});

authRouter.post('/auth/logout', async (req, res) => {
  if (req.auth) {
    await q('DELETE FROM sessions WHERE id = $1', [req.auth.sessionId]);
    revokeSession(req.auth.sessionId);
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/auth/me', requireAuth, (req, res) => {
  const a = userAuth(req);
  res.json({ user: { id: a.userId, username: a.username, email: a.email, isAdmin: a.isAdmin } });
});

authRouter.post('/auth/forgot-password', async (req, res) => {
  const email = str(req.body, 'email').toLowerCase();
  const user = await q1<{ id: number; email: string }>('SELECT id, email FROM users WHERE lower(email) = $1 AND remote_jid IS NULL', [email]);
  if (user) {
    const token = newToken();
    await q(`INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [
      sha256(token),
      user.id,
    ]);
    const link = `${config.publicUrl}/reset-password?token=${encodeURIComponent(token)}`;
    await sendMail(
      user.email,
      'Password reset',
      `Someone (hopefully you) asked to reset your chat password.\n\nOpen this link within one hour:\n${link}\n\nIf it wasn't you, ignore this email.`,
    );
  }
  // Same answer whether or not the address exists.
  res.json({ ok: true });
});

authRouter.post('/auth/reset-password', async (req, res) => {
  const token = str(req.body, 'token');
  const pass = password(req.body, 'password');
  const hash = await hashPassword(pass);
  const sessions = await tx(async (c) => {
    const row = await q1<{ user_id: number }>(
      `UPDATE password_resets SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
      [sha256(token)],
      c,
    );
    if (!row) throw badRequest('This reset link is invalid or has expired');
    await q('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, row.user_id], c);
    // A reset means the old password may be compromised: sign out everywhere.
    return q<{ id: string }>('DELETE FROM sessions WHERE user_id = $1 RETURNING id', [row.user_id], c);
  });
  sessions.forEach((s) => revokeSession(s.id));
  res.json({ ok: true });
});

authRouter.post('/auth/change-password', requireAuth, async (req, res) => {
  const a = userAuth(req);
  const current = str(req.body, 'currentPassword', { trim: false });
  const next = password(req.body, 'newPassword');
  const user = await q1<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [a.userId]);
  if (!user || !(await verifyPassword(current, user.password_hash))) throw badRequest('Current password is incorrect');
  await q('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(next), a.userId]);
  res.json({ ok: true });
});

// ---- sessions ------------------------------------------------------------------------------

authRouter.get('/sessions', requireAuth, async (req, res) => {
  const a = userAuth(req);
  const rows = await q(
    `SELECT id, user_agent, ip, created_at, last_seen_at FROM sessions
      WHERE user_id = $1 AND expires_at > now() ORDER BY last_seen_at DESC`,
    [a.userId],
  );
  res.json({
    sessions: rows.map((r) => ({
      id: r.id,
      userAgent: r.user_agent,
      ip: r.ip,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      current: r.id === a.sessionId,
    })),
  });
});

authRouter.delete('/sessions/:id', requireAuth, async (req, res) => {
  const a = userAuth(req);
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Session not found');
  const row = await q1('DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING id', [id, a.userId]);
  if (!row) throw notFound('Session not found');
  revokeSession(id);
  if (id === a.sessionId) clearSessionCookie(res);
  res.json({ ok: true });
});

// ---- account removal -------------------------------------------------------------------------

authRouter.delete('/account', requireAuth, async (req, res) => {
  const a = userAuth(req);
  const pass = str(req.body, 'password', { trim: false });
  const user = await q1<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [a.userId]);
  if (!user || !(await verifyPassword(pass, user.password_hash))) throw badRequest('Password is incorrect');

  const result = await tx(async (c) => {
    const owned = await q<{ id: number }>(`SELECT id FROM chats WHERE kind = 'room' AND owner_id = $1`, [a.userId], c);
    const ownedIds = owned.map((r) => r.id);
    const files = await q<{ storage_name: string }>(
      'SELECT storage_name FROM attachments WHERE chat_id = ANY($1::bigint[])',
      [ownedIds],
      c,
    );
    const otherRooms = await q<{ chat_id: number }>(
      `SELECT cm.chat_id FROM chat_members cm JOIN chats ch ON ch.id = cm.chat_id
        WHERE cm.user_id = $1 AND ch.kind = 'room' AND ch.owner_id <> $1`,
      [a.userId],
      c,
    );
    const dms = await q<{ chat_id: number }>(
      `SELECT cm.chat_id FROM chat_members cm JOIN chats ch ON ch.id = cm.chat_id WHERE cm.user_id = $1 AND ch.kind = 'dm'`,
      [a.userId],
      c,
    );
    const friends = await q<{ id: number }>(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS id FROM friendships WHERE user_a = $1 OR user_b = $1`,
      [a.userId],
      c,
    );
    await q('DELETE FROM chats WHERE id = ANY($1::bigint[])', [ownedIds], c);
    // Cascades: sessions, memberships, bans, invitations, friendships, requests. Messages written in
    // other chats stay and show as from a deleted user.
    await q('DELETE FROM users WHERE id = $1', [a.userId], c);
    return { ownedIds, files: files.map((f) => f.storage_name), otherRooms, dms, friends };
  });

  result.ownedIds.forEach((id) => closeChat(id, 'deleted'));
  result.otherRooms.forEach((r) => emitToChat(r.chat_id, 'chat:members', { chatId: r.chat_id }));
  result.dms.forEach((r) => emitToChat(r.chat_id, 'chats:changed', {}));
  emitToUser(result.friends.map((f) => f.id), 'friends:changed');
  disconnectUser(a.userId);
  await removeStoredFiles(result.files);
  clearSessionCookie(res);
  res.json({ ok: true });
});
