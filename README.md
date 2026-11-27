# Classic Chat

A classic web chat: registration and sign-in, public and private rooms with owners/admins/bans,
friends and one-to-one messages, file and image sharing, unread indicators, and online / AFK /
offline presence that works across several tabs. Users can also connect with any Jabber (XMPP)
client, and two servers federate so their users can befriend and message each other.

Built for the *Online Chat Server* requirements, including the advanced Jabber part (section 6).

## Run it

```bash
docker compose up
```

This starts two federated chat servers:

| | Web | Jabber (XMPP) |
|---|---|---|
| Server A | http://localhost:8080 | domain `chat-a.local`, `localhost:5222` |
| Server B | http://localhost:8081 | domain `chat-b.local`, `localhost:5223` |
| Mailpit (password-reset emails of both) | http://localhost:8025 | |

Server A is the main chat; B exists to demonstrate federation. The first account registered on a
server is its administrator and sees the **Admin** menu (more via `ADMIN_USERNAMES`).

The first build takes a minute or two. Data lives in the `pgdata`, `uploads` and `uploads-b`
volumes; `docker compose down -v` wipes it. Ports can be changed with `APP_PORT`, `APP_B_PORT`,
`XMPP_PORT`, `XMPP_B_PORT` and `MAIL_UI_PORT`; set `PUBLIC_URL` / `PUBLIC_URL_B` when served from
another address (used in reset links).

## Stack

| Part | Tech |
|---|---|
| Server | Node.js 22, TypeScript, Express 5, Socket.IO, PostgreSQL (`pg`), bcrypt, multer; XMPP parsing with `@xmpp/xml` (xmpp.js) |
| Client | React 19, TypeScript, Vite, React Router, Zustand, socket.io-client |
| Runtime | Per server one `app` container (API + WebSocket + XMPP + built SPA); shared `postgres:16` (a database per server); Mailpit |
| Tests | `@xmpp/client` (xmpp.js) as the Jabber client, socket.io-client, Playwright |

```
server/src
  index.ts        HTTP app, static SPA, error handling
  realtime.ts     Socket.IO: auth from the session cookie, presence, broadcast helpers
  auth.ts         password hashing, DB-backed sessions, cookie handling
  access.ts       membership / role / friendship / ban checks
  messages.ts     message DTOs and history paging
  schema.ts       SQL schema (applied at start-up, idempotent)
  social.ts       friend requests, friendships, bans (shared by the web API and XMPP)
  dm.ts           personal dialogs and message publishing (shared by the web API and XMPP)
  users.ts        JIDs, local users and mirror accounts of remote users
  hooks.ts        in-process events that the XMPP front-end follows
  routes/         auth + sessions + account, friends + bans + dialogs, rooms, chats + messages + files, admin
  xmpp/
    stream.ts     XML stream over TCP/TLS: parser, STARTTLS, size limits
    c2s.ts        Jabber clients: STARTTLS, SASL PLAIN, resource binding
    core.ts       roster = friends, presence, messages = personal dialogs, inbound federation
    s2s.ts        federation: server dialback, outgoing and incoming links, routing
    stats.ts      counters for the admin dashboards
client/src
  socket.ts       connection, activity tracking, event fan-out
  store.ts        global state (me, chats, presence, friends, invitations)
  components/     layout, sidebar, chat view, composer, members panel, manage-room dialog
  pages/          auth pages, public/private rooms, contacts, sessions, profile, admin dashboards
scripts/
  api-smoke.mjs             REST smoke test (~60 checks)
  load-test.mjs             300-user delivery/presence latency + AFK rules
  xmpp-smoke.mjs            Jabber clients and federation end to end (~23 checks)
  xmpp-federation-load.mjs  N Jabber clients per server messaging across the federation
  dev-federation.sh         runs servers A and B locally without Docker
```

## How the requirements are met

**Accounts.** Self-registration with unique email and username (case-insensitive); usernames are
immutable. Passwords are bcrypt-hashed. Password change, and password reset by an emailed one-hour,
single-use link (delivered to Mailpit in compose; logged to the console when no SMTP is configured).
A reset signs the user out everywhere. *Delete account* (password-confirmed) deletes the rooms the
user owns with all their messages and files, and removes their other memberships. Their messages
in other rooms stay and show as from "Deleted user"; their personal dialogs stay read-only for the
other side.

**Sessions.** Each sign-in creates a DB session (random token in an `HttpOnly` cookie, only its
SHA-256 stored) with browser and IP. Sessions slide for 30 days, so login survives closing the
browser ("Keep me signed in" unchecked uses a browser-session cookie instead). *Sign out* ends only
the current browser's session. The **Sessions** page lists all sessions and logs out any of them;
the affected tabs are disconnected immediately.

