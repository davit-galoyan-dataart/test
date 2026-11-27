import { useEffect, useState } from 'react';
import { api, errorText } from '../api';
import { formatSize } from '../components/ui';

interface ClientConn {
  id: string;
  jid: string | null;
  username: string | null;
  ip: string;
  secure: boolean;
  available: boolean;
  show: string;
  since: string;
  stanzasIn: number;
  stanzasOut: number;
  bytesIn: number;
  bytesOut: number;
}

interface ServerLink {
  direction: 'in' | 'out';
  domain: string;
  address: string;
  state: string;
  queued: number;
  since: string | null;
  stanzasIn: number;
  stanzasOut: number;
  bytesIn: number;
  bytesOut: number;
  lastError: string | null;
}

interface DomainStats {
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

interface MinutePoint {
  minute: string;
  messagesIn: number;
  messagesOut: number;
}

interface Dashboard {
  enabled: boolean;
  domain: string;
  c2sPort: number;
  s2sPort: number;
  tls: string;
  federation: boolean;
  now: string;
  totals: {
    startedAt: string;
    c2sConnections: number;
    c2sAuthFailures: number;
    c2sMessagesIn: number;
    c2sMessagesOut: number;
    s2sConnectionsIn: number;
    s2sConnectionsOut: number;
    webSockets: number;
    xmppClients: number;
  };
  clients: ClientConn[];
  servers: ServerLink[];
  domains: DomainStats[];
  series: MinutePoint[];
}

const since = (iso: string | null, now: string) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
const ago = (iso: string | null, now: string) => (iso ? `${since(iso, now)} ago` : '—');
const n = (v: number) => v.toLocaleString();

function Tile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{typeof value === 'number' ? n(value) : value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

// ---- messages per minute chart --------------------------------------------------------------------

const CHART_H = 160;
const PAD = { top: 12, right: 28, bottom: 22, left: 34 };

function niceMax(v: number) {
  if (v <= 4) return 4;
  const mag = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / mag) * mag;
}

function TrafficChart({ series }: { series: MinutePoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const width = 640;
  const max = niceMax(Math.max(...series.map((p) => Math.max(p.messagesIn, p.messagesOut)), 0));
  const plotW = width - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const band = plotW / series.length;
  const barW = Math.min(9, (band - 4) / 2);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const label = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // Bar with a 4px rounded data end and a square baseline.
  const bar = (x: number, v: number) => {
    if (v <= 0) return '';
    const top = y(v);
    const h = PAD.top + plotH - top;
    const r = Math.min(4, h, barW / 2);
    return `M${x},${PAD.top + plotH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${PAD.top + plotH} Z`;
  };

  const point = hover !== null ? series[hover] : null;

  return (
    <div className="viz">
      <div className="viz-head">
        <h3>Federated messages per minute</h3>
        <div className="viz-legend">
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--series-1)' }} /> Sent to other servers
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--series-2)' }} /> Received from other servers
          </span>
          <button className="mini-btn" onClick={() => setAsTable(!asTable)}>
            {asTable ? 'Show chart' : 'Show table'}
          </button>
        </div>
      </div>
      {asTable ? (
        <div className="viz-table-wrap">
          <table className="table compact">
            <thead>
              <tr>
                <th>Minute</th>
                <th className="num">Sent</th>
                <th className="num">Received</th>
              </tr>
            </thead>
            <tbody>
              {[...series].reverse().map((p) => (
                <tr key={p.minute}>
                  <td>{label(p.minute)}</td>
                  <td className="num">{n(p.messagesOut)}</td>
                  <td className="num">{n(p.messagesIn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="viz-plot" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${width} ${CHART_H}`} role="img" aria-label="Federated messages per minute, last 30 minutes">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'viz-baseline' : 'viz-grid'} />
                <text x={PAD.left - 6} y={y(t) + 4} className="viz-axis" textAnchor="end">
                  {n(t)}
                </text>
              </g>
            ))}
            {series.map((p, i) => {
              const x0 = PAD.left + i * band + (band - (barW * 2 + 2)) / 2;
              return (
                <g key={p.minute}>
                  {hover === i && <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} className="viz-hover-band" />}
                  <path d={bar(x0, p.messagesOut)} fill="var(--series-1)" />
                  <path d={bar(x0 + barW + 2, p.messagesIn)} fill="var(--series-2)" />
                  {i % 5 === 4 && (
                    <text x={PAD.left + i * band + band / 2} y={CHART_H - 6} className="viz-axis" textAnchor="middle">
                      {label(p.minute)}
                    </text>
                  )}
                  {/* hit target bigger than the bars */}
                  <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                </g>
              );
            })}
          </svg>
          {point && hover !== null && (
            <div
              className="viz-tooltip"
              style={{
                left: `${((PAD.left + (hover + 0.5) * band) / width) * 100}%`,
                // keep the tooltip inside the card near the edges
                transform: hover > series.length * 0.7 ? 'translateX(calc(-100% - 12px))' : hover < series.length * 0.2 ? 'translateX(12px)' : 'translateX(-50%)',
              }}
            >
              <div className="viz-tooltip-title">{label(point.minute)}</div>
              <div>
                <span className="legend-swatch" style={{ background: 'var(--series-1)' }} /> Sent <b>{n(point.messagesOut)}</b>
              </div>
              <div>
                <span className="legend-swatch" style={{ background: 'var(--series-2)' }} /> Received <b>{n(point.messagesIn)}</b>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- page -----------------------------------------------------------------------------------------

export function AdminPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'connections' | 'federation'>('connections');

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const d = await api.get<Dashboard>('/admin/xmpp');
        if (!stop) {
          setData(d);
          setError('');
        }
      } catch (e) {
        if (!stop) setError(errorText(e));
      }
    };
    void load();
    const t = window.setInterval(load, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  if (error && !data) {
    return (
      <main className="main page">
        <div className="error">{error}</div>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="main page">
        <div className="empty">Loading…</div>
      </main>
    );
  }

  const t = data.totals;
  const sum = (k: keyof DomainStats) => data.domains.reduce((a, d) => a + (d[k] as number), 0);

  return (
    <main className="main page admin">
      <div className="page-header">
        <h2>Server administration</h2>
        <span className="muted small">
          XMPP domain <b>{data.domain}</b> · clients :{data.c2sPort} (TLS {data.tls}) · federation{' '}
          {data.federation ? `:${data.s2sPort}` : 'off'} · live, refreshed every 2 s
        </span>
      </div>
      {!data.enabled && <div className="error">XMPP is disabled on this server (XMPP_ENABLED=false).</div>}
      {error && <div className="error">{error}</div>}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'connections'} className={`tab ${tab === 'connections' ? 'active' : ''}`} onClick={() => setTab('connections')}>
          Connections
        </button>
        <button role="tab" aria-selected={tab === 'federation'} className={`tab ${tab === 'federation' ? 'active' : ''}`} onClick={() => setTab('federation')}>
          Federation traffic
        </button>
      </div>

      {tab === 'connections' && (
        <>
          <div className="stat-row">
            <Tile label="Jabber clients" value={t.xmppClients} hint={`${n(t.c2sConnections)} since start`} />
            <Tile label="Web tabs" value={t.webSockets} />
            <Tile label="Server links" value={data.servers.length} hint={`${n(t.s2sConnectionsIn)} in · ${n(t.s2sConnectionsOut)} out since start`} />
            <Tile label="Failed logins" value={t.c2sAuthFailures} />
            <Tile label="Up for" value={since(t.startedAt, data.now)} />
          </div>

          <h3>Jabber clients ({data.clients.length})</h3>
          <table className="table compact">
            <thead>
              <tr>
                <th>JID</th>
                <th>IP</th>
                <th>TLS</th>
                <th>Presence</th>
                <th>Connected</th>
                <th className="num">Stanzas in / out</th>
                <th className="num">Bytes in / out</th>
              </tr>
            </thead>
            <tbody>
              {data.clients.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted">
                    No Jabber clients connected. Connect to {data.domain} on port {data.c2sPort} with a chat username and password.
                  </td>
                </tr>
              )}
              {data.clients.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.jid ?? <span className="muted">{c.username ? `${c.username} (binding…)` : 'not signed in'}</span>}</td>
                  <td className="mono">{c.ip}</td>
                  <td>{c.secure ? '🔒 yes' : 'no'}</td>
                  <td>{c.available ? c.show || 'available' : <span className="muted">—</span>}</td>
                  <td>{since(c.since, data.now)}</td>
                  <td className="num">
                    {n(c.stanzasIn)} / {n(c.stanzasOut)}
                  </td>
                  <td className="num">
                    {formatSize(c.bytesIn)} / {formatSize(c.bytesOut)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <h3>Federated server links ({data.servers.length})</h3>
          <table className="table compact">
            <thead>
              <tr>
                <th>Direction</th>
                <th>Server</th>
                <th>Address</th>
                <th>State</th>
                <th>Open for</th>
                <th className="num">Stanzas in / out</th>
                <th className="num">Bytes in / out</th>
                <th className="num">Queued</th>
              </tr>
            </thead>
            <tbody>
              {data.servers.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted">
                    No links. A link opens when someone here talks to a user on another server.
                  </td>
                </tr>
              )}
              {data.servers.map((s, i) => (
                <tr key={`${s.direction}-${s.domain}-${i}`}>
                  <td>{s.direction === 'out' ? '→ outgoing' : '← incoming'}</td>
                  <td className="mono">{s.domain}</td>
                  <td className="mono">{s.address}</td>
                  <td>
                    {s.state}
                    {s.lastError && <div className="error-text small">{s.lastError}</div>}
                  </td>
                  <td>{since(s.since, data.now)}</td>
                  <td className="num">
                    {n(s.stanzasIn)} / {n(s.stanzasOut)}
                  </td>
                  <td className="num">
                    {formatSize(s.bytesIn)} / {formatSize(s.bytesOut)}
                  </td>
                  <td className="num">{n(s.queued)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {tab === 'federation' && (
        <>
          <div className="stat-row">
            <Tile label="Messages sent" value={sum('messagesOut')} />
            <Tile label="Messages received" value={sum('messagesIn')} />
            <Tile label="Presence updates" value={sum('presenceIn') + sum('presenceOut')} hint="in + out" />
            <Tile label="Traffic" value={formatSize(sum('bytesIn') + sum('bytesOut'))} hint="in + out" />
            <Tile label="Errors" value={sum('errors')} />
          </div>
          <TrafficChart series={data.series} />
          <h3>By server</h3>
          <table className="table compact">
            <thead>
              <tr>
                <th>Server</th>
                <th className="num">Messages in / out</th>
                <th className="num">Presence in / out</th>
                <th className="num">Friend requests in / out</th>
                <th className="num">IQ in / out</th>
                <th className="num">Bytes in / out</th>
                <th className="num">Dialback ok / failed</th>
                <th>Last activity</th>
                <th className="num">Errors</th>
              </tr>
            </thead>
            <tbody>
              {data.domains.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted">
                    No federated traffic yet.
                  </td>
                </tr>
              )}
              {data.domains.map((d) => (
                <tr key={d.domain}>
                  <td className="mono">{d.domain}</td>
                  <td className="num">
                    {n(d.messagesIn)} / {n(d.messagesOut)}
                  </td>
                  <td className="num">
                    {n(d.presenceIn)} / {n(d.presenceOut)}
                  </td>
                  <td className="num">
                    {n(d.subscriptionsIn)} / {n(d.subscriptionsOut)}
                  </td>
                  <td className="num">
                    {n(d.iqIn)} / {n(d.iqOut)}
                  </td>
                  <td className="num">
                    {formatSize(d.bytesIn)} / {formatSize(d.bytesOut)}
                  </td>
                  <td className="num">
                    {n(d.dialbackOk)} / {n(d.dialbackFailed)}
                  </td>
                  <td>{ago(d.lastActivity, data.now)}</td>
                  <td className="num" title={d.lastError ?? ''}>
                    {n(d.errors)}
                    {d.lastError && <div className="error-text small">{d.lastError.replace(/^\S+ /, '')}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">Counters are kept in memory and reset when the server restarts (started {ago(t.startedAt, data.now)}).</p>
        </>
      )}
    </main>
  );
}
