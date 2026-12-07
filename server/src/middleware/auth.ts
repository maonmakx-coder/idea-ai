import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  google_uid: string | null;
  avatar_url: string | null;
  role: 'user' | 'admin';
  locale: string;
  stripe_customer_id: string | null;
  disabled: number;
  created_at: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserRow;
    }
  }
}

export const SESSION_COOKIE = 'idea_session';

export const hashToken = (t: string) =>
  crypto.createHmac('sha256', config.sessionSecret).update(t).digest('hex');

export function createSession(res: Response, userId: string, userAgent?: string) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = now() + config.sessionDays * 86400_000;
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)').run(
    hashToken(token),
    userId,
    now(),
    expires,
    (userAgent ?? '').slice(0, 200),
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    expires: new Date(expires),
    path: '/',
  });
}

export function destroySession(req: Request, res: Response) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function loadUser(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) {
    const row = db
      .prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`,
      )
      .get(hashToken(token), now()) as UserRow | undefined;
    if (row) req.user = row;
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in to continue'));
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in to continue'));
  if (req.user.role !== 'admin') return next(new HttpError(403, 'FORBIDDEN', 'Admin access required'));
  next();
}

/** Rejects state-changing requests that come from a foreign Origin (CSRF defence on top of SameSite cookies). */
export function originGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.path.startsWith('/api/billing/webhook')) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  const allowed = new Set([...config.allowedOrigins, config.appUrl, `${req.protocol}://${req.get('host')}`]);
  if (!allowed.has(origin.replace(/\/$/, ''))) {
    return next(new HttpError(403, 'BAD_ORIGIN', 'Request origin not allowed'));
  }
  next();
}

export function publicUser(u: UserRow) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    avatarUrl: u.avatar_url,
    role: u.role,
    locale: u.locale,
    createdAt: u.created_at,
  };
}