**Presence.** Every tab is a socket. The client reports activity (mouse, keyboard, wheel, touch,
focus) with a leading + trailing 10 s throttle. The server marks the user *online* if any tab was
active within the last 60 s, *AFK* if tabs are open but all idle for more than 60 s, *offline* when
no tab is connected. Changes are broadcast at once (measured < 10 ms).

**Contacts.** Friend requests by username or from a room's member list, with optional text;
the recipient confirms. Users can remove friends and ban users. A ban ends the friendship, cancels
requests, blocks contact, and freezes the personal dialog (history visible, read-only). Personal
messages are allowed only between friends where neither side has banned the other.

**Rooms.** Unique names, description, public/private, owner, admins, members, ban list. Public rooms
are listed in a searchable catalog with member counts and can be joined freely unless banned;
private rooms only by invitation (any member can invite). The owner cannot leave, only delete the
room, which deletes its messages and files. Admins delete messages, remove/ban members, see who
banned whom, unban, and remove other admins' rights; the owner keeps admin rights and can do
everything. Removing a member is a ban. Losing access to a room immediately removes access to its
messages and files (downloads check current membership on every request); the files stay on disk
until the room is deleted.

**Messages.** Plain or multiline UTF-8 text up to 3 KB, emoji (picker + any Unicode), replies shown
as a quote that jumps to the original, editing with a grey *(edited)* marker, deletion by the author
or (in rooms) by admins. Personal dialogs are the same chat model with two fixed members and no
admins. Messages are stored in PostgreSQL. History loads in pages of 50 with infinite scroll upwards,
keeping the reading position. Messages to offline users are simply there next time.

**Attachments.** Upload button, paste (screenshots) or drag-and-drop; up to 10 files per message,
each with an optional comment; original file names kept. Files ≤ 20 MB, images ≤ 3 MB, stored on the
local file system (`/data/uploads` volume). Raster images render inline; everything else, including
SVG and HTML, is always served as a download with `nosniff`, so uploads can't run scripts in the app.

**Notifications.** Unread counters per room and per contact (and on collapsed sidebar sections),
cleared when the chat is opened; badges for pending invitations and friend requests in the top menu.

**UI.** Top menu, centre message area, composer at the bottom, rooms and contacts sidebar
(collapsible, accordion sections that compact when you enter a room), members with presence on the
right. Autoscroll only when you are already at the bottom; otherwise a *New messages ↓* button.
Admin actions run in a *Manage room* dialog with Members / Admins / Banned users / Invitations /
Settings tabs and confirmation dialogs.

## Jabber (XMPP) and federation

The chat server is also an XMPP server, built into the same process, so Jabber clients and the
web UI share the same accounts, friends, presence and personal chats.

**Connecting a Jabber client** (Gajim, Psi, Pidgin, Conversations…): the account is
`username@chat-a.local` with the chat password. `chat-a.local` is not a real DNS name, so set the
server/host to `localhost` and the port to `5222` in the account's connection settings (`5223` for
server B). STARTTLS is required; the server generates a self-signed certificate at start (set
`XMPP_TLS_CERT` / `XMPP_TLS_KEY` for a real one), so the client asks you to trust it once.

**Supported** (the support level chosen for this project):

| Chat feature | In XMPP |
|---|---|
| Sign-in | SASL PLAIN over STARTTLS with the chat username and password |
| Friends | The roster. Adding a contact (presence *subscribe*) sends a friend request, accepting (*subscribed*) confirms it, removing the contact or *unsubscribe* ends the friendship. Changes made on the web are pushed to the client's roster. |
| Presence | Client *available* = online, *away* / *xa* = AFK, disconnected = offline, combined with web tabs (online if any tab or client is active). Friends' presence is sent to the client. |
| Personal messages | A `<message type="chat">` to a friend is stored in the personal dialog (same 3 KB, friends-only and ban rules) and shows up in the web UI; web messages are delivered to the friend's Jabber clients. Messages that arrived while offline are delivered at the next login with their original time (XEP-0203). Replies and attachments are shown as text. Typing notifications and receipts pass through. |
| Other | Service discovery, ping (XEP-0199), software version, a minimal vCard |
| Not supported | Group chat (rooms are web-only; MUC is not implemented), message archive (MAM), carbons, editing or deleting over XMPP, in-band registration, SCRAM |

**Federation.** Servers exchange stanzas over XMPP server-to-server connections (port 5269),
authenticated with Server Dialback (XEP-0220, keys per XEP-0185): the receiving server verifies
every sender with the sender's own server; forged keys and stanzas without dialback are rejected.
A user of server A adds `carol@chat-b.local` as a friend (in the web UI by typing the full address,
or from a Jabber client); server B shows carol a friend request from `alice@chat-a.local`. Once it
is accepted they see each other's presence and can message from either the web UI or a Jabber
client; each server stores the conversation in its own database. Remote users are "mirror"
accounts (`users.remote_jid`) that cannot sign in or join rooms. Bans and unfriending apply on both
servers. A conversation keeps its order across servers. Peers are found through `XMPP_PEERS`
(static routes, used in compose), the DNS SRV record `_xmpp-server._tcp`, or the domain itself on
port 5269. Federation links are plain TCP, meant for a trusted network.

