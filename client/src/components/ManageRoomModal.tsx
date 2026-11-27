import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { useStore } from '../store';
import type { ChatDetails, Member, RoomBan } from '../types';
import { formatDateTime, Modal, StatusDot, statusLabel, usePresence } from './ui';

type Tab = 'members' | 'admins' | 'banned' | 'invitations' | 'settings';

function MemberStatus({ id }: { id: number }) {
  const s = usePresence(id);
  return (
    <span className="nowrap">
      <StatusDot status={s} /> {statusLabel(s)}
    </span>
  );
}

export function ManageRoomModal({ details, onClose, onChanged }: { details: ChatDetails; onClose: () => void; onChanged: () => void }) {
  const me = useStore((s) => s.me)!;
  const [tab, setTab] = useState<Tab>('members');
  const [search, setSearch] = useState('');
  const [bans, setBans] = useState<RoomBan[]>([]);
  const [inviteName, setInviteName] = useState('');
  const [name, setName] = useState(details.name);
  const [description, setDescription] = useState(details.description);
  const [visibility, setVisibility] = useState(details.visibility ?? 'public');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const navigate = useNavigate();
  const { confirm } = useStore.getState();
  const isOwner = details.myRole === 'owner';
  const roomId = details.id;

  const loadBans = useCallback(async () => {
    try {
      setBans((await api.get<{ bans: RoomBan[] }>(`/rooms/${roomId}/bans`)).bans);
    } catch (e) {
      setError(errorText(e));
    }
  }, [roomId]);

  useEffect(() => {
    if (tab === 'banned') void loadBans();
  }, [tab, loadBans, details]);

  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setError('');
    setInfo('');
    try {
      await fn();
      if (success) setInfo(success);
      onChanged();
      if (tab === 'banned') await loadBans();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const ban = async (m: Member, verb: 'Ban' | 'Remove') => {
    const ok = await confirm({
      title: verb === 'Ban' ? 'Ban user' : 'Remove member',
      message: `${verb} ${m.username}? They lose access to the room, its messages and files, and cannot rejoin until unbanned.`,
      confirmLabel: verb,
      danger: true,
    });
    if (ok) await run(() => api.del(`/rooms/${roomId}/members/${m.id}`), `${m.username} was removed and banned`);
  };

  const canActOn = (m: Member) => m.id !== me.id && m.role !== 'owner' && (isOwner || m.role === 'member');
  const term = search.trim().toLowerCase();
  const members = details.members.filter((m) => !term || m.username.toLowerCase().includes(term));

  const saveSettings = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.patch(`/rooms/${roomId}`, { name, description, visibility });
      await useStore.getState().loadChats();
    }, 'Settings saved');
  };

  const deleteRoom = async () => {
    const ok = await confirm({
      title: 'Delete room',
      message: `Delete #${details.name} permanently? All messages, files and images in it are deleted. This cannot be undone.`,
      confirmLabel: 'Delete room',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/rooms/${roomId}`);
      onClose();
      await useStore.getState().loadChats();
      navigate('/');
    } catch (e) {
      setError(errorText(e));
    }
  };

  const invite = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.post(`/rooms/${roomId}/invitations`, { username: inviteName });
      setInviteName('');
    }, `Invitation sent to ${inviteName}`);
  };

  const tabs: [Tab, string][] = [
    ['members', 'Members'],
    ['admins', 'Admins'],
    ['banned', 'Banned users'],
    ['invitations', 'Invitations'],
    ['settings', 'Settings'],
  ];

  return (
    <Modal title={`Manage room: #${details.name}`} onClose={onClose} wide>
      <div className="tabs" role="tablist">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className={`tab ${tab === key ? 'active' : ''}`}
            onClick={() => {
              setTab(key);
              setError('');
              setInfo('');
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <div className="error">{error}</div>}
      {info && <div className="success">{info}</div>}

      {tab === 'members' && (
        <>
          <input className="search" placeholder="Search member" value={search} onChange={(e) => setSearch(e.target.value)} />
          <table className="table">
            <thead>
              <tr>
                <th>Username</th>
                <th>Status</th>
                <th>Role</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id}>
                  <td>{m.username}</td>
                  <td>
                    <MemberStatus id={m.id} />
                  </td>
                  <td className="capitalize">{m.role}</td>
                  <td className="actions">
                    {m.role === 'owner' && <span className="muted">—</span>}
                    {m.role === 'member' && (
                      <button className="mini-btn" onClick={() => run(() => api.post(`/rooms/${roomId}/admins/${m.id}`), `${m.username} is now an admin`)}>
                        Make admin
                      </button>
                    )}
                    {m.role === 'admin' && m.id !== me.id && (
                      <button className="mini-btn" onClick={() => run(() => api.del(`/rooms/${roomId}/admins/${m.id}`), `${m.username} is no longer an admin`)}>
                        Remove admin
                      </button>
                    )}
                    {canActOn(m) && (
                      <>
                        <button className="mini-btn danger" onClick={() => ban(m, 'Ban')}>
                          Ban
                        </button>
                        {m.role === 'member' && (
                          <button className="mini-btn danger" onClick={() => ban(m, 'Remove')}>
                            Remove from room
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'admins' && (
        <div className="tab-body">
          <p>Current admins: {details.members.filter((m) => m.role !== 'member').map((m) => m.username).join(', ')}</p>
          <ul className="plain admin-list">
            {details.members
              .filter((m) => m.role !== 'member')
              .map((m) => (
                <li key={m.id}>
                  <b>{m.username}</b>
                  {m.role === 'owner' ? (
                    <span className="muted"> = owner (cannot lose admin rights)</span>
                  ) : (
                    m.id !== me.id && (
                      <button className="mini-btn" onClick={() => run(() => api.del(`/rooms/${roomId}/admins/${m.id}`), `${m.username} is no longer an admin`)}>
                        Remove admin
                      </button>
                    )
                  )}
                </li>
              ))}
          </ul>
          <p className="muted small">Make members admins from the Members tab.</p>
        </div>
      )}

      {tab === 'banned' && (
        <table className="table">
          <thead>
            <tr>
              <th>Username</th>
              <th>Banned by</th>
              <th>Date/time</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {bans.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  Nobody is banned.
                </td>
              </tr>
            )}
            {bans.map((b) => (
              <tr key={b.id}>
                <td>{b.username}</td>
                <td>{b.banned_by ?? '—'}</td>
                <td>{formatDateTime(b.created_at)}</td>
                <td>
                  <button className="mini-btn" onClick={() => run(() => api.del(`/rooms/${roomId}/bans/${b.id}`), `${b.username} was unbanned`)}>
                    Unban
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {tab === 'invitations' && (
        <form className="form inline-form" onSubmit={invite}>
          <label>
            Invite by username
            <input value={inviteName} onChange={(e) => setInviteName(e.target.value)} required />
          </label>
          <button className="btn primary">Send invite</button>
        </form>
      )}

      {tab === 'settings' &&
        (isOwner ? (
          <form className="form" onSubmit={saveSettings}>
            <label>
              Room name
              <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
            </label>
            <label>
              Description
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={1000} />
            </label>
            <fieldset className="radio-row">
              <legend>Visibility</legend>
              <label>
                <input type="radio" checked={visibility === 'public'} onChange={() => setVisibility('public')} /> Public
              </label>
              <label>
                <input type="radio" checked={visibility === 'private'} onChange={() => setVisibility('private')} /> Private
              </label>
            </fieldset>
            <div className="modal-actions spread">
              <button type="button" className="btn danger" onClick={deleteRoom}>
                Delete room
              </button>
              <button className="btn primary">Save changes</button>
            </div>
          </form>
        ) : (
          <p className="muted">Only the owner ({details.owner?.username}) can change room settings or delete the room.</p>
        ))}
    </Modal>
  );
}
