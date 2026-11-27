import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { disconnectSocket } from '../socket';
import { useStore } from '../store';
import { AdminPage } from '../pages/AdminPage';
import { ContactsPage } from '../pages/ContactsPage';
import { PrivateRoomsPage } from '../pages/PrivateRoomsPage';
import { ProfilePage } from '../pages/ProfilePage';
import { PublicRoomsPage } from '../pages/PublicRoomsPage';
import { SessionsPage } from '../pages/SessionsPage';
import { ChatPage } from './ChatPage';
import { Sidebar } from './Sidebar';
import { Badge, ConfirmHost, Toast } from './ui';

function ProfileMenu() {
  const me = useStore((s) => s.me)!;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };
  return (
    <div className="dropdown" ref={ref}>
      <button className="nav-link" onClick={() => setOpen(!open)} aria-expanded={open}>
        {me.username} ▾
      </button>
      {open && (
        <div className="dropdown-menu">
          <button onClick={() => go('/profile')}>Profile</button>
          <button onClick={() => go('/profile#password')}>Change password</button>
          <button onClick={() => go('/profile#delete')} className="danger-text">
            Delete account
          </button>
        </div>
      )}
    </div>
  );
}

function TopBar() {
  const invitations = useStore((s) => s.invitations.length);
  const incoming = useStore((s) => s.friends.incoming.length);
  const connected = useStore((s) => s.connected);
  const isAdmin = useStore((s) => !!s.me?.isAdmin);
  const navigate = useNavigate();
  const signOut = async () => {
    await api.post('/auth/logout').catch(() => {});
    disconnectSocket();
    useStore.getState().setMe(null);
    navigate('/login');
  };
  return (
    <header className="topbar">
      <NavLink to="/" className="logo">
        💬 Classic Chat
      </NavLink>
      <nav className="topnav">
        <NavLink to="/rooms" className="nav-link">
          Public Rooms
        </NavLink>
        <NavLink to="/private" className="nav-link">
          Private Rooms <Badge count={invitations} />
        </NavLink>
        <NavLink to="/contacts" className="nav-link">
          Contacts <Badge count={incoming} />
        </NavLink>
        <NavLink to="/sessions" className="nav-link">
          Sessions
        </NavLink>
        {isAdmin && (
          <NavLink to="/admin" className="nav-link">
            Admin
          </NavLink>
        )}
        <ProfileMenu />
        <button className="nav-link" onClick={signOut}>
          Sign out
        </button>
      </nav>
      {!connected && <span className="conn-warning">Reconnecting…</span>}
    </header>
  );
}

function Home() {
  const chats = useStore((s) => s.chats);
  const loaded = useStore((s) => s.chatsLoaded);
  if (!loaded) return <main className="main"><div className="empty">Loading…</div></main>;
  const first = chats.find((c) => c.kind === 'room') ?? chats[0];
  return first ? <Navigate to={`/chat/${first.id}`} replace /> : <Navigate to="/rooms" replace />;
}

export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  return (
    <div className="app">
      <TopBar />
      <div className={`layout ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
        <Sidebar open={sidebarOpen} onToggle={() => setSidebarOpen(!sidebarOpen)} />
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/chat/:chatId" element={<ChatPage />} />
          <Route path="/rooms" element={<PublicRoomsPage />} />
          <Route path="/private" element={<PrivateRoomsPage />} />
          <Route path="/contacts" element={<ContactsPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      <ConfirmHost />
      <Toast />
    </div>
  );
}
