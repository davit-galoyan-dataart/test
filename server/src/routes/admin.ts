import { Router, type NextFunction, type Request, type Response } from 'express';
import { forbidden, userAuth } from '../http.js';
import { xmppDashboard } from '../xmpp/index.js';

export const adminRouter = Router();

function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!userAuth(req).isAdmin) return next(forbidden('Server administrators only'));
  next();
}

/** XMPP connections (clients and federated servers) and federation traffic. */
adminRouter.get('/admin/xmpp', requireAdmin, (_req, res) => {
  res.json(xmppDashboard());
});
