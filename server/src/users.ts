import { config } from './config.js';
import { q1, type Db, pool } from './db.js';
import { badRequest, notFound } from './http.js';

export interface UserRef {
  id: number;
  username: string;
  remote_jid: string | null;
}

const LOCALPART_RE = /^[^\s@/"&'<>:]{1,64}$/;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Splits "local@domain[/resource]" into normalized parts, or null when it is not a valid bare/full JID. */
export function parseJid(jid: string): { local: string; domain: string; resource: string } | null {
  const slash = jid.indexOf('/');
  const bare = slash >= 0 ? jid.slice(0, slash) : jid;
  const resource = slash >= 0 ? jid.slice(slash + 1) : '';
  const at = bare.lastIndexOf('@');
  const local = at >= 0 ? bare.slice(0, at).toLowerCase() : '';
  const domain = (at >= 0 ? bare.slice(at + 1) : bare).toLowerCase();
  if (!DOMAIN_RE.test(domain)) return null;
  if (at >= 0 && !LOCALPART_RE.test(local)) return null;
  return { local, domain, resource };
}

export const isRemote = (u: UserRef) => u.remote_jid !== null;

/** Bare JID of a user: local users live on this server's XMPP domain. */
export function jidOf(u: UserRef): string {
  return u.remote_jid ?? `${u.username.toLowerCase()}@${config.xmpp.domain}`;
}

export async function getUser(id: number, db: Db = pool): Promise<UserRef | null> {
  return q1<UserRef>('SELECT id, username, remote_jid FROM users WHERE id = $1', [id], db);
}

export async function findLocalUser(username: string, db: Db = pool): Promise<UserRef | null> {
  return q1<UserRef>(
    'SELECT id, username, remote_jid FROM users WHERE lower(username) = lower($1) AND remote_jid IS NULL',
    [username],
    db,
  );
}

/** Mirror account for a user of another server; created on first contact. */
export async function getOrCreateRemoteUser(bareJid: string, db: Db = pool): Promise<UserRef> {
  const jid = bareJid.toLowerCase();
  const existing = await q1<UserRef>('SELECT id, username, remote_jid FROM users WHERE remote_jid = $1', [jid], db);
  if (existing) return existing;
  const created = await q1<UserRef>(
    `INSERT INTO users (email, username, password_hash, remote_jid) VALUES ($1, $2, '', $2)
     ON CONFLICT DO NOTHING RETURNING id, username, remote_jid`,
    [`xmpp:${jid}`, jid],
    db,
  );
  return created ?? (await q1<UserRef>('SELECT id, username, remote_jid FROM users WHERE remote_jid = $1', [jid], db))!;
}

/**
 * Resolves what a person typed to address someone: a local username, or a JID. A JID on this server
 * maps to the local user; a JID on another server maps to (and may create) its mirror account.
 */
export async function resolveHandle(handle: string, { create }: { create: boolean }): Promise<UserRef> {
  const h = handle.trim();
  if (!h.includes('@')) {
    const u = await findLocalUser(h);
    if (!u) throw notFound('User not found');
    return u;
  }
  const jid = parseJid(h);
  if (!jid || !jid.local || jid.resource) throw badRequest('Enter a username or an address like user@server');
  if (jid.domain === config.xmpp.domain) {
    const u = await findLocalUser(jid.local);
    if (!u) throw notFound('User not found');
    return u;
  }
  if (!config.xmpp.enabled || !config.xmpp.federation) throw badRequest('Federation with other servers is disabled');
  const bare = `${jid.local}@${jid.domain}`;
  if (!create) {
    const u = await q1<UserRef>('SELECT id, username, remote_jid FROM users WHERE remote_jid = $1', [bare]);
    if (!u) throw notFound('User not found');
    return u;
  }
  return getOrCreateRemoteUser(bare);
}
