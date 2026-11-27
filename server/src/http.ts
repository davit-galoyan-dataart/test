import type { Request } from 'express';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const badRequest = (m: string) => new HttpError(400, m);
export const forbidden = (m = 'Forbidden') => new HttpError(403, m);
export const notFound = (m = 'Not found') => new HttpError(404, m);
export const conflict = (m: string) => new HttpError(409, m);

export function str(
  body: any,
  key: string,
  opts: { min?: number; max?: number; optional?: boolean; trim?: boolean } = {},
): string {
  let v = body?.[key];
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw badRequest(`${key} must be a string`);
  if (opts.trim !== false) v = v.trim();
  const min = opts.min ?? (opts.optional ? 0 : 1);
  if (v.length < min) throw badRequest(min === 1 ? `${key} is required` : `${key} must be at least ${min} characters`);
  if (opts.max !== undefined && v.length > opts.max) throw badRequest(`${key} must be at most ${opts.max} characters`);
  return v;
}

export function intParam(req: Request, key: string): number {
  const v = Number(req.params[key]);
  if (!Number.isSafeInteger(v) || v <= 0) throw badRequest(`Invalid ${key}`);
  return v;
}

export function userAuth(req: Request) {
  if (!req.auth) throw new HttpError(401, 'Not signed in');
  return req.auth;
}
