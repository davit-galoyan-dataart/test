import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, errorText } from '../api';
import { useStore } from '../store';
import type { User } from '../types';

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <header className="auth-header">
        <Link to="/" className="logo">
          💬 Classic Chat
        </Link>
        <nav>
          <Link to="/login">Sign in</Link>
          <Link to="/register">Register</Link>
        </nav>
      </header>
      <main className="auth-main">{children}</main>
    </div>
  );
}

function useSubmit<T>(fn: () => Promise<T>) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const { error, busy, submit } = useSubmit(async () => {
    const { user } = await api.post<{ user: User }>('/auth/login', { email, password, remember });
    useStore.getState().setMe(user);
  });
  return (
    <AuthLayout>
      <form className="card auth-card" onSubmit={submit}>
        <h2>Sign in</h2>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus autoComplete="email" />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Keep me signed in
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>
          Sign in
        </button>
        <Link to="/forgot-password" className="muted-link">
          Forgot password?
        </Link>
        <p className="muted">
          No account? <Link to="/register">Register</Link>
        </p>
      </form>
    </AuthLayout>
  );
}

export function RegisterPage() {
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const { error, busy, submit } = useSubmit(async () => {
    if (password !== confirm) throw new Error('Passwords do not match');
    const { user } = await api.post<{ user: User }>('/auth/register', { email, username, password });
    useStore.getState().setMe(user);
  });
  return (
    <AuthLayout>
      <form className="card auth-card" onSubmit={submit}>
        <h2>Register</h2>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus autoComplete="email" />
        </label>
        <label>
          Username
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            minLength={3}
            maxLength={32}
            pattern="[A-Za-z0-9_.\-]+"
            title="Letters, digits, _ . -"
            autoComplete="username"
          />
          <small className="muted">Cannot be changed later.</small>
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete="new-password" />
        </label>
        <label>
          Confirm password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        </label>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>
          Create account
        </button>
        <p className="muted">
          Already registered? <Link to="/login">Sign in</Link>
        </p>
      </form>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { error, busy, submit } = useSubmit(async () => {
    await api.post('/auth/forgot-password', { email });
    setSent(true);
  });
  return (
    <AuthLayout>
      <form className="card auth-card" onSubmit={submit}>
        <h2>Forgot password</h2>
        {sent ? (
          <p>If an account exists for that address, a reset link has been sent. Check your inbox.</p>
        ) : (
          <>
            <label>
              Enter your email to reset password
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
            </label>
            {error && <div className="error">{error}</div>}
            <button className="btn primary" disabled={busy}>
              Send reset link
            </button>
          </>
        )}
        <Link to="/login" className="muted-link">
          Back to sign in
        </Link>
      </form>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const { error, busy, submit } = useSubmit(async () => {
    if (password !== confirm) throw new Error('Passwords do not match');
    await api.post('/auth/reset-password', { token: params.get('token') ?? '', password });
    setDone(true);
    useStore.getState().setMe(null);
    window.setTimeout(() => navigate('/login'), 1500);
  });
  return (
    <AuthLayout>
      <form className="card auth-card" onSubmit={submit}>
        <h2>Choose a new password</h2>
        {done ? (
          <p>Password updated. Redirecting to sign in…</p>
        ) : (
          <>
            <label>
              New password
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoFocus />
            </label>
            <label>
              Confirm password
              <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            </label>
            {error && <div className="error">{error}</div>}
            <button className="btn primary" disabled={busy}>
              Set password
            </button>
          </>
        )}
      </form>
    </AuthLayout>
  );
}
