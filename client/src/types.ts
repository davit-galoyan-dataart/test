export type Status = 'online' | 'afk' | 'offline';
export type Role = 'owner' | 'admin' | 'member';

export interface User {
  id: number;
  username: string;
  email: string;
  isAdmin?: boolean;
}

export interface ChatSummary {
  id: number;
  kind: 'room' | 'dm';
  name: string;
  description: string;
  visibility: 'public' | 'private' | null;
  role: Role;
  unread: number;
  lastMessageId: number | null;
  peer: { id: number; username: string } | null;
  readOnly: boolean;
}

export interface Member {
  id: number;
  username: string;
  role: Role;
  status: Status;
}

export interface ChatDetails {
  id: number;
  kind: 'room' | 'dm';
  name: string;
  description: string;
  visibility: 'public' | 'private' | null;
  owner: { id: number; username: string } | null;
  myRole: Role;
  peer: Member | null;
  readOnly: boolean;
  members: Member[];
}

export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  comment: string;
}

export interface Message {
  id: number;
  chatId: number;
  author: { id: number; username: string } | null;
  body: string;
  replyTo: { id: number; authorName: string | null; body: string; hasAttachments: boolean } | null;
  createdAt: string;
  editedAt: string | null;
  attachments: Attachment[];
}

export interface PersonRef {
  id: number;
  username: string;
  /** A user of another (federated) server; username is their full address. */
  remote?: boolean;
  message?: string;
  created_at?: string;
}

export interface FriendsData {
  friends: PersonRef[];
  incoming: PersonRef[];
  outgoing: PersonRef[];
  banned: PersonRef[];
}

export interface Invitation {
  room_id: number;
  name: string;
  description: string;
  visibility: string;
  invited_by: string | null;
  created_at: string;
}

export interface PublicRoom {
  id: number;
  name: string;
  description: string;
  memberCount: number;
  isMember: boolean;
  isBanned: boolean;
}

export interface SessionInfo {
  id: string;
  userAgent: string;
  ip: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface RoomBan {
  id: number;
  username: string;
  banned_by: string | null;
  created_at: string;
}
