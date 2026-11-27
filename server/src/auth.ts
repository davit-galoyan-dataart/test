import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import { config } from './config.js';
import { q, q1, type Db, pool } from './db.js';
import { HttpError } from './http.js';

export const SESSION_COOKIE = 'chat_session';

export interface AuthCtx {
  userId: number;
  username: string;
  email: string;
  sessionId: string;
  isAdmin: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthCtx;
    }
  }
}

export const hashPassword = (p: string) => bcrypt.hash(p, 10);
export const verifyPassword = (p: string, h: string) => bcrypt.compare(p, h);
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function clientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = Array.isArray(fwd) ? fwd[0] : fwd?.split(',')[0];
  return (first ?? req.socket.remoteAddress ?? '').trim().replace(/^::ffff:/, '');
}

export async function createSession(userId: number, req: Request, db: Db = pool) {
  const token = newToken();
  const row = await q1<{ id: string; expires_at: Date }>(
    `INSERT INTO sessions (user_id, token_hash, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5)) RETURNING id, expires_at`,
    [userId, sha256(token), String(req.headers['user-agent'] ?? '').slice(0, 500), clientIp(req), config.sessionTtlDays],
    db,
  );
  return { token, id: row!.id, expiresAt: row!.expires_at };
}

export function setSessionCookie(res: Response, token: string, remember: boolean) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    path: '/',
    // Without "keep me signed in" the cookie lives until the browser is closed.
    ...(remember ? { maxAge: config.sessionTtlDays * 24 * 3600 * 1000 } : {}),
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export async function resolveSession(token: string | undefined): Promise<AuthCtx | null> {
  if (!token) return null;
  const row = await q1<{ session_id: string; user_id: number; username: string; email: string; is_admin: boolean; stale: boolean }>(
    `SELECT s.id AS session_id, u.id AS user_id, u.username, u.email, u.is_admin,
            s.last_seen_at < now() - interval '1 minute' AS stale
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  if (!row) return null;
  if (row.stale) {
    // Sliding expiration; written at most once a minute per session.
    q(`UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2) WHERE id = $1`, [
      row.session_id,
      config.sessionTtlDays,
    ]).catch(() => {});
  }
  return { userId: row.user_id, username: row.username, email: row.email, sessionId: row.session_id, isAdmin: row.is_admin };
}

export async function loadAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    req.auth = (await resolveSession(req.cookies?.[SESSION_COOKIE])) ?? undefined;
    next();
  } catch (e) {
    next(e);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth) return next(new HttpError(401, 'Not signed in'));
  next();
}
