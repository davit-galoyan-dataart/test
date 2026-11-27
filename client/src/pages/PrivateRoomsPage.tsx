import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { CreateRoomModal } from '../components/CreateRoomModal';
import { Badge, formatDateTime } from '../components/ui';
import { useStore } from '../store';
import type { Invitation } from '../types';

export function PrivateRoomsPage() {
  const chats = useStore((s) => s.chats);
  const invitations = useStore((s) => s.invitations);
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();
  const rooms = chats.filter((c) => c.kind === 'room' && c.visibility === 'private');

  const accept = async (inv: Invitation) => {
    try {
      await api.post(`/rooms/${inv.room_id}/join`);
      await Promise.all([useStore.getState().loadChats(), useStore.getState().loadInvitations()]);
      navigate(`/chat/${inv.room_id}`);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
      void useStore.getState().loadInvitations();
    }
  };
  const decline = async (inv: Invitation) => {
    await api.del(`/invitations/${inv.room_id}`).catch((e) => useStore.getState().showToast(errorText(e)));
    void useStore.getState().loadInvitations();
  };

  return (
    <main className="main page">
      <div className="page-header">
        <h2>Private rooms</h2>
        <button className="btn primary" onClick={() => setCreating(true)}>
          + Create room
        </button>
      </div>

      <h3>Invitations</h3>
      {invitations.length === 0 ? (
        <p className="muted">No pending invitations.</p>
      ) : (
        <table className="table">
          <tbody>
            {invitations.map((inv) => (
              <tr key={inv.room_id}>
                <td>
                  <b># {inv.name}</b> {inv.visibility === 'private' && <span className="tag">private</span>}
                  <div className="muted small">{inv.description}</div>
                </td>
                <td className="muted small">
                  invited by {inv.invited_by ?? 'someone'} · {formatDateTime(inv.created_at)}
                </td>
                <td className="actions">
                  <button className="mini-btn primary" onClick={() => accept(inv)}>
                    Accept
                  </button>
                  <button className="mini-btn" onClick={() => decline(inv)}>
                    Decline
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>My private rooms</h3>
      {rooms.length === 0 ? (
        <p className="muted">You are not a member of any private room.</p>
      ) : (
        <ul className="plain room-list">
          {rooms.map((r) => (
            <li key={r.id}>
              <button className="link-btn" onClick={() => navigate(`/chat/${r.id}`)}>
                # {r.name}
              </button>{' '}
              <Badge count={r.unread} /> <span className="muted small">{r.role}</span>
              {r.description && <div className="muted small">{r.description}</div>}
            </li>
          ))}
        </ul>
      )}
      {creating && <CreateRoomModal onClose={() => setCreating(false)} />}
    </main>
  );
}
