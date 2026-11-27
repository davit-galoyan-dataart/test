import { q, q1, type Db, pool } from './db.js';
import { forbidden, notFound } from './http.js';

export type Role = 'owner' | 'admin' | 'member';

export interface ChatRow {
  id: number;
  kind: 'room' | 'dm';
  name: string | null;
  description: string;
  visibility: 'public' | 'private' | null;
  owner_id: number | null;
  dm_key: string | null;
  created_at: Date;
}

export const isAdminRole = (r: Role | null | undefined) => r === 'owner' || r === 'admin';

export async function getChat(chatId: number, db: Db = pool): Promise<ChatRow> {
  const chat = await q1<ChatRow>('SELECT * FROM chats WHERE id = $1', [chatId], db);
  if (!chat) throw notFound('Chat not found');
  return chat;
}

export async function getRole(chatId: number, userId: number, db: Db = pool): Promise<Role | null> {
  const row = await q1<{ role: Role }>('SELECT role FROM chat_members WHERE chat_id = $1 AND user_id = $2', [chatId, userId], db);
  return row?.role ?? null;
}

/** Loads a chat the user is a member of; non-members get a 404 so private rooms are not revealed. */
export async function requireMember(chatId: number, userId: number, db: Db = pool) {
  const row = await q1<ChatRow & { role: Role }>(
    `SELECT c.*, cm.role FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = $2 WHERE c.id = $1`,
    [chatId, userId],
    db,
  );
  if (!row) throw notFound('Chat not found');
  const { role, ...chat } = row;
  return { chat: chat as ChatRow, role };
}

export async function requireRoomAdmin(chatId: number, userId: number, db: Db = pool) {
  const r = await requireMember(chatId, userId, db);
  if (r.chat.kind !== 'room') throw notFound('Room not found');
  if (!isAdminRole(r.role)) throw forbidden('Only room admins can do that');
  return r;
}

export async function requireRoomOwner(chatId: number, userId: number, db: Db = pool) {
  const r = await requireMember(chatId, userId, db);
  if (r.chat.kind !== 'room') throw notFound('Room not found');
  if (r.role !== 'owner') throw forbidden('Only the room owner can do that');
  return r;
}

// ---- personal relations --------------------------------------------------------------------

export const pair = (a: number, b: number): [number, number] => (a < b ? [a, b] : [b, a]);
export const dmKey = (a: number, b: number) => pair(a, b).join(':');

export async function areFriends(a: number, b: number, db: Db = pool): Promise<boolean> {
  const [x, y] = pair(a, b);
  return !!(await q1('SELECT 1 FROM friendships WHERE user_a = $1 AND user_b = $2', [x, y], db));
}

export async function isBlocked(a: number, b: number, db: Db = pool): Promise<boolean> {
  return !!(await q1(
    'SELECT 1 FROM user_bans WHERE (banner_id = $1 AND banned_id = $2) OR (banner_id = $2 AND banned_id = $1)',
    [a, b],
    db,
  ));
}

/** Personal messaging is allowed only between friends where neither side banned the other. */
export async function canMessage(a: number, b: number, db: Db = pool): Promise<boolean> {
  return (await areFriends(a, b, db)) && !(await isBlocked(a, b, db));
}

export async function dmPeer(chatId: number, userId: number, db: Db = pool): Promise<number | null> {
  const row = await q1<{ user_id: number }>(
    'SELECT user_id FROM chat_members WHERE chat_id = $1 AND user_id <> $2 LIMIT 1',
    [chatId, userId],
    db,
  );
  return row?.user_id ?? null;
}

/** Throws unless the user may post into / edit within the chat right now. */
export async function requireWritable(chat: ChatRow, userId: number, db: Db = pool) {
  if (chat.kind !== 'dm') return;
  const peer = await dmPeer(chat.id, userId, db);
  if (!peer || !(await canMessage(userId, peer, db))) {
    throw forbidden('This conversation is read-only: you are no longer friends or one of you has banned the other');
  }
}

export async function memberIds(chatId: number, db: Db = pool): Promise<number[]> {
  const rows = await q<{ user_id: number }>('SELECT user_id FROM chat_members WHERE chat_id = $1', [chatId], db);
  return rows.map((r) => r.user_id);
}
