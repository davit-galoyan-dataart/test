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
};
