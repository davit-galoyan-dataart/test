import { memo } from 'react';
import type { Message } from '../types';
import { formatSize, formatTime } from './ui';

interface Props {
  message: Message;
  prev?: Message;
  mine: boolean;
  canModerate: boolean;
  canWrite: boolean;
  onReply(): void;
  onEdit(): void;
  onDelete(): void;
  onJump(id: number): void;
  onMediaLoad(): void;
}

const dayKey = (iso: string) => new Date(iso).toDateString();

function MessageItemImpl({ message: m, prev, mine, canModerate, canWrite, onReply, onEdit, onDelete, onJump, onMediaLoad }: Props) {
  const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
  const author = m.author?.username ?? 'Deleted user';
  return (
    <>
      {newDay && (
        <div className="day-divider">
          <span>{new Date(m.createdAt).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        </div>
      )}
      <div className={`message ${mine ? 'mine' : ''}`} id={`msg-${m.id}`}>
        <div className="message-meta">
          <span className="message-time" title={new Date(m.createdAt).toLocaleString()}>
            [{formatTime(m.createdAt)}]
          </span>
          <span className={`message-author ${m.author ? '' : 'deleted'}`}>{author}:</span>
          {m.editedAt && (
            <span className="edited" title={`Edited ${new Date(m.editedAt).toLocaleString()}`}>
              (edited)
            </span>
          )}
          <span className="message-actions">
            {canWrite && (
              <button onClick={onReply} title="Reply">
                ↩ Reply
              </button>
            )}
            {mine && canWrite && (
              <button onClick={onEdit} title="Edit">
                ✎ Edit
              </button>
            )}
            {(mine || canModerate) && (
              <button onClick={onDelete} title="Delete" className="danger-text">
                🗑 Delete
              </button>
            )}
          </span>
        </div>
        {m.replyTo && (
          <button className="reply-quote" onClick={() => onJump(m.replyTo!.id)}>
            <span className="reply-author">↪ {m.replyTo.authorName ?? 'Deleted user'}</span>
            <span className="reply-body">{m.replyTo.body || (m.replyTo.hasAttachments ? '📎 attachment' : '')}</span>
          </button>
        )}
        {m.body && <div className="message-body">{m.body}</div>}
        {m.attachments.length > 0 && (
          <div className="attachments">
            {m.attachments.map((a) =>
              a.isImage ? (
                <figure key={a.id} className="att-image">
                  <a href={`/api/attachments/${a.id}?inline=1`} target="_blank" rel="noreferrer">
                    <img src={`/api/attachments/${a.id}?inline=1`} alt={a.name} loading="lazy" onLoad={onMediaLoad} />
                  </a>
                  <figcaption>
                    <a href={`/api/attachments/${a.id}`} download={a.name}>
                      {a.name}
                    </a>{' '}
                    <span className="muted">({formatSize(a.size)})</span>
                    {a.comment && <div className="att-comment">{a.comment}</div>}
                  </figcaption>
                </figure>
              ) : (
                <div key={a.id} className="att-file">
                  <span className="att-icon">📄</span>
                  <div>
                    <a href={`/api/attachments/${a.id}`} download={a.name}>
                      {a.name}
                    </a>{' '}
                    <span className="muted">({formatSize(a.size)})</span>
                    {a.comment && <div className="att-comment">comment: {a.comment}</div>}
                  </div>
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </>
  );
}

export const MessageItem = memo(MessageItemImpl, (a, b) => a.message === b.message && a.prev?.createdAt === b.prev?.createdAt && a.canModerate === b.canModerate && a.canWrite === b.canWrite);