**Admin dashboards** (Admin menu; server administrators only; refreshed every 2 s):
- *Connections*: connected Jabber clients (JID, IP, TLS, presence, duration, stanzas, bytes), web
  tabs, federated server links (direction, address, state, traffic, queued stanzas, last error).
- *Federation traffic*: federated messages sent/received per minute over the last 30 minutes (with
  a table view), and per remote server: messages, presence, friend requests, IQ, bytes, dialback
  results and errors.

## Measured

On the compose stack (`node scripts/load-test.mjs http://localhost:8080 300`):

| Check | Requirement | Result |
|---|---|---|
| 300 connected users in one room, 20 messages → 6,000 deliveries | < 3 s | p95 17 ms, max 19 ms |
| Presence change seen by others | < 2 s | ~5 ms |
| Idle tab → AFK; active second tab keeps user online | > 1 min idle | passes |
| Room with 20,000 messages | usable | opens in ~180 ms; each older page < 50 ms |

Federation load test (`node scripts/xmpp-federation-load.mjs 60 10`): 60 Jabber clients on server A
and 60 on server B, paired as cross-server friends; every client sends 10 messages to its partner as
fast as it can (A → B, then B → A):

| Check | Result |
|---|---|
| Delivered A → B / B → A | 600/600 and 600/600, every conversation in order |
| Latency from the sender's client to the recipient's client (through both servers and both databases) | p95 1.4 s A → B, 1.2 s B → A |
| Throughput (bursts of ~2,000 msg/s offered) | ~360–420 msg/s; the latency above is queueing during the burst |
| Messages stored on both servers | yes (checked per dialog) |

## Tests

```bash
node scripts/api-smoke.mjs http://localhost:8080
```

```bash
cd scripts && npm install && node load-test.mjs http://localhost:8080 300
```

The XMPP tests use real Jabber client connections; `NODE_TLS_REJECT_UNAUTHORIZED=0` lets them accept
the self-signed certificates:

```bash
cd scripts && NODE_TLS_REJECT_UNAUTHORIZED=0 node xmpp-smoke.mjs
```

```bash
cd scripts && NODE_TLS_REJECT_UNAUTHORIZED=0 node xmpp-federation-load.mjs 60 10
```

## Development without Docker

Needs Node.js 22 and a PostgreSQL database (`DATABASE_URL`, default
`postgres://chat:chat@localhost:5432/chat`).

```bash
cd server && npm install && npm run dev
```

```bash
cd client && npm install && npm run dev
```

The Vite dev server (http://localhost:5173) proxies `/api` and `/socket.io` to the API on :8080.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://chat:chat@localhost:5432/chat` | PostgreSQL connection |
| `PORT` | `8080` | HTTP port |
| `UPLOAD_DIR` | `data/uploads` | Where files are stored |
| `PUBLIC_URL` | `http://localhost:8080` | Base URL used in password-reset links |
| `SMTP_URL` | *(empty: emails are logged)* | e.g. `smtp://mail:1025` |
| `COOKIE_SECURE` | `false` | Set `true` behind HTTPS |
| `ADMIN_USERNAMES` | *(empty)* | Comma-separated usernames that administer the server (the first registered user always does) |
| `XMPP_ENABLED` | `true` | Run the XMPP server |
| `XMPP_DOMAIN` | `localhost` | This server's XMPP domain (users are `username@domain`) |
| `XMPP_C2S_PORT` / `XMPP_S2S_PORT` | `5222` / `5269` | Jabber client / federation ports |
| `XMPP_TLS` | `required` | STARTTLS for clients: `required`, `optional` or `off` |
| `XMPP_TLS_CERT` / `XMPP_TLS_KEY` | *(self-signed)* | PEM files for the client TLS certificate |
| `XMPP_FEDERATION` | `true` | Accept and open server-to-server connections |
| `XMPP_PEERS` | *(empty)* | Static federation routes, `domain=host:port,…` |
| `XMPP_DEBUG` | `false` | Log raw federation traffic |

`scripts/dev-federation.sh` starts servers A and B locally (databases `chat` and `chat_b`; a missing
database is created at start-up).

## Assumptions

- The requirements text puts rooms and contacts on the right, the wireframe draws them as the left
  column with members on the right. The layout follows the wireframe.
- Admins can make members admins; only the owner can ban another admin, change room settings or
  delete the room.
- Deleting a message also deletes its attachments.
- Email verification is not required (per spec); usernames: 3–32 letters, digits, `_ . -`.
- XMPP covers one-to-one chat, contacts and presence; rooms stay web-only (see the table above).
- Federation is between servers like this one (dialback over plain TCP). Federating with other XMPP
  server software would need TLS on server-to-server links, which is not implemented.
