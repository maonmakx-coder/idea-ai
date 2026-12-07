import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { parse } from '../validate.js';
import { stripe, syncSubscription } from '../services/stripe.js';
import { getUsage } from '../services/quota.js';
import { config } from '../config.js';

export const adminRouter = Router();

adminRouter.get('/stats', (_req, res) => {
  const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T;
  const t = now();
  const users = one<{ n: number }>('SELECT COUNT(*) AS n FROM users').n;
  const newUsers30 = one<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE created_at > ?', t - 30 * 86400_000).n;
  const activeSubs = db
    .prepare(`SELECT plan, COUNT(*) AS n FROM subscriptions WHERE status IN ('active','trialing') AND (current_period_end IS NULL OR current_period_end > ?) GROUP BY plan`)
    .all(t) as { plan: string; n: number }[];
  const monthly = activeSubs.find((s) => s.plan === 'monthly')?.n ?? 0;
  const yearly = activeSubs.find((s) => s.plan === 'yearly')?.n ?? 0;
  const revenue = db
    .prepare(`SELECT currency, SUM(amount - amount_refunded) AS net, SUM(amount_refunded) AS refunded, COUNT(*) AS n FROM payments WHERE status IN ('paid','refunded') GROUP BY currency`)
    .all();
  const revenueByMonth = db
    .prepare(
      `SELECT strftime('%Y-%m', created_at / 1000, 'unixepoch') AS month, currency, SUM(amount - amount_refunded) AS net
       FROM payments WHERE status IN ('paid','refunded') AND created_at > ? GROUP BY month, currency ORDER BY month`,
    )
    .all(t - 365 * 86400_000);
  const ops = db
    .prepare(`SELECT tool, COUNT(*) AS n FROM ai_operations WHERE status = 'completed' AND created_at > ? GROUP BY tool`)
    .all(t - 30 * 86400_000);
  const failedPayments = one<{ n: number }>(`SELECT COUNT(*) AS n FROM payments WHERE status = 'failed' AND created_at > ?`, t - 30 * 86400_000).n;
  res.json({
    users,
    newUsers30,
    activeSubscriptions: { monthly, yearly, total: monthly + yearly },
    mrrUsd: monthly * 10 + yearly * (125 / 12),
    revenue,
    revenueByMonth,
    opsLast30: ops,
    failedPayments30: failedPayments,
    stripe: { enabled: config.stripe.enabled, testMode: config.stripe.testMode },
  });
});

adminRouter.get('/users', (req, res) => {
  const q = parse(z.object({ q: z.string().max(100).default(''), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }), req.query);
  const like = `%${q.q}%`;
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.disabled, u.created_at, u.stripe_customer_id,
        (SELECT status FROM subscriptions s WHERE s.user_id = u.id ORDER BY updated_at DESC LIMIT 1) AS sub_status,
        (SELECT plan FROM subscriptions s WHERE s.user_id = u.id ORDER BY updated_at DESC LIMIT 1) AS sub_plan,
        (SELECT COUNT(*) FROM projects p WHERE p.user_id = u.id) AS projects
       FROM users u WHERE u.email LIKE ? OR u.name LIKE ? ORDER BY u.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(like, like, q.limit, q.offset);
  const total = (db.prepare('SELECT COUNT(*) AS n FROM users WHERE email LIKE ? OR name LIKE ?').get(like, like) as { n: number }).n;
  res.json({ users: rows, total });
});

adminRouter.get('/users/:id', (req, res) => {
  const u = db.prepare('SELECT id, email, name, role, disabled, created_at, stripe_customer_id FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw notFound('User not found');
  res.json({
    user: u,
    usage: getUsage(req.params.id),
    subscriptions: db.prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY updated_at DESC').all(req.params.id),
    payments: db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC').all(req.params.id),
  });
});

adminRouter.patch('/users/:id', (req, res) => {
  const b = parse(z.object({ role: z.enum(['user', 'admin']).optional(), disabled: z.boolean().optional() }), req.body);
  if (req.params.id === req.user!.id && (b.role === 'user' || b.disabled)) throw new HttpError(400, 'SELF', 'You cannot demote or disable yourself');
  db.prepare('UPDATE users SET role = COALESCE(?, role), disabled = COALESCE(?, disabled) WHERE id = ?').run(b.role ?? null, b.disabled === undefined ? null : Number(b.disabled), req.params.id);
  if (b.disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
  res.json({ ok: true });
});

adminRouter.post('/users/:id/reset-quota', (req, res) => {
  db.prepare('UPDATE usage_quota SET used = 0, window_start = NULL WHERE user_id = ?').run(req.params.id);
  res.json({ usage: getUsage(req.params.id) });
});

adminRouter.get('/subscriptions', (_req, res) => {
  const rows = db
    .prepare(`SELECT s.*, u.email, u.name FROM subscriptions s JOIN users u ON u.id = s.user_id ORDER BY s.updated_at DESC LIMIT 500`)
    .all();
  res.json({ subscriptions: rows });
});

adminRouter.post('/subscriptions/:id/cancel', async (req, res) => {
  const b = parse(z.object({ immediately: z.boolean().default(false) }), req.body ?? {});
  if (b.immediately) await stripe().subscriptions.cancel(req.params.id);
  else await stripe().subscriptions.update(req.params.id, { cancel_at_period_end: true });
  await syncSubscription(req.params.id);
  res.json({ ok: true });
});

adminRouter.post('/subscriptions/:id/sync', async (req, res) => {
  await syncSubscription(req.params.id);
  res.json({ ok: true });
});

adminRouter.get('/payments', (req, res) => {
  const q = parse(z.object({ status: z.enum(['pending', 'paid', 'failed', 'refunded']).optional() }), req.query);
  const rows = q.status
    ? db.prepare(`SELECT p.*, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE p.status = ? ORDER BY p.created_at DESC LIMIT 500`).all(q.status)
    : db.prepare(`SELECT p.*, u.email FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 500`).all();
  res.json({ payments: rows });
});

adminRouter.post('/payments/:id/refund', async (req, res) => {
  const b = parse(z.object({ amount: z.number().int().positive().optional(), reason: z.enum(['requested_by_customer', 'duplicate', 'fraudulent']).default('requested_by_customer') }), req.body ?? {});
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id) as { payment_intent_id: string | null; charge_id: string | null; status: string; amount: number; amount_refunded: number } | undefined;
  if (!p) throw notFound('Payment not found');
  if (p.status !== 'paid') throw new HttpError(400, 'NOT_REFUNDABLE', 'Only paid payments can be refunded');
  if (!p.payment_intent_id && !p.charge_id) throw new HttpError(400, 'NO_PAYMENT', 'This invoice has no captured payment to refund');
  const refund = await stripe().refunds.create({
    ...(p.payment_intent_id ? { payment_intent: p.payment_intent_id } : { charge: p.charge_id! }),
    ...(b.amount ? { amount: b.amount } : {}),
    reason: b.reason,
  });
  const refunded = p.amount_refunded + refund.amount;
  db.prepare('UPDATE payments SET amount_refunded = ?, status = ?, updated_at = ? WHERE id = ?').run(refunded, refunded >= p.amount ? 'refunded' : 'paid', now(), req.params.id);
  res.json({ refund: { id: refund.id, status: refund.status, amount: refund.amount } });
});
