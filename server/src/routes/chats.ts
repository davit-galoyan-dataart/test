import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { canMessage, dmPeer, isAdminRole, requireMember, requireWritable } from '../access.js';
import { publishMessage } from '../dm.js';
import { config } from '../config.js';
import { q, q1, tx } from '../db.js';
import { isInlineImage, removeStoredFiles, storagePath } from '../files.js';
import { badRequest, forbidden, HttpError, intParam, notFound, userAuth } from '../http.js';
import { loadHistory, loadMessage } from '../messages.js';
import { emitToChat, getPresence } from '../realtime.js';

export const chatsRouter = Router();

// ---- chat list & details ---------------------------------------------------------------------

chatsRouter.get('/chats', async (req, res) => {
  const me = userAuth(req).userId;
  const rows = await q(
    `SELECT c.id, c.kind, c.name, c.description, c.visibility, c.owner_id, cm.role, cm.last_read_id,
            (SELECT count(*) FROM messages m
              WHERE m.chat_id = c.id AND m.id > cm.last_read_id AND m.author_id IS DISTINCT FROM $1)::int AS unread,
            (SELECT max(m.id) FROM messages m WHERE m.chat_id = c.id) AS last_message_id,
            peer.id AS peer_id, peer.username AS peer_username
       FROM chat_members cm
       JOIN chats c ON c.id = cm.chat_id
       LEFT JOIN LATERAL (
         SELECT u.id, u.username FROM chat_members m2 JOIN users u ON u.id = m2.user_id
          WHERE c.kind = 'dm' AND m2.chat_id = c.id AND m2.user_id <> $1 LIMIT 1
       ) peer ON true
      WHERE cm.user_id = $1
      ORDER BY lower(c.name)`,
    [me],
  );
  const chats = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      kind: r.kind,
      name: r.kind === 'dm' ? (r.peer_username ?? 'Deleted user') : r.name,
      description: r.description,
      visibility: r.visibility,
      role: r.role,
      unread: r.unread,
      lastMessageId: r.last_message_id,
      peer: r.peer_id ? { id: r.peer_id, username: r.peer_username } : null,
      readOnly: r.kind === 'dm' ? !(r.peer_id && (await canMessage(me, r.peer_id))) : false,
    })),
  );
  res.json({ chats });
});

chatsRouter.get('/chats/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const { chat, role } = await requireMember(id, me);
  const members = await q<{ id: number; username: string; role: string }>(
    `SELECT u.id, u.username, cm.role FROM chat_members cm JOIN users u ON u.id = cm.user_id
      WHERE cm.chat_id = $1
      ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(u.username)`,
    [id],
  );
  const owner = members.find((m) => m.role === 'owner');
  const peer = chat.kind === 'dm' ? members.find((m) => m.id !== me) ?? null : null;
  res.json({
    chat: {
      id: chat.id,
      kind: chat.kind,
      name: chat.kind === 'dm' ? (peer?.username ?? 'Deleted user') : chat.name,
      description: chat.description,
      visibility: chat.visibility,
      owner: owner ? { id: owner.id, username: owner.username } : null,
      myRole: role,
      peer,
      readOnly: chat.kind === 'dm' ? !(peer && (await canMessage(me, peer.id))) : false,
      members: members.map((m) => ({ ...m, status: getPresence(m.id) })),
    },
  });
});

chatsRouter.post('/chats/:id/read', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  const messageId = Number(req.body?.messageId);
  if (!Number.isSafeInteger(messageId) || messageId < 0) throw badRequest('messageId is required');
  await q('UPDATE chat_members SET last_read_id = GREATEST(last_read_id, $3) WHERE chat_id = $1 AND user_id = $2', [
    id,
    me,
    messageId,
  ]);
  res.json({ ok: true });
});

// ---- messages --------------------------------------------------------------------------------

chatsRouter.get('/chats/:id/messages', async (req, res) => {
  const me = userAuth(req).userId;
  const id = intParam(req, 'id');
  await requireMember(id, me);
  const before = req.query.before ? Number(req.query.before) : null;
  if (before !== null && !Number.isSafeInteger(before)) throw badRequest('Invalid cursor');
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const messages = await loadHistory(id, before, limit);
  res.json({ messages, hasMore: messages.length === limit });
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.uploadDir),
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: config.maxFileBytes, files: config.maxFilesPerMessage, fieldSize: 64 * 1024 },
});

function receiveFiles(req: Request, res: Response, next: NextFunction) {
  if (!req.is('multipart/form-data')) return next();
  upload.array('files', config.maxFilesPerMessage)(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? `Files must be at most ${config.maxFileBytes / 1024 / 1024} MB`
          : err.code === 'LIMIT_FILE_COUNT'
            ? `At most ${config.maxFilesPerMessage} files per message`
            : err.message;
      return next(new HttpError(413, msg));
    }
    next(err);
  });
}

/** Validates membership before any upload bytes are written to disk. */
async function guardChatWrite(req: Request, _res: Response, next: NextFunction) {
  try {
    const me = userAuth(req).userId;
    const { chat } = await requireMember(intParam(req, 'id'), me);
    await requireWritable(chat, me);
    next();
  } catch (e) {
    next(e);
  }
}

function messageBody(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') throw badRequest('body must be a string');
  const body = raw.replace(/\r\n/g, '\n');
  if (Buffer.byteLength(body, 'utf8') > config.maxMessageBytes) {
    throw badRequest(`Message text must be at most ${config.maxMessageBytes / 1024} KB`);
  }
  return body.trim() === '' ? '' : body;
}

