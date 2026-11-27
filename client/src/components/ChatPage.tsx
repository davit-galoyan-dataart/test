import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError, errorText } from '../api';
import { bus, useStore } from '../store';
import type { ChatDetails, Message } from '../types';
import { Composer } from './Composer';
import { ChatSidePanel } from './ChatSidePanel';
import { MessageItem } from './MessageItem';

const PAGE = 50;

export function ChatPage() {
  const chatId = Number(useParams().chatId);
  const navigate = useNavigate();
  const me = useStore((s) => s.me)!;
  const [details, setDetails] = useState<ChatDetails | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [showJump, setShowJump] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const scrollMode = useRef<'bottom' | { prevHeight: number; prevTop: number } | null>(null);
  const lastReadSent = useRef(0);

  // ---- loading ------------------------------------------------------------------------------
  const loadDetails = useCallback(async () => {
    try {
      const { chat } = await api.get<{ chat: ChatDetails }>(`/chats/${chatId}`);
      setDetails(chat);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        useStore.getState().showToast('You no longer have access to this chat');
        navigate('/', { replace: true });
      } else setError(errorText(e));
    }
  }, [chatId, navigate]);

  const markRead = useCallback(
    (messageId: number | undefined) => {
      if (!messageId) return;
      useStore.getState().setUnread(chatId, 0);
      if (messageId <= lastReadSent.current) return;
      lastReadSent.current = messageId;
      api.post(`/chats/${chatId}/read`, { messageId }).catch(() => {});
    },
    [chatId],
  );

  const loadLatest = useCallback(async () => {
    try {
      const r = await api.get<{ messages: Message[]; hasMore: boolean }>(`/chats/${chatId}/messages?limit=${PAGE}`);
      scrollMode.current = 'bottom';
      setMessages(r.messages);
      setHasMore(r.hasMore);
      markRead(r.messages.at(-1)?.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) setError(errorText(e));
    }
  }, [chatId, markRead]);

  useEffect(() => {
    useStore.setState({ activeChatId: chatId });
    lastReadSent.current = 0;
    setDetails(null);
    setMessages([]);
    setReplyTo(null);
    setEditing(null);
    setError('');
    setShowJump(false);
    atBottom.current = true;
    void loadDetails();
    void loadLatest();
    return () => {
      if (useStore.getState().activeChatId === chatId) useStore.setState({ activeChatId: null });
    };
  }, [chatId, loadDetails, loadLatest]);

  const loadOlder = useCallback(async () => {
    if (loadingOlder || !hasMore || messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const r = await api.get<{ messages: Message[]; hasMore: boolean }>(
        `/chats/${chatId}/messages?limit=${PAGE}&before=${messages[0].id}`,
      );
      const el = listRef.current!;
      scrollMode.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop };
      setMessages((prev) => [...r.messages, ...prev]);
      setHasMore(r.hasMore);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    } finally {
      setLoadingOlder(false);
    }
  }, [chatId, hasMore, loadingOlder, messages]);

  // ---- realtime -----------------------------------------------------------------------------
  useEffect(() => {
    const offs = [
      bus.on('message:new', (m: Message) => {
        if (m.chatId !== chatId) return;
        setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
        if (atBottom.current || m.author?.id === me.id) scrollMode.current = 'bottom';
        else setShowJump(true);
        if (document.visibilityState === 'visible') markRead(m.id);
        else if (m.author?.id !== me.id) useStore.getState().bumpUnread(chatId, m.id);
      }),
      bus.on('message:updated', (m: Message) => {
        if (m.chatId !== chatId) return;
        setMessages((prev) =>
          prev.map((x) => {
            if (x.id === m.id) return m;
            if (x.replyTo?.id === m.id) return { ...x, replyTo: { ...x.replyTo, body: m.body.slice(0, 300) } };
            return x;
          }),
        );
      }),
      bus.on('message:deleted', ({ chatId: cid, id }: { chatId: number; id: number }) => {
        if (cid !== chatId) return;
        setMessages((prev) => prev.filter((x) => x.id !== id).map((x) => (x.replyTo?.id === id ? { ...x, replyTo: null } : x)));
      }),
      bus.on('chat:members', ({ chatId: cid }: { chatId: number }) => cid === chatId && void loadDetails()),
      bus.on('chat:removed', ({ chatId: cid, reason }: { chatId: number; reason: string }) => {
        if (cid !== chatId) return;
        const text =
          reason === 'deleted' ? 'This room was deleted' : reason === 'banned' ? 'You were removed from this room' : 'You left the room';
        useStore.getState().showToast(text);
        navigate('/', { replace: true });
      }),
      bus.on('resync', () => {
        void loadDetails();
        if (atBottom.current) void loadLatest();
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [chatId, me.id, loadDetails, loadLatest, markRead, navigate]);

  // DM read-only state follows friendship changes.
  const chatSummary = useStore((s) => s.chats.find((c) => c.id === chatId));
  useEffect(() => {
    if (details && chatSummary && chatSummary.readOnly !== details.readOnly) void loadDetails();
  }, [chatSummary?.readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && useStore.getState().activeChatId === chatId) {
        markRead(messages.at(-1)?.id);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [chatId, messages, markRead]);

  // ---- scrolling ----------------------------------------------------------------------------
  useLayoutEffect(() => {
    const el = listRef.current;
    const mode = scrollMode.current;
    if (!el || !mode) return;
    if (mode === 'bottom') el.scrollTop = el.scrollHeight;
    else el.scrollTop = mode.prevTop + (el.scrollHeight - mode.prevHeight);
    scrollMode.current = null;
  }, [messages]);

  // A short first page may not fill the viewport; keep loading until it scrolls.
  useEffect(() => {
    const el = listRef.current;
    if (el && hasMore && !loadingOlder && el.scrollHeight <= el.clientHeight) void loadOlder();
  }, [messages, hasMore, loadingOlder, loadOlder]);

  const onScroll = () => {
    const el = listRef.current!;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    if (atBottom.current) setShowJump(false);
    if (el.scrollTop < 300) void loadOlder();
  };

  const onMediaLoad = () => {
    if (atBottom.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  };

  const jumpToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setShowJump(false);
  };

  const scrollToMessage = (id: number) => {
    const node = document.getElementById(`msg-${id}`);
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      node.classList.add('flash');
      window.setTimeout(() => node.classList.remove('flash'), 1500);
    } else useStore.getState().showToast('That message is further back in history');
  };

  // ---- actions ------------------------------------------------------------------------------
  const deleteMessage = async (m: Message) => {
    const ok = await useStore.getState().confirm({
      title: 'Delete message',
      message: 'Delete this message permanently? Its attachments are deleted too.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/messages/${m.id}`);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    }
  };

  if (!Number.isSafeInteger(chatId)) return null;
  const isAdmin = details?.myRole === 'owner' || details?.myRole === 'admin';

  return (
    <>
      <main className="main chat">
        <div className="chat-header">
          {details ? (
            <>
              <h2>{details.kind === 'room' ? `# ${details.name}` : `@ ${details.name}`}</h2>
              {details.description && <p className="chat-desc">{details.description}</p>}
            </>
          ) : (
            <h2>…</h2>
          )}
        </div>
        <div className="messages" ref={listRef} onScroll={onScroll}>
          {hasMore ? (
            <div className="history-marker">{loadingOlder ? 'Loading older messages…' : ' '}</div>
          ) : (
            messages.length > 0 && <div className="history-marker">— beginning of history —</div>
          )}
          {error && <div className="error">{error}</div>}
          {details && messages.length === 0 && !error && <div className="empty">No messages yet. Say hello!</div>}
          {messages.map((m, i) => (
            <MessageItem
              key={m.id}
              message={m}
              prev={messages[i - 1]}
              mine={m.author?.id === me.id}
              canModerate={details?.kind === 'room' && isAdmin}
              canWrite={!details?.readOnly}
              onReply={() => {
                setEditing(null);
                setReplyTo(m);
              }}
              onEdit={() => {
                setReplyTo(null);
                setEditing(m);
              }}
              onDelete={() => deleteMessage(m)}
              onJump={scrollToMessage}
              onMediaLoad={onMediaLoad}
            />
          ))}
        </div>
        {showJump && (
          <button className="jump-btn" onClick={jumpToBottom}>
            New messages ↓
          </button>
        )}
        {details && (
          <Composer
            key={chatId}
            chatId={chatId}
            readOnly={details.readOnly}
            replyTo={replyTo}
            editing={editing}
            onCancelReply={() => setReplyTo(null)}
            onCancelEdit={() => setEditing(null)}
            onSent={() => {
              setReplyTo(null);
              setEditing(null);
            }}
          />
        )}
      </main>
      {details && <ChatSidePanel details={details} onChanged={loadDetails} />}
    </>
  );
}
