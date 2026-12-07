import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';
import { createSession, destroySession, publicUser, requireAuth, type UserRow } from '../middleware/auth.js';
import { parse } from '../validate.js';

export const authRouter = Router();

const roleFor = (email: string) => (config.adminEmails.includes(email.toLowerCase()) ? 'admin' : 'user');

authRouter.post('/register', async (req, res) => {
  const body = parse(
    z.object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().toLowerCase().email().max(200),
      password: z.string().min(8).max(200),
      locale: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(body.email);
  if (exists) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
  const id = crypto.randomUUID();
  const hash = await bcrypt.hash(body.password, 12);
  db.prepare(
    'INSERT INTO users (id, email, name, password_hash, role, locale, created_at) VALUES (?,?,?,?,?,?,?)',
  ).run(id, body.email, body.name, hash, roleFor(body.email), body.locale, now());
  createSession(res, id, req.get('user-agent'));
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
  res.status(201).json({ user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const body = parse(
    z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) }),
    req.body,
  );
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(body.email) as UserRow | undefined;
  // Constant-ish time: always run a bcrypt compare.
  const ok = await bcrypt.compare(body.password, user?.password_hash ?? '$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali');
  if (!user || !user.password_hash || !ok) throw new HttpError(401, 'BAD_CREDENTIALS', 'Incorrect email or password');
  if (user.disabled) throw new HttpError(403, 'DISABLED', 'This account has been disabled');
  createSession(res, user.id, req.get('user-agent'));
  res.json({ user: publicUser(user) });
});

/** Google sign-in via Firebase Authentication: the client sends a Firebase ID token, verified server-side. */
authRouter.post('/google', async (req, res) => {
  if (!config.firebase.enabled) {
    throw new NotConfiguredError('Google sign-in', 'set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY');
  }
  const { idToken } = parse(z.object({ idToken: z.string().min(20) }), req.body);
  const { getFirebaseAuth } = await import('../services/firebase.js');
  let decoded;
  try {
    decoded = await getFirebaseAuth().verifyIdToken(idToken, true);
  } catch {
    throw new HttpError(401, 'BAD_TOKEN', 'Google sign-in could not be verified');
  }
  if (!decoded.email || !decoded.email_verified) {
    throw new HttpError(401, 'EMAIL_UNVERIFIED', 'Your Google account email must be verified');
  }
  const email = decoded.email.toLowerCase();
  let user = db.prepare('SELECT * FROM users WHERE google_uid = ? OR email = ?').get(decoded.uid, email) as
    | UserRow
    | undefined;
  if (!user) {
    const id = crypto.randomUUID();
    db.prepare(
      'INSERT INTO users (id, email, name, google_uid, avatar_url, role, created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(id, email, decoded.name ?? email.split('@')[0], decoded.uid, decoded.picture ?? null, roleFor(email), now());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
  } else if (!user.google_uid) {
    db.prepare('UPDATE users SET google_uid = ?, avatar_url = COALESCE(avatar_url, ?) WHERE id = ?').run(
      decoded.uid,
      decoded.picture ?? null,
      user.id,
    );
  }
  if (user.disabled) throw new HttpError(403, 'DISABLED', 'This account has been disabled');
  createSession(res, user.id, req.get('user-agent'));
  res.json({ user: publicUser(user) });
});

authRouter.post('/logout', (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

authRouter.get('/me', (req, res) => {
  res.json({ user: req.user ? publicUser(req.user) : null });
});

authRouter.patch('/me', requireAuth, (req, res) => {
  const body = parse(
    z.object({ name: z.string().trim().min(2).max(80).optional(), locale: z.enum(['ar', 'en']).optional() }),
    req.body,
  );
  db.prepare('UPDATE users SET name = COALESCE(?, name), locale = COALESCE(?, locale) WHERE id = ?').run(
    body.name ?? null,
    body.locale ?? null,
    req.user!.id,
  );
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as UserRow;
  res.json({ user: publicUser(user) });
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const body = parse(z.object({ current: z.string().optional(), next: z.string().min(8).max(200) }), req.body);
  const u = req.user!;
  if (u.password_hash && !(await bcrypt.compare(body.current ?? '', u.password_hash))) {
    throw new HttpError(401, 'BAD_CREDENTIALS', 'Current password is incorrect');
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(body.next, 12), u.id);
  // Sign out every other device.
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  createSession(res, u.id, req.get('user-agent'));
  res.json({ ok: true });
});
