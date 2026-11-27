import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { useStore } from '../store';
import type { ChatDetails, Member, Status } from '../types';
import { ManageRoomModal } from './ManageRoomModal';
import { Modal, StatusDot, statusLabel, usePresence } from './ui';

const statusRank: Record<Status, number> = { online: 0, afk: 1, offline: 2 };

function MemberRow({ member, meId, isFriend, pending }: { member: Member; meId: number; isFriend: boolean; pending: boolean }) {
  const status = usePresence(member.id);
  const [sent, setSent] = useState(false);
  const addFriend = async () => {
    try {
      await api.post('/friends/requests', { userId: member.id });
      setSent(true);
      useStore.getState().showToast(`Friend request sent to ${member.username}`);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    }
  };
  return (
    <li className="member-row">
      <StatusDot status={status} />
      <span className={`member-name ${status}`}>
        {member.username}
        {status !== 'online' && <span className="muted"> ({statusLabel(status)})</span>}
      </span>
      {member.id !== meId && !isFriend && !pending && !sent && (
        <button className="mini-btn" onClick={addFriend} title={`Send a friend request to ${member.username}`}>
          + friend
        </button>
      )}
    </li>
  );
}

function InviteModal({ roomId, onClose }: { roomId: number; onClose: () => void }) {
  const [username, setUsername] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post(`/rooms/${roomId}/invitations`, { username });
      setMsg(`Invitation sent to ${username}`);
      setUsername('');
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <Modal title="Invite user" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>
          Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
        </label>
        {msg && <div className="success">{msg}</div>}
        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary">Send invite</button>
        </div>
      </form>
    </Modal>
  );
}

function RoomPanel({ details, onChanged }: { details: ChatDetails; onChanged: () => void }) {
  const me = useStore((s) => s.me)!;
  const friends = useStore((s) => s.friends);
  const presence = useStore((s) => s.presence);
  const navigate = useNavigate();
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState(false);
  const isAdmin = details.myRole === 'owner' || details.myRole === 'admin';
  const friendIds = new Set(friends.friends.map((f) => f.id));
  const pendingIds = new Set([...friends.outgoing, ...friends.incoming].map((f) => f.id));
  const admins = details.members.filter((m) => m.role !== 'member');
  const members = [...details.members].sort(
    (a, b) =>
      statusRank[presence[a.id] ?? 'offline'] - statusRank[presence[b.id] ?? 'offline'] ||
      a.username.localeCompare(b.username),
  );

  const leave = async () => {
    const ok = await useStore.getState().confirm({
      title: 'Leave room',
      message: `Leave #${details.name}?`,
      confirmLabel: 'Leave',
    });
    if (!ok) return;
    try {
      await api.post(`/rooms/${details.id}/leave`);
      await useStore.getState().loadChats();
      navigate('/');
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    }
  };

  return (
    <aside className="context-panel">
      <section>
        <h4>Room info</h4>
        <div className="kv">{details.visibility === 'private' ? '🔒 Private room' : '🌐 Public room'}</div>
        <div className="kv">Owner: {details.owner?.username ?? '—'}</div>
      </section>
      <section>
        <h4>Admins</h4>
        <ul className="plain">
          {admins.map((a) => (
            <li key={a.id}>
              – {a.username}
              {a.role === 'owner' && <span className="muted"> (owner)</span>}
            </li>
          ))}
        </ul>
      </section>
      <section className="grow">
        <h4>Members ({details.members.length})</h4>
        <ul className="plain members">
          {members.map((m) => (
            <MemberRow key={m.id} member={m} meId={me.id} isFriend={friendIds.has(m.id)} pending={pendingIds.has(m.id)} />
          ))}
        </ul>
      </section>
      <section className="panel-actions">
        <button className="btn block" onClick={() => setInviting(true)}>
          Invite user
        </button>
        {isAdmin && (
          <button className="btn block" onClick={() => setManaging(true)}>
            Manage room
          </button>
        )}
        {details.myRole !== 'owner' && (
          <button className="btn block" onClick={leave}>
            Leave room
          </button>
        )}
      </section>
      {inviting && <InviteModal roomId={details.id} onClose={() => setInviting(false)} />}
      {managing && <ManageRoomModal details={details} onClose={() => setManaging(false)} onChanged={onChanged} />}
    </aside>
  );
}

function DialogPanel({ details }: { details: ChatDetails }) {
  const friends = useStore((s) => s.friends);
  const peer = details.peer;
  const status = usePresence(peer?.id);
  const isFriend = !!peer && friends.friends.some((f) => f.id === peer.id);
  const iBanned = !!peer && friends.banned.some((b) => b.id === peer.id);
  const { confirm, showToast } = useStore.getState();

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      showToast(done);
    } catch (e) {
      showToast(errorText(e));
    }
  };

  if (!peer) {
    return (
      <aside className="context-panel">
        <section>
          <h4>Conversation</h4>
          <p className="muted">This user deleted their account. The history is kept read-only.</p>
        </section>
      </aside>
    );
  }

  return (
    <aside className="context-panel">
      <section>
        <h4>Personal chat</h4>
        <div className="kv">
          <StatusDot status={status} /> {peer.username} <span className="muted">({statusLabel(status)})</span>
        </div>
        {details.readOnly && (
          <p className="muted small">Read-only: you can only message friends, and only while neither of you has banned the other.</p>
        )}
      </section>
      <section className="panel-actions">
        {isFriend && (
          <button
            className="btn block"
            onClick={async () => {
              if (await confirm({ title: 'Remove friend', message: `Remove ${peer.username} from your friends?`, confirmLabel: 'Remove' }))
                await run(() => api.del(`/friends/${peer.id}`), 'Friend removed');
            }}
          >
            Remove friend
          </button>
        )}
        {!isFriend && !iBanned && (
          <button className="btn block" onClick={() => run(() => api.post('/friends/requests', { userId: peer.id }), 'Friend request sent')}>
            Send friend request
          </button>
        )}
        {iBanned ? (
          <button className="btn block" onClick={() => run(() => api.del(`/bans/${peer.id}`), 'User unbanned')}>
            Unban user
          </button>
        ) : (
          <button
            className="btn block danger"
            onClick={async () => {
              const ok = await confirm({
                title: 'Ban user',
                message: `Ban ${peer.username}? They will not be able to contact you, your friendship ends and this conversation becomes read-only.`,
                confirmLabel: 'Ban',
                danger: true,
              });
              if (ok) await run(() => api.post(`/bans/${peer.id}`), 'User banned');
            }}
          >
            Ban user
          </button>
        )}
      </section>
    </aside>
  );
}

export function ChatSidePanel({ details, onChanged }: { details: ChatDetails; onChanged: () => void }) {
  return details.kind === 'room' ? <RoomPanel details={details} onChanged={onChanged} /> : <DialogPanel details={details} />;
}
