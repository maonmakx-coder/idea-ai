import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db, now } from '../db.js';
import { notFound } from '../errors.js';
import { parse } from '../validate.js';

export const projectsRouter = Router();

export const PROJECT_TYPES = ['website', 'design', 'video', 'office', 'windows', 'code'] as const;

interface ProjectRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  data: string;
  thumbnail: string | null;
  published_slug: string | null;
  created_at: number;
  updated_at: number;
}

export const toProject = (p: ProjectRow & { subtype?: string | null }, withData = true) => ({
  id: p.id,
  type: p.type,
  /** Variant of a type, e.g. "ai-video" for projects of the AI Video Generator (type "video"). */
  subtype: p.subtype ?? (p.type === 'video' && withData ? ((JSON.parse(p.data) as { kind?: string })?.kind ?? null) : null),
  title: p.title,
  thumbnail: p.thumbnail,
  publishedSlug: p.published_slug,
  createdAt: p.created_at,
  updatedAt: p.updated_at,
  ...(withData ? { data: JSON.parse(p.data) } : {}),
});

/** List columns: everything but the (possibly large) data, plus the subtype. */
export const LIST_COLUMNS = `id, user_id, type, title, '' AS data, thumbnail, published_slug, created_at, updated_at,
  CASE WHEN type = 'video' THEN json_extract(data, '$.kind') END AS subtype`;

export function getOwnedProject(userId: string, id: string): ProjectRow {
  const p = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, userId) as ProjectRow | undefined;
  if (!p) throw notFound('Project not found');
  return p;
}

export function saveProject(userId: string, type: string, title: string, data: unknown, id?: string) {
  const json = JSON.stringify(data);
  const t = now();
  if (id) {
    const existing = getOwnedProject(userId, id);
    db.prepare('INSERT INTO project_history (project_id, data, note, created_at) VALUES (?,?,?,?)').run(
      id,
      existing.data,
      'auto',
      t,
    );
    db.prepare(
      `DELETE FROM project_history WHERE project_id = ? AND id NOT IN
       (SELECT id FROM project_history WHERE project_id = ? ORDER BY id DESC LIMIT 20)`,
    ).run(id, id);
    db.prepare('UPDATE projects SET title = ?, data = ?, updated_at = ? WHERE id = ?').run(title, json, t, id);
    return getOwnedProject(userId, id);
  }
  const newId = crypto.randomUUID();
  db.prepare(
    'INSERT INTO projects (id, user_id, type, title, data, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
  ).run(newId, userId, type, title, json, t, t);
  return getOwnedProject(userId, newId);
}

const MAX_BYTES = 8 * 1024 * 1024;

projectsRouter.get('/', (req, res) => {
  const q = parse(
    z.object({ type: z.enum(PROJECT_TYPES).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
    req.query,
  );
  const rows = (
    q.type
      ? db.prepare(`SELECT ${LIST_COLUMNS} FROM projects WHERE user_id = ? AND type = ? ORDER BY updated_at DESC LIMIT ?`).all(req.user!.id, q.type, q.limit)
      : db.prepare(`SELECT ${LIST_COLUMNS} FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`).all(req.user!.id, q.limit)
  ) as (ProjectRow & { subtype: string | null })[];
  res.json({ projects: rows.map((r) => toProject(r, false)) });
});

projectsRouter.get('/:id', (req, res) => {
  res.json({ project: toProject(getOwnedProject(req.user!.id, req.params.id)) });
});

projectsRouter.get('/:id/history', (req, res) => {
  getOwnedProject(req.user!.id, req.params.id);
  const rows = db
    .prepare('SELECT id, note, created_at FROM project_history WHERE project_id = ? ORDER BY id DESC')
    .all(req.params.id);
  res.json({ history: rows });
});

projectsRouter.post('/:id/history/:hid/restore', (req, res) => {
  const p = getOwnedProject(req.user!.id, req.params.id);
  const h = db
    .prepare('SELECT data FROM project_history WHERE id = ? AND project_id = ?')
    .get(Number(req.params.hid), p.id) as { data: string } | undefined;
  if (!h) throw notFound('Version not found');
  const saved = saveProject(req.user!.id, p.type, p.title, JSON.parse(h.data), p.id);
  res.json({ project: toProject(saved) });
});

const body = z.object({
  type: z.enum(PROJECT_TYPES),
  title: z.string().trim().min(1).max(120),
  data: z.unknown(),
  thumbnail: z.string().max(400_000).nullable().optional(),
});

projectsRouter.post('/', (req, res) => {
  const b = parse(body, req.body);
  if (JSON.stringify(b.data ?? {}).length > MAX_BYTES) throw notFound('Project too large');
  const p = saveProject(req.user!.id, b.type, b.title, b.data ?? {});
  if (b.thumbnail !== undefined) db.prepare('UPDATE projects SET thumbnail = ? WHERE id = ?').run(b.thumbnail, p.id);
  res.status(201).json({ project: toProject(getOwnedProject(req.user!.id, p.id)) });
});

projectsRouter.put('/:id', (req, res) => {
  const b = parse(body.partial({ type: true }), req.body);
  const existing = getOwnedProject(req.user!.id, req.params.id);
  const data = b.data === undefined ? JSON.parse(existing.data) : b.data;
  if (JSON.stringify(data).length > MAX_BYTES) throw notFound('Project too large');
  saveProject(req.user!.id, existing.type, b.title ?? existing.title, data, existing.id);
  if (b.thumbnail !== undefined) db.prepare('UPDATE projects SET thumbnail = ? WHERE id = ?').run(b.thumbnail, existing.id);
  res.json({ project: toProject(getOwnedProject(req.user!.id, existing.id)) });
});

projectsRouter.delete('/:id', async (req, res) => {
  const p = getOwnedProject(req.user!.id, req.params.id);
  if (p.type === 'video') {
    // AI videos: stop a render in progress and remove the generated scene files (the finished videos stay in the gallery).
    const { discardVideoProject } = await import('../services/videogen.js');
    discardVideoProject(req.user!.id, p.id, p.data);
  }
  db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});
