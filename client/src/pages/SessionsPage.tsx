import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { formatDateTime } from '../components/ui';
import { disconnectSocket } from '../socket';
import { useStore } from '../store';
import type { SessionInfo } from '../types';

function describeAgent(ua: string) {
  if (!ua) return 'Unknown client';
  const browser =
    /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : ua.split(' ')[0];
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

export function SessionsPage() {
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setSessions((await api.get<{ sessions: SessionInfo[] }>('/sessions')).sessions);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const logout = async (s: SessionInfo) => {
    const ok = await useStore.getState().confirm({
      title: 'Log out session',
      message: s.current ? 'Log out this browser?' : `Log out ${describeAgent(s.userAgent)} (${s.ip})?`,
      confirmLabel: 'Log out',
    });
    if (!ok) return;
    try {
      await api.del(`/sessions/${s.id}`);
      if (s.current) {
        disconnectSocket();
        useStore.getState().setMe(null);
      } else await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <main className="main page">
      <div className="page-header">
        <h2>Active sessions</h2>
      </div>
      <p className="muted">Every browser where you are signed in. Logging out one session does not affect the others.</p>
      {error && <div className="error">{error}</div>}
      <table className="table">
        <thead>
          <tr>
            <th>Browser</th>
            <th>IP address</th>
            <th>Signed in</th>
            <th>Last active</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id} className={s.current ? 'highlight' : ''}>
              <td title={s.userAgent}>
                {describeAgent(s.userAgent)} {s.current && <span className="tag">this browser</span>}
              </td>
              <td>{s.ip || '—'}</td>
              <td>{formatDateTime(s.createdAt)}</td>
              <td>{formatDateTime(s.lastSeenAt)}</td>
              <td className="actions">
                <button className="mini-btn" onClick={() => logout(s)}>
                  Log out
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
