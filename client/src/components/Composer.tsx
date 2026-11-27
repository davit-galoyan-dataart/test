import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { api, errorText } from '../api';
import { useStore } from '../store';
import type { Message } from '../types';
import { formatSize } from './ui';

const MAX_TEXT_BYTES = 3 * 1024;
const MAX_FILE = 20 * 1024 * 1024;
const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_FILES = 10;

const EMOJI = '😀 😂 😊 😍 😎 🤔 😅 😢 😡 👍 👎 👏 🙏 🙌 💪 👋 ✌️ 🤝 ❤️ 🔥 🎉 ✨ ⭐ ✅ ❌ ⚠️ 💡 📎 📌 🚀 ☕ 🍕 🐛 💬 👀 🤷'.split(' ');

interface Pending {
  key: string;
  file: File;
  comment: string;
  preview: string | null;
}

interface Props {
  chatId: number;
  readOnly: boolean;
  replyTo: Message | null;
  editing: Message | null;
  onCancelReply(): void;
  onCancelEdit(): void;
  onSent(): void;
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

export function Composer({ chatId, readOnly, replyTo, editing, onCancelReply, onCancelEdit, onSent }: Props) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const draftBeforeEdit = useRef('');

  useEffect(() => {
    if (editing) {
      draftBeforeEdit.current = text;
      setText(editing.body);
    } else {
      setText(draftBeforeEdit.current);
      draftBeforeEdit.current = '';
    }
    inputRef.current?.focus();
  }, [editing]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo]);

  useEffect(() => () => files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-grow the textarea up to a limit.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  const toast = (t: string) => useStore.getState().showToast(t);

  const addFiles = (list: FileList | File[]) => {
    const next: Pending[] = [];
    for (const file of Array.from(list)) {
      const isImage = file.type.startsWith('image/');
      if (isImage && file.size > MAX_IMAGE) {
        toast(`"${file.name}" is larger than 3 MB (image limit)`);
        continue;
      }
      if (file.size > MAX_FILE) {
        toast(`"${file.name}" is larger than 20 MB`);
        continue;
      }
      next.push({
        key: `${Date.now()}-${Math.random()}`,
        file,
        comment: '',
        preview: isImage ? URL.createObjectURL(file) : null,
      });
    }
    setFiles((prev) => {
      const all = [...prev, ...next];
      if (all.length > MAX_FILES) toast(`At most ${MAX_FILES} files per message`);
      return all.slice(0, MAX_FILES);
    });
  };

  const removeFile = (key: string) => {
    setFiles((prev) => {
      const f = prev.find((x) => x.key === key);
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return prev.filter((x) => x.key !== key);
    });
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (editing) return;
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length) {
      e.preventDefault();
      addFiles(
        pasted.map((f) =>
          // Screenshots arrive as "image.png"; give them a unique, descriptive name.
          f.name === 'image.png' ? new File([f], `pasted-${new Date().toISOString().replace(/[:.]/g, '-')}.png`, { type: f.type }) : f,
        ),
      );
    }
  };

  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    setText(next);
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const bytes = byteLength(text);
  const tooLong = bytes > MAX_TEXT_BYTES;

  const submit = async () => {
    if (busy || tooLong) return;
    const body = text.trim() ? text : '';
    try {
      setBusy(true);
      if (editing) {
        if (!body && editing.attachments.length === 0) return;
        await api.patch(`/messages/${editing.id}`, { body });
      } else {
        if (!body && files.length === 0) return;
        if (files.length) {
          const fd = new FormData();
          fd.append('body', body);
          if (replyTo) fd.append('replyToId', String(replyTo.id));
          for (const f of files) {
            fd.append('files', f.file, f.file.name);
            fd.append('comments', f.comment);
          }
          await api.post(`/chats/${chatId}/messages`, fd);
        } else {
          await api.post(`/chats/${chatId}/messages`, { body, replyToId: replyTo?.id ?? null });
        }
        files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
        setFiles([]);
      }
      draftBeforeEdit.current = '';
      setText('');
      onSent();
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      if (editing) onCancelEdit();
      else if (replyTo) onCancelReply();
    }
  };

  if (readOnly) {
    return (
      <div className="composer readonly">
        This conversation is read-only. You can message only friends, and neither of you may have banned the other.
      </div>
    );
  }

  return (
    <div
      className="composer"
      onDragOver={(e) => {
        if (!editing && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (editing || !e.dataTransfer.files.length) return;
        e.preventDefault();
        addFiles(e.dataTransfer.files);
      }}
    >
      {(replyTo || editing) && (
        <div className="composer-context">
          {editing ? (
            <span>✎ Editing message</span>
          ) : (
            <span>
              ↩ Replying to <b>{replyTo!.author?.username ?? 'Deleted user'}</b>: <span className="muted">{replyTo!.body.slice(0, 80)}</span>
            </span>
          )}
          <button className="icon-btn" onClick={editing ? onCancelEdit : onCancelReply} aria-label="Cancel">
            ✕
          </button>
        </div>
      )}
      {files.length > 0 && (
        <div className="pending-files">
          {files.map((f) => (
            <div key={f.key} className="pending-file">
              {f.preview ? <img src={f.preview} alt="" /> : <span className="att-icon">📄</span>}
              <div className="pending-info">
                <div className="pending-name" title={f.file.name}>
                  {f.file.name} <span className="muted">({formatSize(f.file.size)})</span>
                </div>
                <input
                  placeholder="Add a comment (optional)"
                  value={f.comment}
                  maxLength={500}
                  onChange={(e) => setFiles((prev) => prev.map((x) => (x.key === f.key ? { ...x, comment: e.target.value } : x)))}
                />
              </div>
              <button className="icon-btn" onClick={() => removeFile(f.key)} aria-label="Remove file">
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="composer-row">
        <div className="emoji-wrap">
          <button className="btn" onClick={() => setEmojiOpen(!emojiOpen)} title="Emoji" aria-label="Emoji">
            🙂
          </button>
          {emojiOpen && (
            <div className="emoji-picker">
              {EMOJI.map((e) => (
                <button key={e} onClick={() => insertEmoji(e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
        </div>
        {!editing && (
          <>
            <button className="btn" onClick={() => fileRef.current?.click()} title="Attach files">
              📎 Attach
            </button>
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <textarea
          ref={inputRef}
          className="composer-input"
          placeholder={editing ? 'Edit message…' : 'Type a message… (Enter to send, Shift+Enter for a new line, paste images)'}
          value={text}
          rows={1}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <button className="btn primary" onClick={() => void submit()} disabled={busy || tooLong}>
          {busy ? 'Sending…' : editing ? 'Save' : 'Send'}
        </button>
      </div>
      {bytes > MAX_TEXT_BYTES * 0.8 && (
        <div className={`byte-counter ${tooLong ? 'error' : 'muted'}`}>
          {bytes} / {MAX_TEXT_BYTES} bytes
        </div>
      )}
    </div>
  );
}
