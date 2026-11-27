import path from 'node:path';

export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://chat:chat@localhost:5432/chat',
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? 'data/uploads'),
  clientDist: path.resolve(process.env.CLIENT_DIST ?? '../client/dist'),
  publicUrl: (process.env.PUBLIC_URL ?? 'http://localhost:8080').replace(/\/$/, ''),
  smtpUrl: process.env.SMTP_URL ?? '',
  mailFrom: process.env.MAIL_FROM ?? 'Classic Chat <no-reply@chat.local>',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionTtlDays: 30,
  maxMessageBytes: 3 * 1024,
  maxFileBytes: 20 * 1024 * 1024,
  maxImageBytes: 3 * 1024 * 1024,
  maxFilesPerMessage: 10,
  afkMs: 60_000,
  // Usernames that are server administrators (the first registered user always is one).
  adminUsernames: (process.env.ADMIN_USERNAMES ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  xmpp: {
    enabled: process.env.XMPP_ENABLED !== 'false',
    domain: (process.env.XMPP_DOMAIN ?? 'localhost').toLowerCase(),
    c2sPort: Number(process.env.XMPP_C2S_PORT ?? 5222),
    s2sPort: Number(process.env.XMPP_S2S_PORT ?? 5269),
    // "required": clients must STARTTLS before authenticating; "optional": offered; "off": never offered.
    tls: (process.env.XMPP_TLS ?? 'required') as 'required' | 'optional' | 'off',
    tlsCert: process.env.XMPP_TLS_CERT ?? '',
    tlsKey: process.env.XMPP_TLS_KEY ?? '',
    federation: process.env.XMPP_FEDERATION !== 'false',
    // Static s2s routes, "domain=host:port,domain2=host:port"; otherwise DNS SRV, then <domain>:5269.
    peers: Object.fromEntries(
      (process.env.XMPP_PEERS ?? '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => {
          const [domain, addr] = p.split('=');
          const [host, port] = addr.split(':');
          return [domain.toLowerCase(), { host, port: Number(port || 5269) }];
        }),
    ) as Record<string, { host: string; port: number }>,
    maxStanzaBytes: 256 * 1024,
    // Log raw federation traffic and link state changes.
    debug: process.env.XMPP_DEBUG === 'true',
  },
};
