import { config } from '../config.js';
import { webSocketCount } from '../realtime.js';
import { c2sSnapshot, startC2S } from './c2s.js';
import { onClientStanza, onRemoteStanza, onSessionGone, registerHooks } from './core.js';
import { s2sSnapshot, setInboundHandler, startS2S } from './s2s.js';
import { federationSnapshot, totals } from './stats.js';

export async function startXmpp() {
  if (!config.xmpp.enabled) {
    console.log('[xmpp] disabled');
    return;
  }
  registerHooks();
  await startC2S({ ready: () => {}, stanza: onClientStanza, gone: onSessionGone });
  if (config.xmpp.federation) {
    setInboundHandler(onRemoteStanza);
    await startS2S();
  }
}

/** Data for the admin dashboards. */
export function xmppDashboard() {
  const clients = c2sSnapshot();
  return {
    enabled: config.xmpp.enabled,
    domain: config.xmpp.domain,
    c2sPort: config.xmpp.c2sPort,
    s2sPort: config.xmpp.s2sPort,
    tls: config.xmpp.tls,
    federation: config.xmpp.federation,
    now: new Date().toISOString(),
    totals: { ...totals, webSockets: webSocketCount(), xmppClients: clients.length },
    clients,
    servers: s2sSnapshot(),
    ...federationSnapshot(),
  };
}
