import { q, type Db, pool } from './db.js';

export interface AttachmentDto {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  comment: string;
}

export interface MessageDto {
  id: number;
  chatId: number;
  author: { id: number; username: string } | null;
  body: string;
  replyTo: { id: number; authorName: string | null; body: string; hasAttachments: boolean } | null;
  createdAt: string;
  editedAt: string | null;
  attachments: AttachmentDto[];
}

const SELECT = `
  SELECT m.id, m.chat_id, m.author_id, u.username AS author_name, m.body, m.created_at, m.edited_at,
         r.id AS reply_id, r.body AS reply_body, ru.username AS reply_author,
         EXISTS (SELECT 1 FROM attachments ra WHERE ra.message_id = r.id) AS reply_has_att
    FROM messages m
    LEFT JOIN users u ON u.id = m.author_id
    LEFT JOIN messages r ON r.id = m.reply_to_id
    LEFT JOIN users ru ON ru.id = r.author_id`;

async function hydrate(rows: any[], db: Db): Promise<MessageDto[]> {
  if (!rows.length) return [];
  const atts = await q(
    `SELECT id, message_id, original_name, mime_type, size_bytes, is_image, comment
       FROM attachments WHERE message_id = ANY($1::bigint[]) ORDER BY created_at, id`,
    [rows.map((r) => r.id)],
    db,
  );
  const byMsg = new Map<number, AttachmentDto[]>();
  for (const a of atts) {
    const list = byMsg.get(a.message_id) ?? [];
    list.push({
      id: a.id,
      name: a.original_name,
      mimeType: a.mime_type,
      size: a.size_bytes,
      isImage: a.is_image,
      comment: a.comment,
    });
    byMsg.set(a.message_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    chatId: r.chat_id,
    author: r.author_id ? { id: r.author_id, username: r.author_name } : null,
    body: r.body,
    replyTo: r.reply_id
      ? { id: r.reply_id, authorName: r.reply_author, body: r.reply_body.slice(0, 300), hasAttachments: r.reply_has_att }
      : null,
    createdAt: r.created_at.toISOString(),
    editedAt: r.edited_at ? r.edited_at.toISOString() : null,
    attachments: byMsg.get(r.id) ?? [],
  }));
}

export async function loadMessage(id: number, db: Db = pool): Promise<MessageDto | null> {
  const rows = await q(`${SELECT} WHERE m.id = $1`, [id], db);
  return (await hydrate(rows, db))[0] ?? null;
}

/** A page of history, oldest first, strictly older than `before` when given. */
export async function loadHistory(chatId: number, before: number | null, limit: number): Promise<MessageDto[]> {
  const rows = await q(
    `${SELECT} WHERE m.chat_id = $1 AND ($2::bigint IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
    [chatId, before, limit],
  );
  return (await hydrate(rows, pool)).reverse();
}
