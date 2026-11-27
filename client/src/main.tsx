import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { api, setUnauthorizedHandler } from './api';
import { AppShell } from './components/AppShell';
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage } from './pages/AuthPages';
import { connectSocket, disconnectSocket } from './socket';
import { useStore } from './store';
import type { User } from './types';
import './styles.css';

function Root() {
  const me = useStore((s) => s.me);
  const authChecked = useStore((s) => s.authChecked);
  const navigate = useNavigate();

  useEffect(() => {
    const signOutLocally = () => {
      disconnectSocket();
      useStore.getState().setMe(null);
    };
    setUnauthorizedHandler(signOutLocally);
    api
      .get<{ user: User }>('/auth/me')
      .then(({ user }) => useStore.getState().setMe(user))
      .catch(() => useStore.getState().setMe(null));
  }, []);

  // useNavigate() changes identity on every navigation; keep the socket tied to the user only.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const meId = me?.id;
  useEffect(() => {
    if (!meId) return;
    connectSocket(() => {
      disconnectSocket();
      useStore.getState().setMe(null);
      navigateRef.current('/login');
    });
    return () => disconnectSocket();
  }, [meId]);

  if (!authChecked) return <div className="boot">Loading…</div>;

  return (
    <Routes>
      <Route path="/login" element={me ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/register" element={me ? <Navigate to="/" replace /> : <RegisterPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/*" element={me ? <AppShell /> : <Navigate to="/login" replace />} />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  </StrictMode>,
);
