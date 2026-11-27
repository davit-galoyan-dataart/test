import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { api, errorText } from '../api';
import { disconnectSocket } from '../socket';
import { useStore } from '../store';

export function ProfilePage() {
  const me = useStore((s) => s.me)!;
  const { hash } = useLocation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [delPassword, setDelPassword] = useState('');
  const [delError, setDelError] = useState('');

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth' });
  }, [hash]);

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    if (next !== confirmNext) return setPwMsg({ ok: false, text: 'New passwords do not match' });
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      setPwMsg({ ok: true, text: 'Password changed' });
      setCurrent('');
      setNext('');
      setConfirmNext('');
    } catch (err) {
      setPwMsg({ ok: false, text: errorText(err) });
    }
  };

  const deleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    setDelError('');
    const ok = await useStore.getState().confirm({
      title: 'Delete account',
      message:
        'Delete your account permanently? Rooms you own are deleted with all their messages and files, and you leave all other rooms.',
      confirmLabel: 'Delete my account',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del('/account', { password: delPassword });
      disconnectSocket();
      useStore.getState().setMe(null);
    } catch (err) {
      setDelError(errorText(err));
    }
  };

  return (
    <main className="main page narrow">
      <div className="page-header">
        <h2>Profile</h2>
      </div>
      <div className="card">
        <div className="kv">
          <b>Username:</b> {me.username} <span className="muted small">(cannot be changed)</span>
        </div>
        <div className="kv">
          <b>Email:</b> {me.email}
        </div>
      </div>

      <form className="card form" id="password" onSubmit={changePassword}>
        <h3>Change password</h3>
        <label>
          Current password
          <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" />
        </label>
        <label>
          New password
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={6} autoComplete="new-password" />
        </label>
        <label>
          Confirm new password
          <input type="password" value={confirmNext} onChange={(e) => setConfirmNext(e.target.value)} required autoComplete="new-password" />
        </label>
        {pwMsg && <div className={pwMsg.ok ? 'success' : 'error'}>{pwMsg.text}</div>}
        <button className="btn primary">Change password</button>
      </form>

      <form className="card form danger-zone" id="delete" onSubmit={deleteAccount}>
        <h3>Delete account</h3>
        <p className="muted">
          Removes your account. Rooms you own are deleted permanently together with their messages and files. Your membership in
          other rooms is removed.
        </p>
        <label>
          Password
          <input type="password" value={delPassword} onChange={(e) => setDelPassword(e.target.value)} required autoComplete="current-password" />
        </label>
        {delError && <div className="error">{delError}</div>}
        <button className="btn danger">Delete account</button>
      </form>
    </main>
  );
}
