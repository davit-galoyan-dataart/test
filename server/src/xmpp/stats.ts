/** Traffic counters for the admin dashboards. Everything is in memory and resets on restart. */

export type Kind = 'message' | 'presence' | 'subscription' | 'iq' | 'other';

export interface DomainStats {
  domain: string;
  messagesIn: number;
  messagesOut: number;
  presenceIn: number;
  presenceOut: number;
  subscriptionsIn: number;
  subscriptionsOut: number;
  iqIn: number;
  iqOut: number;
  bytesIn: number;
  bytesOut: number;
  errors: number;
  dialbackOk: number;
  dialbackFailed: number;
  lastError: string | null;
  lastActivity: string | null;
}

interface MinuteBucket {
  minute: number; // epoch minutes
  messagesIn: number;
  messagesOut: number;
  stanzasIn: number;
  stanzasOut: number;
}

const HISTORY_MINUTES = 60;

const domains = new Map<string, DomainStats>();
const history: MinuteBucket[] = [];

export const totals = {
  startedAt: new Date().toISOString(),
  c2sConnections: 0,
  c2sAuthFailures: 0,
  c2sMessagesIn: 0,
  c2sMessagesOut: 0,
  s2sConnectionsIn: 0,
  s2sConnectionsOut: 0,
};

export function domainStats(domain: string): DomainStats {
  let s = domains.get(domain);
  if (!s) {
    s = {
      domain,
      messagesIn: 0,
      messagesOut: 0,
      presenceIn: 0,
      presenceOut: 0,
      subscriptionsIn: 0,
      subscriptionsOut: 0,
      iqIn: 0,
      iqOut: 0,
      bytesIn: 0,
      bytesOut: 0,
      errors: 0,
      dialbackOk: 0,
      dialbackFailed: 0,
      lastError: null,
      lastActivity: null,
    };
    domains.set(domain, s);
  }
  return s;
}

function bucket(): MinuteBucket {
  const minute = Math.floor(Date.now() / 60_000);
  let last = history[history.length - 1];
  if (!last || last.minute !== minute) {
    last = { minute, messagesIn: 0, messagesOut: 0, stanzasIn: 0, stanzasOut: 0 };
    history.push(last);
    if (history.length > HISTORY_MINUTES) history.shift();
  }
  return last;
}

export function classify(name: string, type: string | undefined): Kind {
  if (name === 'message') return 'message';
  if (name === 'presence') return type && /^(un)?subscribed?$/.test(type) ? 'subscription' : 'presence';
  if (name === 'iq') return 'iq';
  return 'other';
}

/** Records one federated stanza. */
export function recordS2S(direction: 'in' | 'out', domain: string, name: string, type: string | undefined, bytes: number) {
  const s = domainStats(domain);
  const kind = classify(name, type);
  const dir = direction === 'in' ? 'In' : 'Out';
  if (kind === 'message') s[`messages${dir}`]++;
  else if (kind === 'presence') s[`presence${dir}`]++;
  else if (kind === 'subscription') s[`subscriptions${dir}`]++;
  else if (kind === 'iq') s[`iq${dir}`]++;
  s[`bytes${dir}`] += bytes;
  s.lastActivity = new Date().toISOString();
  const b = bucket();
  b[`stanzas${dir}`]++;
  if (kind === 'message') b[`messages${dir}`]++;
}

export function recordS2SError(domain: string, error: string) {
  const s = domainStats(domain);
  s.errors++;
  s.lastError = `${new Date().toISOString()} ${error}`;
}

export function federationSnapshot() {
  // Fill gaps so the chart has one bar per minute.
  const now = Math.floor(Date.now() / 60_000);
  const byMinute = new Map(history.map((b) => [b.minute, b]));
  const series = [];
  for (let m = now - 29; m <= now; m++) {
    const b = byMinute.get(m);
    series.push({
      minute: new Date(m * 60_000).toISOString(),
      messagesIn: b?.messagesIn ?? 0,
      messagesOut: b?.messagesOut ?? 0,
      stanzasIn: b?.stanzasIn ?? 0,
      stanzasOut: b?.stanzasOut ?? 0,
    });
  }
  return { domains: [...domains.values()].sort((a, b) => a.domain.localeCompare(b.domain)), series };
}
