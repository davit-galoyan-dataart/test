# Classic Chat

A classic web chat: registration and sign-in, public and private rooms with owners/admins/bans,
friends and one-to-one messages, file and image sharing, unread indicators, and online / AFK /
offline presence that works across several tabs.

Built for the *Online Chat Server* requirements (stages 1–3; the optional Jabber/XMPP part is not
implemented).

## Run it

```bash
docker compose up
```

| What | URL |
|---|---|
| Chat | http://localhost:8080 |
| Mailpit (catches password-reset emails) | http://localhost:8025 |

The first build takes a minute or two. Data lives in the `pgdata` and `uploads` volumes;
`docker compose down -v` wipes it. Ports can be changed with `APP_PORT` and `MAIL_UI_PORT`; set
`PUBLIC_URL` when the app is served from another address (it is used in reset links).

## Stack

| Part | Tech |
|---|---|
| Server | Node.js 22, TypeScript, Express 5, Socket.IO, PostgreSQL (`pg`), bcrypt, multer |
| Client | React 19, TypeScript, Vite, React Router, Zustand, socket.io-client |
| Runtime | One `app` container (API + WebSocket + built SPA), `postgres:16`, Mailpit |

```
server/src
  index.ts        HTTP app, static SPA, error handling
  realtime.ts     Socket.IO: auth from the session cookie, presence, broadcast helpers
  auth.ts         password hashing, DB-backed sessions, cookie handling
  access.ts       membership / role / friendship / ban checks
  messages.ts     message DTOs and history paging
  schema.ts       SQL schema (applied at start-up, idempotent)
  routes/         auth + sessions + account, friends + bans + dialogs, rooms, chats + messages + files
client/src
  socket.ts       connection, activity tracking, event fan-out
  store.ts        global state (me, chats, presence, friends, invitations)
  components/     layout, sidebar, chat view, composer, members panel, manage-room dialog
  pages/          auth pages, public/private rooms, contacts, sessions, profile
scripts/
  api-smoke.mjs   REST smoke test (~60 checks)
  load-test.mjs   300-user delivery/presence latency + AFK rules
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

## Measured

On the compose stack (`node scripts/load-test.mjs http://localhost:8080 300`):

| Check | Requirement | Result |
|---|---|---|
| 300 connected users in one room, 20 messages → 6,000 deliveries | < 3 s | p95 17 ms, max 19 ms |
| Presence change seen by others | < 2 s | ~5 ms |
| Idle tab → AFK; active second tab keeps user online | > 1 min idle | passes |
| Room with 20,000 messages | usable | opens in ~180 ms; each older page < 50 ms |

## Tests

```bash
node scripts/api-smoke.mjs http://localhost:8080
```

```bash
cd scripts && npm install && node load-test.mjs http://localhost:8080 300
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

## Assumptions

- The requirements text puts rooms and contacts on the right, the wireframe draws them as the left
  column with members on the right. The layout follows the wireframe.
- Admins can make members admins; only the owner can ban another admin, change room settings or
  delete the room.
- Deleting a message also deletes its attachments.
- Email verification is not required (per spec); usernames: 3–32 letters, digits, `_ . -`.
- Not implemented: Jabber/XMPP support and federation (section 6, optional).
