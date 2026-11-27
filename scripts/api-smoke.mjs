// REST API smoke test (no dependencies). Usage: node scripts/api-smoke.mjs [baseUrl]
const BASE = process.argv[2] ?? 'http://localhost:8080';
const rnd = Math.random().toString(36).slice(2, 7);
let failures = 0;

function client() {
  let cookie = '';
  async function call(method, path, body, { form } = {}) {
    const headers = { cookie };
    let payload;
    if (form) payload = form;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(BASE + path, { method, headers, body: payload });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  }
  return { call, get cookie() { return cookie; } };
}

function check(name, cond, extra) {
  if (cond) console.log('  ok  ', name);
  else { failures++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const alice = client(), bob = client(), carol = client();
const reg = async (c, name) => c.call('POST', '/api/auth/register', { email: `${name}${rnd}@x.io`, username: `${name}${rnd}`, password: 'secret12' });

let r = await reg(alice, 'alice'); check('register alice', r.status === 201, r.json);
const aliceId = r.json.user.id;
r = await reg(bob, 'bob'); check('register bob', r.status === 201, r.json);
const bobId = r.json.user.id;
r = await reg(carol, 'carol'); const carolId = r.json.user.id;
r = await reg(client(), 'alice'); check('duplicate username/email rejected', r.status === 409, r.json);
r = await alice.call('GET', '/api/auth/me'); check('me', r.json.user?.id === aliceId, r.json);

// rooms
r = await alice.call('POST', '/api/rooms', { name: `general-${rnd}`, description: 'desc', visibility: 'public' });
check('create room', r.status === 201, r.json);
const roomId = r.json.id;
r = await bob.call('POST', '/api/rooms', { name: `GENERAL-${rnd}` });
check('room name unique (case-insensitive)', r.status === 409, r.json);
r = await bob.call('GET', `/api/rooms/public?q=general-${rnd}`);
check('catalog search', r.json.rooms?.length === 1 && r.json.rooms[0].memberCount === 1, r.json);
r = await bob.call('POST', `/api/rooms/${roomId}/join`); check('bob joins', r.status === 200, r.json);
r = await alice.call('POST', `/api/rooms/${roomId}/leave`); check('owner cannot leave', r.status === 403, r.json);

// messages
r = await bob.call('POST', `/api/chats/${roomId}/messages`, { body: 'hello 👋\nline 2' });
check('send message', r.status === 201 && r.json.message.body === 'hello 👋\nline 2', r.json);
const m1 = r.json.message.id;
r = await alice.call('POST', `/api/chats/${roomId}/messages`, { body: 'reply', replyToId: m1 });
check('reply', r.json.message?.replyTo?.id === m1, r.json);
r = await alice.call('POST', `/api/chats/${roomId}/messages`, { body: 'x'.repeat(3073) });
check('3KB limit', r.status === 400, r.json);
r = await alice.call('PATCH', `/api/messages/${m1}`, { body: 'hack' }); check('cannot edit others', r.status === 403);
r = await bob.call('PATCH', `/api/messages/${m1}`, { body: 'edited' });
check('edit own', r.json.message?.editedAt && r.json.message.body === 'edited', r.json);
r = await alice.call('GET', '/api/chats');
r = await alice.call('GET', `/api/chats/${roomId}/messages?limit=1`);
check('history paging', r.json.messages.length === 1 && r.json.hasMore === true, r.json);
r = await alice.call('GET', `/api/chats/${roomId}/messages?before=${r.json.messages[0].id}`);
check('history before', r.json.messages.length === 1 && r.json.messages[0].id === m1, r.json);

// unread
r = await alice.call('GET', '/api/chats');
const before = r.json.chats.find((c) => c.id === roomId);
check('alice has 0 unread after her own reply', before.unread === 0, before);
r = await bob.call('GET', '/api/chats');
check('bob has 1 unread', r.json.chats.find((c) => c.id === roomId).unread === 1, r.json);

// attachments
const fd = new FormData();
fd.append('body', 'see file');
fd.append('files', new Blob(['hello file'], { type: 'text/plain' }), 'спец.txt');
fd.append('comments', 'latest spec');
r = await bob.call('POST', `/api/chats/${roomId}/messages`, undefined, { form: fd });
check('upload attachment', r.status === 201 && r.json.message.attachments[0].name === 'спец.txt', r.json);
const attId = r.json.message.attachments[0].id;
r = await alice.call('GET', `/api/attachments/${attId}`);
check('member downloads attachment', r.status === 200 && r.json === 'hello file', r.status);
r = await carol.call('GET', `/api/attachments/${attId}`);
check('non-member cannot download', r.status === 404, r.status);
const big = new FormData();
big.append('files', new Blob([new Uint8Array(3 * 1024 * 1024 + 1)], { type: 'image/png' }), 'big.png');
r = await bob.call('POST', `/api/chats/${roomId}/messages`, undefined, { form: big });
check('image > 3MB rejected', r.status === 413, r.json);

// moderation
r = await bob.call('DELETE', `/api/rooms/${roomId}/members/${aliceId}`); check('member cannot ban', r.status === 403, r.json);
r = await alice.call('POST', `/api/rooms/${roomId}/admins/${bobId}`); check('make admin', r.status === 200, r.json);
r = await carol.call('POST', `/api/rooms/${roomId}/join`);
r = await bob.call('DELETE', `/api/rooms/${roomId}/admins/${aliceId}`); check('owner keeps admin', r.status === 403, r.json);
r = await bob.call('DELETE', `/api/rooms/${roomId}/members/${carolId}`); check('admin removes carol (ban)', r.status === 200, r.json);
r = await carol.call('POST', `/api/rooms/${roomId}/join`); check('banned cannot rejoin', r.status === 403, r.json);
r = await carol.call('GET', `/api/attachments/${attId}`); check('banned loses file access', r.status === 404);
r = await alice.call('GET', `/api/rooms/${roomId}/bans`);
check('ban list shows who banned', r.json.bans?.[0]?.banned_by === `bob${rnd}`, r.json);
r = await alice.call('DELETE', `/api/rooms/${roomId}/bans/${carolId}`);
r = await carol.call('POST', `/api/rooms/${roomId}/join`); check('unbanned can rejoin', r.status === 200, r.json);
r = await alice.call('DELETE', `/api/messages/${m1}`); check('admin deletes message', r.status === 200, r.json);

// private room
r = await alice.call('POST', '/api/rooms', { name: `secret-${rnd}`, visibility: 'private' });
const privId = r.json.id;
r = await bob.call('GET', `/api/rooms/public?q=secret-${rnd}`); check('private not in catalog', r.json.rooms.length === 0);
r = await bob.call('POST', `/api/rooms/${privId}/join`); check('cannot join private uninvited', r.status === 404, r.json);
r = await alice.call('POST', `/api/rooms/${privId}/invitations`, { username: `bob${rnd}` }); check('invite', r.status === 201, r.json);
r = await bob.call('GET', '/api/invitations'); check('invitation listed', r.json.invitations.length === 1, r.json);
r = await bob.call('POST', `/api/rooms/${privId}/join`); check('join by invitation', r.status === 200, r.json);

// friends + DMs
r = await alice.call('POST', `/api/dialogs/${bobId}`); check('no DM before friendship', r.status === 403, r.json);
r = await alice.call('POST', '/api/friends/requests', { username: `bob${rnd}`, message: 'hi!' }); check('friend request', r.status === 201, r.json);
r = await bob.call('GET', '/api/friends'); check('incoming request', r.json.incoming[0]?.message === 'hi!', r.json);
r = await bob.call('POST', `/api/friends/requests/${aliceId}/accept`); check('accept', r.status === 200, r.json);
r = await alice.call('POST', `/api/dialogs/${bobId}`); check('open DM', r.status === 201, r.json);
const dmId = r.json.chatId;
r = await bob.call('POST', `/api/chats/${dmId}/messages`, { body: 'psst' }); check('DM message', r.status === 201, r.json);
r = await alice.call('POST', `/api/bans/${bobId}`); check('user ban', r.status === 200);
r = await bob.call('POST', `/api/chats/${dmId}/messages`, { body: 'again' }); check('DM frozen after ban', r.status === 403, r.json);
r = await bob.call('GET', `/api/chats/${dmId}/messages`); check('DM history still readable', r.json.messages?.length === 1, r.json);
r = await bob.call('POST', '/api/friends/requests', { username: `alice${rnd}` }); check('banned user cannot request', r.status === 403, r.json);

// sessions
const alice2 = client();
r = await alice2.call('POST', '/api/auth/login', { email: `alice${rnd}@x.io`, password: 'secret12' }); check('login', r.status === 200, r.json);
r = await alice.call('GET', '/api/sessions'); check('two sessions', r.json.sessions.length === 2, r.json);
const other = r.json.sessions.find((s) => !s.current);
r = await alice.call('DELETE', `/api/sessions/${other.id}`); check('revoke other session', r.status === 200);
r = await alice2.call('GET', '/api/auth/me'); check('revoked session is signed out', r.status === 401);
r = await alice.call('GET', '/api/auth/me'); check('current session survives', r.status === 200);

// password
r = await alice.call('POST', '/api/auth/change-password', { currentPassword: 'secret12', newPassword: 'secret34' }); check('change password', r.status === 200, r.json);

// account deletion
r = await alice.call('DELETE', '/api/account', { password: 'secret34' }); check('delete account', r.status === 200, r.json);
r = await bob.call('GET', `/api/chats/${roomId}/messages`); check('owned room gone', r.status === 404, r.json);
r = await bob.call('GET', `/api/attachments/${attId}`); check('owned room files gone', r.status === 404);
r = await bob.call('GET', '/api/chats'); check('bob keeps DM read-only', r.json.chats.some((c) => c.id === dmId && c.readOnly), r.json);

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
