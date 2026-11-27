import { EventEmitter } from 'node:events';
import type { MessageDto } from './messages.js';
import type { PresenceStatus } from './realtime.js';

export type SubscriptionType = 'subscribe' | 'subscribed' | 'unsubscribe' | 'unsubscribed';

export interface DmEvent {
  chatId: number;
  authorId: number;
  peerId: number;
  message: MessageDto;
  /** XMPP connection the message came from (so it is not echoed back), if any. */
  originConn?: string;
}

/**
 * In-process events that let protocol front-ends (the XMPP server) follow what happens in the chat
 * core without the core depending on them.
 */
interface HookEvents {
  presence: [userId: number, status: PresenceStatus];
  dm: [event: DmEvent];
  /** A user-to-user relation changed: `fromId` sent `type` to `toId` (XMPP subscription semantics). */
  subscription: [event: { type: SubscriptionType; fromId: number; toId: number; message?: string }];
  /** Friend lists of these users changed. */
  friends: [userIds: number[]];
}

class Hooks extends EventEmitter<HookEvents> {}

export const hooks = new Hooks();
hooks.setMaxListeners(50);
