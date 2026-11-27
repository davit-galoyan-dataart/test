import { io, type Socket } from 'socket.io-client';
import { bus, useStore } from './store';
import type { Message, Status } from './types';

let socket: Socket | null = null;
let detachActivity: (() => void) | null = null;

const ACTIVITY_THROTTLE_MS = 10_000;

const tabLooksActive = () => document.visibilityState === 'visible' && document.hasFocus();

/**
 * Reports user interaction in this tab. Leading + trailing throttle: the first interaction after a
 * quiet period is sent at once (AFK -> online is immediate), and the last interaction of a burst is
 * always sent, so the server never sees a user as idle earlier than they really are.
 */
function trackActivity(s: Socket) {
  let lastSent = 0;
  let pending: number | null = null;
  const send = () => {
    lastSent = Date.now();
    pending = null;
    if (s.connected) s.emit('activity');
  };
  const onActivity = () => {
    if (document.visibilityState !== 'visible') return;
    const wait = lastSent + ACTIVITY_THROTTLE_MS - Date.now();
    if (wait <= 0) send();
    else if (pending === null) pending = window.setTimeout(send, wait);
  };
  const events = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'focus'] as const;
  events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
  document.addEventListener('visibilitychange', onActivity);
  return () => {
    events.forEach((e) => window.removeEventListener(e, onActivity));
    document.removeEventListener('visibilitychange', onActivity);
    if (pending !== null) clearTimeout(pending);
  };
}

export function connectSocket(onRevoked: () => void) {
  if (socket) return;
  const s = io({
    path: '/socket.io',
    withCredentials: true,
    auth: (cb) => cb({ active: tabLooksActive() }),
  });
  socket = s;
  const store = useStore;

  s.on('connect', () => store.setState({ connected: true }));
  s.on('disconnect', () => store.setState({ connected: false }));
  s.on('connect_error', (err) => {
    if (err.message === 'unauthorized') onRevoked();
  });
  // Emitted after the server has subscribed this socket to all of the user's chats.
  s.on('ready', () => {
    void store.getState().refreshAll();
    bus.emit('resync');
  });

  s.on('presence:snapshot', (snap: Record<number, Status>) => store.setState({ presence: snap }));
  s.on('presence', ({ userId, status }: { userId: number; status: Status }) => {
    const presence = { ...store.getState().presence };
    if (status === 'offline') delete presence[userId];
    else presence[userId] = status;
    store.setState({ presence });
  });

  s.on('message:new', (m: Message) => {
    const st = store.getState();
    const isActive = st.activeChatId === m.chatId;
    if (!isActive && m.author?.id !== st.me?.id) st.bumpUnread(m.chatId, m.id);
    bus.emit('message:new', m);
  });
  s.on('message:updated', (m: Message) => bus.emit('message:updated', m));
  s.on('message:deleted', (p: { chatId: number; id: number }) => bus.emit('message:deleted', p));

  s.on('chats:changed', () => void store.getState().loadChats());
  // Messages read in a Jabber client.
  s.on('chat:read', ({ chatId }: { chatId: number }) => store.getState().setUnread(chatId, 0));
  s.on('friends:changed', () => void store.getState().loadFriends());
  s.on('invitations:changed', () => void store.getState().loadInvitations());
  s.on('chat:members', (p: { chatId: number }) => {
    void store.getState().loadChats();
    bus.emit('chat:members', p);
  });
  s.on('chat:removed', (p: { chatId: number; reason: string }) => {
    void store.getState().loadChats();
    bus.emit('chat:removed', p);
  });
  s.on('session:revoked', () => onRevoked());

  detachActivity = trackActivity(s);
}

export function disconnectSocket() {
  detachActivity?.();
  detachActivity = null;
  socket?.disconnect();
  socket = null;
  useStore.setState({ connected: false, presence: {} });
}
