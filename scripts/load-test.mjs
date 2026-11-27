// Load / latency check against a running server.
//
//   cd scripts && npm install && node load-test.mjs [baseUrl] [users]
//
// Registers N users, puts them all in one room, connects one socket per user, then measures:
//   - message delivery latency to every member (requirement: < 3 s)
//   - presence propagation latency (requirement: < 2 s)
//   - AFK detection: an idle tab turns "afk" after 60 s, an active second tab keeps the user online
import { io } from 'socket.io-client';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const USERS = Number(process.argv[3] ?? 300);
const SKIP_AFK = process.env.SKIP_AFK === '1';
const tag = Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(cookie, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null), setCookie: res.headers.get('set-cookie') };
}

async function register(i) {
  const r = await call('', 'POST', '/api/auth/register', {
    email: `load${tag}${i}@x.io`,
    username: `load${tag}_${i}`,
    password: 'secret12',
  });
  if (r.status !== 201) throw new Error(`register failed: ${JSON.stringify(r.json)}`);
  return { id: r.json.user.id, cookie: r.setCookie.split(';')[0] };
}

const pct = (arr, p) => arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))];

console.log(`Registering ${USERS} users…`);
const users = [];
for (let i = 0; i < USERS; i += 20) {
  users.push(...(await Promise.all(Array.from({ length: Math.min(20, USERS - i) }, (_, k) => register(i + k)))));
}
const owner = users[0];
const room = await call(owner.cookie, 'POST', '/api/rooms', { name: `load-${tag}`, visibility: 'public' });
const roomId = room.json.id;
for (let i = 1; i < users.length; i += 25) {
  await Promise.all(users.slice(i, i + 25).map((u) => call(u.cookie, 'POST', `/api/rooms/${roomId}/join`)));
}

console.log('Connecting sockets…');
const sockets = await Promise.all(
  users.map(
    (u) =>
      new Promise((resolve, reject) => {
        const s = io(BASE, { extraHeaders: { cookie: u.cookie }, auth: { active: true }, transports: ['websocket'] });
        s.once('ready', () => resolve(s));
        s.once('connect_error', reject);
      }),
  ),
);

// ---- message delivery latency ----
const ROUNDS = 20;
const latencies = [];
let received = 0;
const sentAt = new Map();
sockets.forEach((s) =>
  s.on('message:new', (m) => {
    const t = sentAt.get(m.body);
    if (t !== undefined) {
      latencies.push(Date.now() - t);
      received++;
    }
  }),
);
for (let i = 0; i < ROUNDS; i++) {
  const sender = users[1 + Math.floor(Math.random() * (users.length - 1))];
  const body = `load message ${i}`;
  sentAt.set(body, Date.now());
  await call(sender.cookie, 'POST', `/api/chats/${roomId}/messages`, { body });
  await sleep(100);
}
await sleep(3000);
const expected = ROUNDS * users.length;
console.log(
  `Message delivery: ${received}/${expected} deliveries, p50 ${pct(latencies, 50)} ms, p95 ${pct(latencies, 95)} ms, max ${Math.max(...latencies)} ms`,
);

// ---- presence latency ----
const watcher = sockets[0];
const target = users[users.length - 1];
const presenceSeen = new Promise((resolve) => {
  const t0 = Date.now();
  watcher.on('presence', (p) => p.userId === target.id && p.status === 'offline' && resolve(Date.now() - t0));
});
sockets[sockets.length - 1].disconnect();
console.log(`Presence propagation (disconnect -> offline seen by others): ${await presenceSeen} ms`);

let ok = received === expected && pct(latencies, 95) < 3000;

// ---- AFK across tabs ----
if (!SKIP_AFK) {
  console.log('Checking AFK rules (takes ~95 s)…');
  const u = users[1];
  const states = [];
  watcher.on('presence', (p) => p.userId === u.id && states.push(p.status));
  // users[1] already has one socket (tab A, active at connect). Open tab B and keep it active for 30 s.
  const tabB = io(BASE, { extraHeaders: { cookie: u.cookie }, auth: { active: true }, transports: ['websocket'] });
  const keepAlive = setInterval(() => tabB.emit('activity'), 10_000);
  await sleep(30_000);
  clearInterval(keepAlive);
  const afterBusy = states.slice();
  await sleep(62_000); // every tab has now been idle for more than 60 s
  console.log(`  states while tab B active: [${afterBusy}] (expected none); after all tabs idle > 60 s (expected afk): [${states}]`);
  const afkOk = afterBusy.length === 0 && states.at(-1) === 'afk';
  sockets[1].emit('activity');
  await sleep(500);
  console.log(`  activity in one tab -> ${states.at(-1)}`);
  ok = ok && afkOk && states.at(-1) === 'online';
  tabB.disconnect();
}

sockets.forEach((s) => s.disconnect());
console.log(ok ? 'LOAD TEST PASSED' : 'LOAD TEST FAILED');
process.exit(ok ? 0 : 1);
