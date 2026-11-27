// End-to-end check of Jabber support and federation between two servers, using real XMPP clients.
//
//   cd scripts && npm install
//   NODE_TLS_REJECT_UNAUTHORIZED=0 node xmpp-smoke.mjs
//
// Defaults match docker compose (A: http://localhost:8080, xmpp localhost:5222 "chat-a.local";
// B: http://localhost:8081, xmpp localhost:5223 "chat-b.local"). Override with A_HTTP, A_XMPP,
// A_DOMAIN, B_HTTP, B_XMPP, B_DOMAIN. NODE_TLS_REJECT_UNAUTHORIZED=0 accepts the self-signed certificate.
import { client, xml } from '@xmpp/client';

const A = { http: process.env.A_HTTP ?? 'http://localhost:8080', xmpp: process.env.A_XMPP ?? 'xmpp://localhost:5222', domain: process.env.A_DOMAIN ?? 'chat-a.local' };
const B = { http: process.env.B_HTTP ?? 'http://localhost:8081', xmpp: process.env.B_XMPP ?? 'xmpp://localhost:5223', domain: process.env.B_DOMAIN ?? 'chat-b.local' };
const tag = Math.random().toString(36).slice(2, 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (name, ok, extra) => {
  console.log(ok ? '  ok  ' : '  FAIL', name, ok || extra === undefined ? '' : JSON.stringify(extra));
  if (!ok) failures++;
};

async function api(server, cookie, method, path, body) {
  const res = await fetch(server.http + '/api' + path, {
    method,
    headers: { cookie: cookie ?? '', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

async function register(server, name) {
  const r = await api(server, '', 'POST', '/auth/register', { email: `${name}@${tag}.test`, username: name, password: 'secret12' });
  if (r.status !== 201) throw new Error(`register ${name}: ${JSON.stringify(r.json)}`);
  return { ...r.json.user, cookie: r.cookie, server };
}

/** Connects a Jabber client and records what it receives. */
async function jabber(server, user, resource = 'smoke') {
  const xmpp = client({ service: server.xmpp, domain: server.domain, username: user.username, password: 'secret12', resource });
  const inbox = { messages: [], presence: [], pushes: [] };
  xmpp.on('stanza', (s) => {
    if (s.is('message') && s.getChildText('body')) inbox.messages.push({ from: s.attrs.from, body: s.getChildText('body'), delayed: !!s.getChild('delay', 'urn:xmpp:delay') });
    if (s.is('presence')) inbox.presence.push({ from: s.attrs.from, type: s.attrs.type ?? 'available', show: s.getChildText('show') });
    if (s.is('iq') && s.attrs.type === 'set' && s.getChild('query', 'jabber:iq:roster')) inbox.pushes.push(s.getChild('query').getChild('item').attrs);
  });
  xmpp.on('error', () => {});
  await xmpp.start();
  await xmpp.send(xml('presence'));
  return { xmpp, inbox };
}

async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  return null;
}

const alice = await register(A, `alice_${tag}`);
const bob = await register(A, `bob_${tag}`);
const carol = await register(B, `carol_${tag}`);
const aliceJid = `${alice.username}@${A.domain}`;
const bobJid = `${bob.username}@${A.domain}`;
const carolJid = `${carol.username}@${B.domain}`;

console.log('Local Jabber client');
await api(A, alice.cookie, 'POST', '/friends/requests', { username: bob.username });
await api(A, bob.cookie, 'POST', `/friends/requests/${alice.id}/accept`);
const aj = await jabber(A, alice);
check('client authenticates over STARTTLS + SASL PLAIN', aj.xmpp.status === 'online');
const roster = await aj.xmpp.iqCaller.request(xml('iq', { type: 'get' }, xml('query', { xmlns: 'jabber:iq:roster' })));
const items = roster.getChild('query').getChildren('item').map((i) => i.attrs);
check('roster lists friends', items.some((i) => i.jid === bobJid && i.subscription === 'both'), items);

const bad = client({ service: A.xmpp, domain: A.domain, username: alice.username, password: 'wrong' });
bad.on('error', () => {});
check('wrong password is rejected', await bad.start().then(() => false, () => true));

const dialog = await api(A, bob.cookie, 'POST', `/dialogs/${alice.id}`);
await api(A, bob.cookie, 'POST', `/chats/${dialog.json.chatId}/messages`, { body: 'hi from the web 👋' });
check('web message reaches Jabber client', !!(await waitFor(() => aj.inbox.messages.find((m) => m.body === 'hi from the web 👋' && m.from.startsWith(bobJid)))));

await aj.xmpp.send(xml('message', { to: bobJid, type: 'chat' }, xml('body', {}, 'hi from Jabber')));
const hist = await waitFor(async () => {
  const r = await api(A, bob.cookie, 'GET', `/chats/${dialog.json.chatId}/messages`);
  return r.json.messages.find((m) => m.body === 'hi from Jabber' && m.author.id === alice.id);
});
check('Jabber message is stored in the dialog and visible on the web', !!hist);

const bj = await jabber(A, bob, 'phone');
check('friend presence reaches Jabber client', !!(await waitFor(() => aj.inbox.presence.find((p) => p.from === bobJid && p.type === 'available'))));
await bj.xmpp.send(xml('presence', {}, xml('show', {}, 'away')));
await sleep(300);
const chats = await api(A, alice.cookie, 'GET', `/chats/${dialog.json.chatId}`);
check('Jabber "away" shows as AFK in the chat', chats.json.chat.members.find((m) => m.id === bob.id)?.status === 'afk', chats.json.chat.members);
await bj.xmpp.stop();
check('closing the last session -> offline for friends', !!(await waitFor(() => aj.inbox.presence.find((p) => p.from === bobJid && p.type === 'unavailable'))));
const aliceDialog = await api(A, alice.cookie, 'POST', `/dialogs/${bob.id}`);
await api(A, alice.cookie, 'POST', `/chats/${aliceDialog.json.chatId}/messages`, { body: 'sent while you were offline' });
const bj2 = await jabber(A, bob, 'laptop');
check('offline message delivered at next login, with its original time', !!(await waitFor(() => bj2.inbox.messages.find((m) => m.body === 'sent while you were offline' && m.delayed))));
await bj2.xmpp.stop();

const stranger = await register(A, `eve_${tag}`);
await aj.xmpp.send(xml('message', { to: `${stranger.username}@${A.domain}`, type: 'chat', id: 'x1' }, xml('body', {}, 'spam')));
const strangerDialogs = await api(A, stranger.cookie, 'GET', '/chats');
check('messages to non-friends are refused', strangerDialogs.json.chats.length === 0);

console.log('Federation A <-> B');
const req = await api(A, alice.cookie, 'POST', '/friends/requests', { username: carolJid, message: 'hello from A' });
check('friend request to a user on another server', req.status === 201, req.json);
const incoming = await waitFor(async () => (await api(B, carol.cookie, 'GET', '/friends')).json.incoming.find((r) => r.username === aliceJid));
check('request arrives on server B', !!incoming && incoming.message === 'hello from A', incoming);
await api(B, carol.cookie, 'POST', `/friends/requests/${incoming.id}/accept`);
const fA = await waitFor(async () => (await api(A, alice.cookie, 'GET', '/friends')).json.friends.find((f) => f.username === carolJid));
check('friendship confirmed on server A', !!fA);
check('roster push for the new remote friend', !!(await waitFor(() => aj.inbox.pushes.find((p) => p.jid === carolJid && p.subscription === 'both'))));

const cj = await jabber(B, carol);
check('remote friend presence crosses servers', !!(await waitFor(() => aj.inbox.presence.find((p) => p.from === carolJid && p.type === 'available'))));
const carolSeesAlice = await waitFor(async () => {
  const d = await api(B, carol.cookie, 'GET', '/friends');
  return d.json.friends.find((f) => f.username === aliceJid);
});
check('remote user listed as friend on B', !!carolSeesAlice);

await aj.xmpp.send(xml('message', { to: carolJid, type: 'chat' }, xml('body', {}, 'A -> B via federation')));
check('Jabber A -> Jabber B', !!(await waitFor(() => cj.inbox.messages.find((m) => m.body === 'A -> B via federation' && m.from.startsWith(aliceJid)))));
const dB = await api(B, carol.cookie, 'POST', `/dialogs/${carolSeesAlice.id}`);
const histB = await api(B, carol.cookie, 'GET', `/chats/${dB.json.chatId}/messages`);
check('federated message stored on B and visible on the web', histB.json.messages.some((m) => m.body === 'A -> B via federation'));
await api(B, carol.cookie, 'POST', `/chats/${dB.json.chatId}/messages`, { body: 'B web -> A' });
check('web on B -> Jabber on A', !!(await waitFor(() => aj.inbox.messages.find((m) => m.body === 'B web -> A' && m.from.startsWith(carolJid)))));
const dA = await api(A, alice.cookie, 'POST', `/dialogs/${fA.id}`);
await api(A, alice.cookie, 'POST', `/chats/${dA.json.chatId}/messages`, { body: 'A web -> B' });
check('web on A -> Jabber on B', !!(await waitFor(() => cj.inbox.messages.find((m) => m.body === 'A web -> B'))));

await api(B, carol.cookie, 'POST', `/bans/${carolSeesAlice.id}`);
await sleep(500);
const after = await api(A, alice.cookie, 'GET', '/friends');
check('remote ban ends the friendship on A too', !after.json.friends.some((f) => f.username === carolJid), after.json.friends);
await aj.xmpp.send(xml('message', { to: carolJid, type: 'chat' }, xml('body', {}, 'after ban')));
await sleep(800);
check('messages after a ban are not delivered', !cj.inbox.messages.some((m) => m.body === 'after ban'));

const dash = await api(B, carol.cookie, 'GET', '/admin/xmpp');
if (dash.status === 200) {
  const d = dash.json.domains.find((x) => x.domain === A.domain);
  check('admin dashboard counts federated traffic', d && d.messagesIn >= 2 && d.messagesOut >= 1, d);
} else console.log('  (skipped dashboard check: carol is not an admin on B)');

await aj.xmpp.stop();
await cj.xmpp.stop();
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
