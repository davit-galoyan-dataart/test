import type { Server as HttpServer } from 'node:http';
import { parseCookie } from 'cookie';
import { Server, type Socket } from 'socket.io';
import { resolveSession, SESSION_COOKIE, type AuthCtx } from './auth.js';
import { config } from './config.js';
import { q } from './db.js';
import { hooks } from './hooks.js';

export type PresenceStatus = 'online' | 'afk' | 'offline';

let io: Server;

// ---------------------------------------------------------------------------------------------
// Presence: every socket is one browser tab. A tab reports user activity; the user is "online"
// if any tab was active within the AFK window, "afk" if tabs exist but all are idle, and
// "offline" once no tab is connected.
// ---------------------------------------------------------------------------------------------
const tabs = new Map<number, Map<string, number>>(); // userId -> socketId -> last activity (ms)
const statuses = new Map<number, PresenceStatus>(); // only non-offline users

function computeStatus(userId: number): PresenceStatus {
  const t = tabs.get(userId);
  if (!t || t.size === 0) return 'offline';
  const now = Date.now();
  for (const last of t.values()) if (now - last < config.afkMs) return 'online';
  return 'afk';
}

function refreshPresence(userId: number) {
  const next = computeStatus(userId);
  const prev = statuses.get(userId) ?? 'offline';
  if (next === prev) return;
  if (next === 'offline') statuses.delete(userId);
  else statuses.set(userId, next);
  // 300 concurrent users: broadcasting every change to everyone is cheap and keeps clients simple.
  io.emit('presence', { userId, status: next });
  hooks.emit('presence', userId, next);
}

/**
 * Presence of a connection that is not a browser tab, e.g. a Jabber client: it counts as an active
 * tab while the client says it is available and as an idle one while it reports "away".
 */
export function setExternalPresence(userId: number, key: string, active: boolean) {
  let t = tabs.get(userId);
  if (!t) tabs.set(userId, (t = new Map()));
  t.set(key, active ? Number.POSITIVE_INFINITY : 0);
  refreshPresence(userId);
}

export function removeExternalPresence(userId: number, key: string) {
  const t = tabs.get(userId);
  t?.delete(key);
  if (t && t.size === 0) tabs.delete(userId);
  refreshPresence(userId);
}

/** Presence of a user of another server, as reported by that server. */
export function setRemotePresence(userId: number, status: PresenceStatus) {
  const prev = statuses.get(userId) ?? 'offline';
  if (prev === status) return;
  if (status === 'offline') statuses.delete(userId);
  else statuses.set(userId, status);
  io.emit('presence', { userId, status });
  hooks.emit('presence', userId, status);
}

export function webSocketCount(): number {
  return io?.engine.clientsCount ?? 0;
}

export function presenceSnapshot(): Record<number, PresenceStatus> {
  return Object.fromEntries(statuses);
}

export function getPresence(userId: number): PresenceStatus {
  return statuses.get(userId) ?? 'offline';
}

// ---------------------------------------------------------------------------------------------

export function initRealtime(server: HttpServer): Server {
  io = new Server(server, { path: '/socket.io', serveClient: false, pingInterval: 10_000, pingTimeout: 10_000 });

  io.use(async (socket, next) => {
    try {
      const cookies = parseCookie(socket.handshake.headers.cookie ?? '');
      const auth = await resolveSession(cookies[SESSION_COOKIE]);
      if (!auth) return next(new Error('unauthorized'));
      socket.data.auth = auth;
      next();
    } catch (e) {
      next(e as Error);
    }
  });

  io.on('connection', (socket: Socket) => {
    const auth = socket.data.auth as AuthCtx;
    const { userId } = auth;
    const active = socket.handshake.auth?.active !== false;

    let userTabs = tabs.get(userId);
    if (!userTabs) tabs.set(userId, (userTabs = new Map()));
    userTabs.set(socket.id, active ? Date.now() : 0);
    refreshPresence(userId);

    socket.join([`user:${userId}`, `session:${auth.sessionId}`]);
    socket.emit('presence:snapshot', presenceSnapshot());

    q<{ chat_id: number }>('SELECT chat_id FROM chat_members WHERE user_id = $1', [userId])
      .then((rows) => {
        if (socket.connected) socket.join(rows.map((r) => `chat:${r.chat_id}`));
        socket.emit('ready');
      })
      .catch((e) => console.error('[ws] failed to join chats', e));

    socket.on('activity', () => {
      tabs.get(userId)?.set(socket.id, Date.now());
      refreshPresence(userId);
    });

    socket.on('disconnect', () => {
      const t = tabs.get(userId);
      t?.delete(socket.id);
      if (t && t.size === 0) tabs.delete(userId);
      refreshPresence(userId);
    });
  });

  // Turns online -> afk when tabs go idle.
  setInterval(() => {
    for (const userId of tabs.keys()) refreshPresence(userId);
  }, 1000).unref();

  return io;
}

// ---------------------------------------------------------------------------------------------
// Helpers used by the HTTP routes.
// ---------------------------------------------------------------------------------------------
export function emitToChat(chatId: number, event: string, payload: unknown) {
  io.to(`chat:${chatId}`).emit(event, payload);
}

export function emitToUser(userIds: number | number[], event: string, payload: unknown = {}) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (ids.length) io.to(ids.map((id) => `user:${id}`)).emit(event, payload);
}

export function joinChat(userId: number, chatId: number) {
  io.in(`user:${userId}`).socketsJoin(`chat:${chatId}`);
}

export function leaveChat(userId: number, chatId: number) {
  io.in(`user:${userId}`).socketsLeave(`chat:${chatId}`);
}

/** Notify everyone in the chat that it is gone and detach their sockets. */
export function closeChat(chatId: number, reason: string) {
  io.to(`chat:${chatId}`).emit('chat:removed', { chatId, reason });
  io.in(`chat:${chatId}`).socketsLeave(`chat:${chatId}`);
}

export function revokeSession(sessionId: string) {
  io.to(`session:${sessionId}`).emit('session:revoked');
  io.in(`session:${sessionId}`).disconnectSockets(true);
}

export function disconnectUser(userId: number) {
  io.to(`user:${userId}`).emit('session:revoked');
  io.in(`user:${userId}`).disconnectSockets(true);
}
