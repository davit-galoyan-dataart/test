import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { CreateRoomModal } from '../components/CreateRoomModal';
import { useStore } from '../store';
import type { PublicRoom } from '../types';

export function PublicRoomsPage() {
  const [rooms, setRooms] = useState<PublicRoom[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    const t = window.setTimeout(async () => {
      try {
        const r = await api.get<{ rooms: PublicRoom[] }>(`/rooms/public?q=${encodeURIComponent(search)}`);
        if (!cancelled) setRooms(r.rooms);
      } catch (e) {
        useStore.getState().showToast(errorText(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [search]);

  const join = async (room: PublicRoom) => {
    try {
      await api.post(`/rooms/${room.id}/join`);
      await useStore.getState().loadChats();
      navigate(`/chat/${room.id}`);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    }
  };

  return (
    <main className="main page">
      <div className="page-header">
        <h2>Public rooms</h2>
        <button className="btn primary" onClick={() => setCreating(true)}>
          + Create room
        </button>
      </div>
      <input className="search wide" placeholder="Search rooms by name or description…" value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
      {loading ? (
        <div className="empty">Loading…</div>
      ) : rooms.length === 0 ? (
        <div className="empty">No rooms found.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Room</th>
              <th>Description</th>
              <th className="num">Members</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">
                  <b># {r.name}</b>
                </td>
                <td className="desc-cell">{r.description}</td>
                <td className="num">{r.memberCount}</td>
                <td className="actions">
                  {r.isMember ? (
                    <button className="mini-btn" onClick={() => navigate(`/chat/${r.id}`)}>
                      Open
                    </button>
                  ) : r.isBanned ? (
                    <span className="muted">banned</span>
                  ) : (
                    <button className="mini-btn primary" onClick={() => join(r)}>
                      Join
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {creating && <CreateRoomModal onClose={() => setCreating(false)} />}
    </main>
  );
}
