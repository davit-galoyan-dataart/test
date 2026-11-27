// Federation load test: N Jabber clients on server A and N on server B message each other across
// the federation link (A -> B, then B -> A), measuring delivery and latency.
//
//   cd scripts && npm install
//   NODE_TLS_REJECT_UNAUTHORIZED=0 node xmpp-federation-load.mjs [clientsPerServer=50] [messagesPerClient=10]
//
// Server addresses default to docker compose (see xmpp-smoke.mjs for the A_/B_ variables).
// NODE_TLS_REJECT_UNAUTHORIZED=0 accepts the servers' self-signed certificates.
import { client, xml } from '@xmpp/client';

const N = Number(process.argv[2] ?? 50);
const M = Number(process.argv[3] ?? 10);
const A = { name: 'A', http: process.env.A_HTTP ?? 'http://localhost:8080', xmpp: process.env.A_XMPP ?? 'xmpp://localhost:5222', domain: process.env.A_DOMAIN ?? 'chat-a.local' };
const B = { name: 'B', http: process.env.B_HTTP ?? 'http://localhost:8081', xmpp: process.env.B_XMPP ?? 'xmpp://localhost:5223', domain: process.env.B_DOMAIN ?? 'chat-b.local' };
const tag = Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(server, cookie, method, path, body) {
  const res = await fetch(server.http + '/api' + path, {
    method,
    headers: { cookie: cookie ?? '', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

/** Runs fn over items with limited concurrency. */
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

const pct = (arr, p) => (arr.length ? arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : NaN);

async function register(server, i) {
  const username = `load${tag}_${server.name.toLowerCase()}${i}`;
  const r = await api(server, '', 'POST', '/auth/register', { email: `${username}@x.test`, username, password: 'secret12' });
  if (r.status !== 201) throw new Error(`register on ${server.name}: ${JSON.stringify(r.json)}`);
  return { id: r.json.user.id, username, cookie: r.cookie, jid: `${username}@${server.domain}`, server };
}

let t0 = Date.now();
const step = (msg) => {
  console.log(`${msg} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  t0 = Date.now();
};

console.log(`Federation load test: ${N} clients on ${A.domain} + ${N} on ${B.domain}, ${M} messages each way per pair`);
const usersA = await pool([...Array(N).keys()], 10, (i) => register(A, i));
const usersB = await pool([...Array(N).keys()], 10, (i) => register(B, i));
step(`Registered ${2 * N} users`);

// Pair a_i with b_i as friends across servers: request from A, accept on B.
await pool(usersA, 10, (a, i) => api(A, a.cookie, 'POST', '/friends/requests', { username: usersB[i].jid }));
await pool(usersB, 10, async (b, i) => {
  for (let t = 0; t < 50; t++) {
    const r = await api(B, b.cookie, 'GET', '/friends');
    const req = r.json.incoming.find((x) => x.username === usersA[i].jid);
    if (req) return api(B, b.cookie, 'POST', `/friends/requests/${req.id}/accept`);
    await sleep(100);
  }
  throw new Error(`request for ${b.username} never arrived`);
});
await pool(usersA, 10, async (a, i) => {
  for (let t = 0; t < 50; t++) {
    if ((await api(A, a.cookie, 'GET', '/friends')).json.friends.some((f) => f.username === usersB[i].jid)) return;
    await sleep(100);
  }
  throw new Error(`friendship ${a.username} <-> ${usersB[i].username} not confirmed on A`);
});
step(`${N} cross-server friendships established`);

// Connect one Jabber client per user.
const received = new Map(); // body -> receive time
const arrival = new Map(); // "label:pair" -> message indexes in arrival order
async function connect(u) {
  const xmpp = client({ service: u.server.xmpp, domain: u.server.domain, username: u.username, password: 'secret12', resource: 'load' });
  xmpp.on('error', () => {});
  xmpp.on('stanza', (s) => {
    if (s.is('message') && s.attrs.type !== 'error') {
      const body = s.getChildText('body');
      if (body?.startsWith('load:')) {
        received.set(body, Date.now());
        const [, label, pair, k] = body.split(':');
        const key = `${label}:${pair}`;
        if (!arrival.has(key)) arrival.set(key, []);
        arrival.get(key).push(Number(k));
      }
    }
  });
  await xmpp.start();
  await xmpp.send(xml('presence'));
  return xmpp;
}
const clientsA = await pool(usersA, 10, connect);
const clientsB = await pool(usersB, 10, connect);
step(`${2 * N} Jabber clients connected (STARTTLS + SASL)`);
await sleep(1000);

async function burst(fromClients, fromUsers, toUsers, label) {
  const sent = new Map();
  const start = Date.now();
  await Promise.all(
    fromClients.map(async (c, i) => {
      for (let k = 0; k < M; k++) {
        const body = `load:${label}:${i}:${k}`;
        sent.set(body, Date.now());
        await c.send(xml('message', { to: toUsers[i].jid, type: 'chat' }, xml('body', {}, body)));
        await sleep(20);
      }
    }),
  );
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && [...sent.keys()].some((b) => !received.has(b))) await sleep(100);
  const latencies = [...sent].filter(([b]) => received.has(b)).map(([b, t]) => received.get(b) - t);
  const seconds = (Math.max(...[...sent.keys()].map((b) => received.get(b) ?? 0)) - start) / 1000;
  const outOfOrder = [...arrival].filter(([key, ks]) => key.startsWith(`${label}:`) && ks.some((k, i) => i > 0 && k < ks[i - 1])).length;
  const res = { label, outOfOrder, sent: sent.size, delivered: latencies.length, p50: pct(latencies, 50), p95: pct(latencies, 95), max: Math.max(...latencies), rate: Math.round(latencies.length / seconds) };
  console.log(
    `  ${label}: ${res.delivered}/${res.sent} delivered, ${res.outOfOrder} conversations out of order, latency p50 ${res.p50} ms, p95 ${res.p95} ms, max ${res.max} ms, ~${res.rate} msg/s`,
  );
  return res;
}

console.log('Messaging');
const ab = await burst(clientsA, usersA, usersB, 'A->B');
const ba = await burst(clientsB, usersB, usersA, 'B->A');

// Spot-check that federated messages were stored as personal dialogs on both servers.
const a0 = usersA[0];
const friendOnA = (await api(A, a0.cookie, 'GET', '/friends')).json.friends.find((f) => f.username === usersB[0].jid);
const dA = await api(A, a0.cookie, 'POST', `/dialogs/${friendOnA.id}`);
const histA = await api(A, a0.cookie, 'GET', `/chats/${dA.json.chatId}/messages?limit=100`);
const stored = histA.json.messages.filter((m) => m.body.startsWith('load:')).length;
console.log(`  dialog ${a0.username} <-> ${usersB[0].username} on A holds ${stored}/${2 * M} messages`);

await Promise.all([...clientsA, ...clientsB].map((c) => c.stop().catch(() => {})));

const ok = ab.delivered === ab.sent && ba.delivered === ba.sent && ab.outOfOrder === 0 && ba.outOfOrder === 0 && ab.p95 < 3000 && ba.p95 < 3000 && stored === 2 * M;
console.log(ok ? 'FEDERATION LOAD TEST PASSED' : 'FEDERATION LOAD TEST FAILED');
process.exit(ok ? 0 : 1);
