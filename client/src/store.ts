import { create } from 'zustand';
import { api } from './api';
import type { ChatSummary, FriendsData, Invitation, Status, User } from './types';

interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

interface State {
  me: User | null;
  authChecked: boolean;
  connected: boolean;
  chatsLoaded: boolean;
  chats: ChatSummary[];
  presence: Record<number, Status>;
  friends: FriendsData;
  invitations: Invitation[];
  activeChatId: number | null;
  toast: string | null;
  confirmReq: ConfirmRequest | null;

  setMe(me: User | null): void;
  loadChats(): Promise<void>;
  loadFriends(): Promise<void>;
  loadInvitations(): Promise<void>;
  refreshAll(): Promise<void>;
  setUnread(chatId: number, unread: number): void;
  bumpUnread(chatId: number, messageId: number): void;
  showToast(text: string): void;
  confirm(opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }): Promise<boolean>;
}

const emptyFriends: FriendsData = { friends: [], incoming: [], outgoing: [], banned: [] };

export const useStore = create<State>((set, get) => ({
  me: null,
  authChecked: false,
  connected: false,
  chatsLoaded: false,
  chats: [],
  presence: {},
  friends: emptyFriends,
  invitations: [],
  activeChatId: null,
  toast: null,
  confirmReq: null,

  setMe(me) {
    set(me ? { me, authChecked: true } : { me: null, authChecked: true, chatsLoaded: false, chats: [], friends: emptyFriends, invitations: [] });
  },

  async loadChats() {
    const { chats } = await api.get<{ chats: ChatSummary[] }>('/chats');
    const active = get().activeChatId;
    set({ chatsLoaded: true, chats: chats.map((c) => (c.id === active ? { ...c, unread: 0 } : c)) });
  },

  async loadFriends() {
    set({ friends: await api.get<FriendsData>('/friends') });
  },

  async loadInvitations() {
    const { invitations } = await api.get<{ invitations: Invitation[] }>('/invitations');
    set({ invitations });
  },

  async refreshAll() {
    if (!get().me) return;
    await Promise.all([get().loadChats(), get().loadFriends(), get().loadInvitations()]).catch(() => {});
  },

  setUnread(chatId, unread) {
    set({ chats: get().chats.map((c) => (c.id === chatId ? { ...c, unread } : c)) });
  },

  bumpUnread(chatId, messageId) {
    const chats = get().chats;
    if (!chats.some((c) => c.id === chatId)) {
      void get().loadChats();
      return;
    }
    set({ chats: chats.map((c) => (c.id === chatId ? { ...c, unread: c.unread + 1, lastMessageId: messageId } : c)) });
  },

  showToast(text) {
    set({ toast: text });
    window.setTimeout(() => {
      if (get().toast === text) set({ toast: null });
    }, 4000);
  },

  confirm({ title, message, confirmLabel = 'OK', danger = false }) {
    return new Promise<boolean>((resolve) => {
      set({
        confirmReq: {
          title,
          message,
          confirmLabel,
          danger,
          resolve: (ok) => {
            set({ confirmReq: null });
            resolve(ok);
          },
        },
      });
    });
  },
}));

/** Minimal pub/sub for socket events that individual views (the open chat) care about. */
type Handler = (payload: any) => void;
const handlers = new Map<string, Set<Handler>>();
export const bus = {
  on(event: string, fn: Handler) {
    let set = handlers.get(event);
    if (!set) handlers.set(event, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  },
  emit(event: string, payload?: unknown) {
    handlers.get(event)?.forEach((fn) => fn(payload));
  },
};