chatsRouter.post('/chats/:id/messages', guardChatWrite, receiveFiles, async (req, res) => {
  const me = userAuth(req).userId;
  const chatId = intParam(req, 'id');
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    const body = messageBody(req.body?.body);
    const commentsRaw = req.body?.comments;
    const comments: string[] = Array.isArray(commentsRaw) ? commentsRaw : commentsRaw !== undefined ? [commentsRaw] : [];
    for (const f of files) {
      if (f.mimetype.startsWith('image/') && f.size > config.maxImageBytes) {
        throw new HttpError(413, `Images must be at most ${config.maxImageBytes / 1024 / 1024} MB ("${f.originalname}")`);
      }
    }
    if (!body && files.length === 0) throw badRequest('Message is empty');
    const replyToId = req.body?.replyToId ? Number(req.body.replyToId) : null;

    const messageId = await tx(async (c) => {
      if (replyToId !== null) {
        const target = await q1('SELECT 1 FROM messages WHERE id = $1 AND chat_id = $2', [replyToId, chatId], c);
        if (!target) throw badRequest('The message you are replying to no longer exists');
      }
      const m = await q1<{ id: number }>(
        'INSERT INTO messages (chat_id, author_id, body, reply_to_id) VALUES ($1, $2, $3, $4) RETURNING id',
        [chatId, me, body, replyToId],
        c,
      );
      for (const [i, f] of files.entries()) {
        // multer decodes the multipart filename as latin1; browsers send UTF-8.
        const name = Buffer.from(f.originalname, 'latin1').toString('utf8').slice(0, 255) || 'file';
        await q(
          `INSERT INTO attachments (chat_id, message_id, uploader_id, original_name, mime_type, size_bytes, is_image, comment, storage_name, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, clock_timestamp())`,
          [
            chatId,
            m!.id,
            me,
            name,
            f.mimetype || 'application/octet-stream',
            f.size,
            isInlineImage(f.mimetype),
            String(comments[i] ?? '').trim().slice(0, 500),
            f.filename,
          ],
          c,
        );
      }
      await q('UPDATE chat_members SET last_read_id = $3 WHERE chat_id = $1 AND user_id = $2', [chatId, me, m!.id], c);
      return m!.id;
    });
    const message = await loadMessage(messageId);
    const kind = (await q1<{ kind: string }>('SELECT kind FROM chats WHERE id = $1', [chatId]))?.kind;
    const peerId = kind === 'dm' ? await dmPeer(chatId, me) : null;
    publishMessage(message!, peerId ? { peerId } : null);
    res.status(201).json({ message });
  } catch (e) {
    await removeStoredFiles(files.map((f) => f.filename));
    throw e;
  }
});

async function loadOwnContext(messageId: number, userId: number) {
  const msg = await q1<{ id: number; chat_id: number; author_id: number | null }>(
    'SELECT id, chat_id, author_id FROM messages WHERE id = $1',
    [messageId],
  );
  if (!msg) throw notFound('Message not found');
  const { chat, role } = await requireMember(msg.chat_id, userId);
  return { msg, chat, role };
}

chatsRouter.patch('/messages/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const { msg, chat } = await loadOwnContext(intParam(req, 'id'), me);
  if (msg.author_id !== me) throw forbidden('You can only edit your own messages');
  await requireWritable(chat, me);
  const body = messageBody(req.body?.body);
  const hasFiles = await q1('SELECT 1 FROM attachments WHERE message_id = $1', [msg.id]);
  if (!body && !hasFiles) throw badRequest('Message is empty');
  await q('UPDATE messages SET body = $2, edited_at = now() WHERE id = $1', [msg.id, body]);
  const message = await loadMessage(msg.id);
  emitToChat(msg.chat_id, 'message:updated', message);
  res.json({ message });
});

chatsRouter.delete('/messages/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const { msg, chat, role } = await loadOwnContext(intParam(req, 'id'), me);
  const mayDelete = msg.author_id === me || (chat.kind === 'room' && isAdminRole(role));
  if (!mayDelete) throw forbidden('You cannot delete this message');
  const files = await tx(async (c) => {
    const f = await q<{ storage_name: string }>('SELECT storage_name FROM attachments WHERE message_id = $1', [msg.id], c);
    await q('DELETE FROM messages WHERE id = $1', [msg.id], c);
    return f.map((x) => x.storage_name);
  });
  await removeStoredFiles(files);
  emitToChat(msg.chat_id, 'message:deleted', { chatId: msg.chat_id, id: msg.id });
  res.json({ ok: true });
});

// ---- attachment download -------------------------------------------------------------------

chatsRouter.get('/attachments/:id', async (req, res) => {
  const me = userAuth(req).userId;
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('File not found');
  const att = await q1<{ chat_id: number; original_name: string; mime_type: string; is_image: boolean; storage_name: string }>(
    'SELECT chat_id, original_name, mime_type, is_image, storage_name FROM attachments WHERE id = $1',
    [id],
  );
  if (!att) throw notFound('File not found');
  // Access follows current membership: losing access to a chat means losing its files.
  await requireMember(att.chat_id, me);
  const file = storagePath(att.storage_name);
  if (!fs.existsSync(file)) throw notFound('File not found');
  const inline = req.query.inline === '1' && att.is_image;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  // attachment() guesses Content-Type from the file name, so set the real type afterwards.
  res.attachment(att.original_name);
  res.setHeader('Content-Type', inline ? att.mime_type : 'application/octet-stream');
  if (inline) res.setHeader('Content-Disposition', res.getHeader('Content-Disposition')!.toString().replace(/^attachment/, 'inline'));
  res.sendFile(file);
});
