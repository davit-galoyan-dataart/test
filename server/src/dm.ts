/** Personal dialogs (two-person chats), shared by the HTTP API and the XMPP front-end. */
import { canMessage, dmKey } from './access.js';
import { config } from './config.js';
import { q, q1, tx } from './db.js';
import { hooks } from './hooks.js';
import { badRequest, forbidden } from './http.js';
import { loadMessage, type MessageDto } from './messages.js';
import { emitToChat, emitToUser, joinChat } from './realtime.js';

/** Returns the dialog between two users, creating it when they may message each other. */
export async function getOrCreateDialog(me: number, other: number): Promise<{ chatId: number; created: boolean }> {
  if (other === me) throw badRequest('You cannot message yourself');
  const key = dmKey(me, other);
  const existing = await q1<{ id: number }>('SELECT id FROM chats WHERE dm_key = $1', [key]);
  if (existing) return { chatId: existing.id, created: false };
  if (!(await canMessage(me, other))) throw forbidden('You can only message friends');
  const chatId = await tx(async (c) => {
    const chat = await q1<{ id: number }>(
      `INSERT INTO chats (kind, dm_key) VALUES ('dm', $1) ON CONFLICT (dm_key) DO UPDATE SET dm_key = EXCLUDED.dm_key RETURNING id`,
      [key],
      c,
    );
    await q(`INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`, [chat!.id, me, other], c);
    return chat!.id;
  });
  joinChat(me, chatId);
  joinChat(other, chatId);
  emitToUser([me, other], 'chats:changed');
  return { chatId, created: true };
}

/** Announces a stored message to web clients and, for dialogs, to the XMPP front-end. */
export function publishMessage(message: MessageDto, dm: { peerId: number } | null, originConn?: string) {
  emitToChat(message.chatId, 'message:new', message);
  if (dm && message.author) {
    hooks.emit('dm', { chatId: message.chatId, authorId: message.author.id, peerId: dm.peerId, message, originConn });
  }
}

/**
 * Stores a text message from `authorId` to `peerId` that arrived over XMPP (a local Jabber client
 * or a federated server). Same rules as the web UI: friends only, no bans, 3 KB of text.
 */
export async function postDirectText(authorId: number, peerId: number, body: string, originConn?: string): Promise<MessageDto> {
  if (!(await canMessage(authorId, peerId))) throw forbidden('You can only message friends');
  const text = body.replace(/\r\n/g, '\n');
  if (!text.trim()) throw badRequest('Message is empty');
  if (Buffer.byteLength(text, 'utf8') > config.maxMessageBytes) throw badRequest('Message is too long');
  const { chatId } = await getOrCreateDialog(authorId, peerId);
  const row = await q1<{ id: number }>('INSERT INTO messages (chat_id, author_id, body) VALUES ($1, $2, $3) RETURNING id', [
    chatId,
    authorId,
    text,
  ]);
  await q('UPDATE chat_members SET last_read_id = $3 WHERE chat_id = $1 AND user_id = $2', [chatId, authorId, row!.id]);
  const message = (await loadMessage(row!.id))!;
  publishMessage(message, { peerId }, originConn);
  return message;
}
