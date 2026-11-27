import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorText } from '../api';
import { useStore } from '../store';
import type { ChatSummary } from '../types';
import { CreateRoomModal } from './CreateRoomModal';
import { Badge, StatusDot, usePresence } from './ui';

type Section = 'public' | 'private' | 'contacts';

function AccordionSection({
  title,
  open,
  onToggle,
  unread,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  unread: number;
  children: ReactNode;
}) {
  return (
    <section className={`acc-section ${open ? 'open' : ''}`}>
      <button className="acc-header" onClick={onToggle} aria-expanded={open}>
        <span className="acc-caret">{open ? '▾' : '▸'}</span>
        {title}
        {!open && <Badge count={unread} />}
      </button>
      {open && <div className="acc-body">{children}</div>}
    </section>
  );
}

function RoomItem({ chat, active }: { chat: ChatSummary; active: boolean }) {
  const navigate = useNavigate();
  return (
    <button className={`side-item ${active ? 'active' : ''}`} onClick={() => navigate(`/chat/${chat.id}`)}>
      <span className="side-name"># {chat.name}</span>
      <Badge count={chat.unread} />
    </button>
  );
}

function ContactItem({
  userId,
  username,
  chat,
  active,
  muted,
}: {
  userId: number;
  username: string;
  chat?: ChatSummary;
  active: boolean;
  muted?: boolean;
}) {
  const navigate = useNavigate();
  const status = usePresence(userId);
  const open = async () => {
    try {
      const chatId = chat?.id ?? (await api.post<{ chatId: number }>(`/dialogs/${userId}`)).chatId;
      navigate(`/chat/${chatId}`);
    } catch (e) {
      useStore.getState().showToast(errorText(e));
    }
  };
  return (
    <button className={`side-item ${active ? 'active' : ''} ${muted ? 'muted' : ''}`} onClick={open}>
      <StatusDot status={status} />
      <span className="side-name">{username}</span>
      {muted && <span className="tag">read-only</span>}
      <Badge count={chat?.unread ?? 0} />
    </button>
  );
}

export function Sidebar({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const chats = useStore((s) => s.chats);
  const friends = useStore((s) => s.friends.friends);
  const activeChatId = useStore((s) => s.activeChatId);
  const [search, setSearch] = useState('');
  const [section, setSection] = useState<Section | null>('public');
  const [creating, setCreating] = useState(false);

  const term = search.trim().toLowerCase();
  const match = (name: string) => !term || name.toLowerCase().includes(term);
  const rooms = chats.filter((c) => c.kind === 'room');
  const publicRooms = rooms.filter((c) => c.visibility === 'public' && match(c.name));
  const privateRooms = rooms.filter((c) => c.visibility === 'private' && match(c.name));
  const dmByPeer = new Map(chats.filter((c) => c.kind === 'dm' && c.peer).map((c) => [c.peer!.id, c]));
  const friendIds = new Set(friends.map((f) => f.id));
  const contacts = friends.filter((f) => match(f.username));
  // Dialogs that remain after a friendship ended or a ban: history stays visible, read-only.
  const pastDialogs = chats.filter((c) => c.kind === 'dm' && (!c.peer || !friendIds.has(c.peer.id)) && match(c.name));

  // Accordion: entering a chat expands its section and compacts the others.
  const active = chats.find((c) => c.id === activeChatId);
  useEffect(() => {
    if (!active) return;
    setSection(active.kind === 'dm' ? 'contacts' : active.visibility === 'private' ? 'private' : 'public');
  }, [active?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const sum = (list: ChatSummary[]) => list.reduce((n, c) => n + c.unread, 0);
  const toggle = (s: Section) => setSection(section === s ? null : s);
  const searching = term.length > 0;

  if (!open) {
    return (
      <aside className="sidebar collapsed">
        <button className="icon-btn" onClick={onToggle} title="Show rooms and contacts">
          »
        </button>
        <Badge count={sum(chats)} />
      </aside>
    );
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <input className="search" placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="icon-btn" onClick={onToggle} title="Hide sidebar">
          «
        </button>
      </div>
      <div className="sidebar-scroll">
        <div className="side-heading">Rooms</div>
        <AccordionSection
          title="Public Rooms"
          open={searching || section === 'public'}
          onToggle={() => toggle('public')}
          unread={sum(publicRooms)}
        >
          {publicRooms.length === 0 && <div className="side-empty">No public rooms joined</div>}
          {publicRooms.map((c) => (
            <RoomItem key={c.id} chat={c} active={c.id === activeChatId} />
          ))}
        </AccordionSection>
        <AccordionSection
          title="Private Rooms"
          open={searching || section === 'private'}
          onToggle={() => toggle('private')}
          unread={sum(privateRooms)}
        >
          {privateRooms.length === 0 && <div className="side-empty">No private rooms</div>}
          {privateRooms.map((c) => (
            <RoomItem key={c.id} chat={c} active={c.id === activeChatId} />
          ))}
        </AccordionSection>
        <div className="side-heading">Contacts</div>
        <AccordionSection
          title="Friends"
          open={searching || section === 'contacts'}
          onToggle={() => toggle('contacts')}
          unread={contacts.reduce((n, f) => n + (dmByPeer.get(f.id)?.unread ?? 0), 0) + sum(pastDialogs)}
        >
          {contacts.length === 0 && pastDialogs.length === 0 && <div className="side-empty">No contacts yet</div>}
          {contacts.map((f) => {
            const chat = dmByPeer.get(f.id);
            return (
              <ContactItem
                key={f.id}
                userId={f.id}
                username={f.username}
                chat={chat}
                active={!!chat && chat.id === activeChatId}
              />
            );
          })}
          {pastDialogs.map((c) => (
            <ContactItem
              key={`dm-${c.id}`}
              userId={c.peer?.id ?? 0}
              username={c.name}
              chat={c}
              active={c.id === activeChatId}
              muted
            />
          ))}
        </AccordionSection>
      </div>
      <div className="sidebar-bottom">
        <button className="btn block" onClick={() => setCreating(true)}>
          + Create room
        </button>
      </div>
      {creating && <CreateRoomModal onClose={() => setCreating(false)} />}
    </aside>
  );
}
