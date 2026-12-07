import { Router } from 'express';
import { db } from '../db.js';
import { getUsage } from '../services/quota.js';
import { activeSubscription, latestSubscription } from '../services/subscription.js';

export const accountRouter = Router();

accountRouter.get('/usage', (req, res) => {
  res.json({ usage: getUsage(req.user!.id) });
});

accountRouter.get('/usage/history', (req, res) => {
  const rows = db
    .prepare(
      `SELECT id, tool, action, status, plan, created_at, finished_at FROM ai_operations
       WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`,
    )
    .all(req.user!.id);
  res.json({ operations: rows });
});

accountRouter.get('/subscription', (req, res) => {
  const active = activeSubscription(req.user!.id);
  const latest = latestSubscription(req.user!.id);
  res.json({ active: Boolean(active), subscription: active ?? latest ?? null });
});

accountRouter.get('/notifications', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(req.user!.id);
  const unread = (
    db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0').get(req.user!.id) as { n: number }
  ).n;
  res.json({ notifications: rows, unread });
});

accountRouter.post('/notifications/read', (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
});

accountRouter.get('/dashboard', (req, res) => {
  const uid = req.user!.id;
  const projects = db
    .prepare(
      `SELECT id, type, title, thumbnail, updated_at, CASE WHEN type = 'video' THEN json_extract(data, '$.kind') END AS subtype
       FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT 8`,
    )
    .all(uid);
  const counts = db.prepare('SELECT type, COUNT(*) AS n FROM projects WHERE user_id = ? GROUP BY type').all(uid);
  const chats = db
    .prepare('SELECT id, title, updated_at FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 5')
    .all(uid);
  res.json({ usage: getUsage(uid), projects, counts, chats });
});
