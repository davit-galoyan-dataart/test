import { useEffect, type ReactNode } from 'react';
import { useStore } from '../store';
import type { Status } from '../types';

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function ConfirmHost() {
  const req = useStore((s) => s.confirmReq);
  if (!req) return null;
  return (
    <Modal title={req.title} onClose={() => req.resolve(false)}>
      <p className="confirm-text">{req.message}</p>
      <div className="modal-actions">
        <button className="btn" onClick={() => req.resolve(false)}>
          Cancel
        </button>
        <button className={`btn ${req.danger ? 'danger' : 'primary'}`} onClick={() => req.resolve(true)} autoFocus>
          {req.confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function Toast() {
  const toast = useStore((s) => s.toast);
  if (!toast) return null;
  return <div className="toast">{toast}</div>;
}

const STATUS_LABEL: Record<Status, string> = { online: 'online', afk: 'AFK', offline: 'offline' };

export function StatusDot({ status }: { status: Status }) {
  return <span className={`status-dot ${status}`} title={STATUS_LABEL[status]} aria-label={STATUS_LABEL[status]} />;
}

export function usePresence(userId: number | undefined | null): Status {
  return useStore((s) => (userId ? (s.presence[userId] ?? 'offline') : 'offline'));
}

export function statusLabel(s: Status) {
  return STATUS_LABEL[s];
}

export function Badge({ count }: { count: number }) {
  if (!count) return null;
  return <span className="badge">{count > 99 ? '99+' : count}</span>;
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })} ${time}`;
}

export function formatDateTime(iso: string) {
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}
