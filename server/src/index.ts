import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { loadAuth, requireAuth } from './auth.js';
import { config } from './config.js';
import { migrate } from './db.js';
import { HttpError } from './http.js';
import { initRealtime } from './realtime.js';
import { authRouter } from './routes/auth.js';
import { chatsRouter } from './routes/chats.js';
import { friendsRouter } from './routes/friends.js';
import { roomsRouter } from './routes/rooms.js';
import { adminRouter } from './routes/admin.js';
import { startXmpp } from './xmpp/index.js';

async function main() {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  await migrate();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api', loadAuth);
  app.use('/api', authRouter);
  app.use('/api', requireAuth, friendsRouter, roomsRouter, chatsRouter, adminRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // The built SPA; every non-API path falls back to index.html for client-side routing.
  if (fs.existsSync(config.clientDist)) {
    app.use(express.static(config.clientDist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/socket\.io\/).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.clientDist, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const status = (err as { status?: number; type?: string }).status;
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: 'Bad request' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = http.createServer(app);
  initRealtime(server);
  server.listen(config.port, () => console.log(`[http] listening on :${config.port}`));
  await startXmpp();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
