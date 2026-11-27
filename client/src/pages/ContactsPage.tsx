import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { StatusDot, statusLabel, usePresence } from '../components/ui';
import { useStore } from '../store';
import type { PersonRef } from '../types';

function FriendRow({ friend }: { friend: PersonRef }) {
  const status = usePresence(friend.id);
  const navigate = useNavigate();
  const { confirm, showToast } = useStore.getState();
  const message = async () => {
    try {
      const { chatId } = await api.post<{ chatId: number }>(`/dialogs/${friend.id}`);
      navigate(`/chat/${chatId}`);
    } catch (e) {
      showToast(errorText(e));
    }
  };
  const remove = async () => {
    if (!(await confirm({ title: 'Remove friend', message: `Remove ${friend.username} from your friends?`, confirmLabel: 'Remove' }))) return;
    await api.del(`/friends/${friend.id}`).catch((e) => showToast(errorText(e)));
  };
  const ban = async () => {
    const ok = await confirm({
      title: 'Ban user',
      message: `Ban ${friend.username}? They will not be able to contact you and your personal chat becomes read-only.`,
      confirmLabel: 'Ban',
      danger: true,
    });
    if (ok) await api.post(`/bans/${friend.id}`).catch((e) => showToast(errorText(e)));
  };
  return (
    <tr>
      <td>
        <StatusDot status={status} /> {friend.username}
        {friend.remote && <span className="tag" title="User of another server (federation)">remote</span>}
      </td>
      <td className="muted">{statusLabel(status)}</td>
      <td className="actions">
        <button className="mini-btn primary" onClick={message}>
          Message
        </button>
        <button className="mini-btn" onClick={remove}>
          Remove
        </button>
        <button className="mini-btn danger" onClick={ban}>
          Ban
        </button>
      </td>
    </tr>
  );
}

export function ContactsPage() {
  const friends = useStore((s) => s.friends);
  const [username, setUsername] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const { showToast } = useStore.getState();

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    try {
      const r = await api.post<{ status: string }>('/friends/requests', { username, message: note });
      setInfo(r.status === 'friends' ? `You and ${username} are now friends` : `Friend request sent to ${username}`);
      setUsername('');
      setNote('');
      void useStore.getState().loadFriends();
    } catch (err) {
      setError(errorText(err));
    }
  };

  const act = (fn: () => Promise<unknown>) => () => fn().catch((e) => showToast(errorText(e)));

  return (
    <main className="main page">
      <div className="page-header">
        <h2>Contacts</h2>
      </div>

      <form className="card form add-friend" onSubmit={send}>
        <h3>Add a friend</h3>
        <div className="row">
          <input placeholder="Username or user@server" value={username} onChange={(e) => setUsername(e.target.value)} required />
          <input placeholder="Message (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} className="grow" />
          <button className="btn primary">Send request</button>
        </div>
        {error && <div className="error">{error}</div>}
        {info && <div className="success">{info}</div>}
      </form>

      {friends.incoming.length > 0 && (
        <>
          <h3>Incoming requests</h3>
          <table className="table">
            <tbody>
              {friends.incoming.map((r) => (
                <tr key={r.id}>
                  <td>
                    <b>{r.username}</b>
                    {r.message && <div className="muted small">“{r.message}”</div>}
                  </td>
                  <td className="actions">
                    <button className="mini-btn primary" onClick={act(() => api.post(`/friends/requests/${r.id}/accept`))}>
                      Accept
                    </button>
                    <button className="mini-btn" onClick={act(() => api.post(`/friends/requests/${r.id}/decline`))}>
                      Decline
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <h3>Friends ({friends.friends.length})</h3>
      {friends.friends.length === 0 ? (
        <p className="muted">No friends yet. Send a request by username, or from a room's member list.</p>
      ) : (
        <table className="table">
          <tbody>
            {friends.friends.map((f) => (
              <FriendRow key={f.id} friend={f} />
            ))}
          </tbody>
        </table>
      )}

      {friends.outgoing.length > 0 && (
        <>
          <h3>Sent requests</h3>
          <table className="table">
            <tbody>
              {friends.outgoing.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.username} <span className="muted small">awaiting confirmation</span>
                  </td>
                  <td className="actions">
                    <button className="mini-btn" onClick={act(() => api.del(`/friends/requests/${r.id}`))}>
                      Cancel
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {friends.banned.length > 0 && (
        <>
          <h3>Banned users</h3>
          <table className="table">
            <tbody>
              {friends.banned.map((b) => (
                <tr key={b.id}>
                  <td>{b.username}</td>
                  <td className="actions">
                    <button className="mini-btn" onClick={act(() => api.del(`/bans/${b.id}`))}>
                      Unban
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </main>
  );
}
