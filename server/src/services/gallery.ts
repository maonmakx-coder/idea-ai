import crypto from 'node:crypto';
import fs from 'node:fs';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { notFound } from '../errors.js';
import { publicFile, storePath, type FileRow } from './files.js';
import { runFfmpeg, tmpFile } from './ffmpeg.js';

/** The user's gallery / works history: every image, video and design the AI tools produce. */

export type MediaKind = 'image' | 'video' | 'audio' | 'logo' | 'design';
export interface MediaMeta {
  style?: string;
  aspect?: string;
  size?: string;
  width?: number;
  height?: number;
  quality?: string;
  model?: string;
  provider?: string;
  parentId?: string;
  batchId?: string;
  action?: string;
  duration?: number;
  scenes?: number;
  [k: string]: unknown;
}

interface MediaRow {
  id: string;
  user_id: string;
  file_id: string;
  thumb_file_id: string | null;
  kind: string;
  source: string;
  prompt: string | null;
  meta: string | null;
  favorite: number;
  created_at: number;
}
type Joined = MediaRow & { f_name: string; f_mime: string; f_size: number; f_kind: string; f_created: number; f_path: string };

const SELECT = `SELECT m.*, f.original_name AS f_name, f.mime AS f_mime, f.size AS f_size, f.kind AS f_kind, f.created_at AS f_created, f.storage_path AS f_path
  FROM media m JOIN files f ON f.id = m.file_id`;

function toPublic(r: Joined) {
  return {
    id: r.id,
    kind: r.kind as MediaKind,
    source: r.source,
    prompt: r.prompt,
    meta: (r.meta ? JSON.parse(r.meta) : {}) as MediaMeta,
    favorite: Boolean(r.favorite),
    createdAt: r.created_at,
    file: { id: r.file_id, name: r.f_name, mime: r.f_mime, size: r.f_size, kind: r.f_kind, url: `/api/files/${r.file_id}`, createdAt: r.f_created },
    thumbUrl: r.thumb_file_id ? `/api/files/${r.thumb_file_id}` : r.kind === 'image' || r.kind === 'logo' || r.kind === 'design' ? `/api/files/${r.file_id}` : null,
  };
}
export type MediaItem = ReturnType<typeof toPublic>;

/** Creates a small WebP (or JPEG) preview so the gallery stays fast; silently skipped without ffmpeg. */
async function makeThumb(userId: string, file: FileRow, kind: MediaKind): Promise<string | null> {
  if (!config.tools.ffmpeg) return null;
  const isVideo = kind === 'video';
  for (const ext of ['.webp', '.jpg']) {
    const out = tmpFile(ext);
    try {
      const args = [
        ...(isVideo ? ['-ss', '0.5'] : []),
        '-i', file.storage_path,
        '-vf', "scale='min(560,iw)':-2",
        '-frames:v', '1',
        ...(ext === '.webp' ? ['-c:v', 'libwebp', '-quality', '78'] : ['-q:v', '5']),
        out,
      ];
      await runFfmpeg(args, { timeoutMs: 30_000 });
      if (!fs.existsSync(out) || fs.statSync(out).size === 0) throw new Error('no output');
      const row = storePath(userId, out, `thumb-${file.original_name.replace(/\.[^.]+$/, '')}${ext}`, ext === '.webp' ? 'image/webp' : 'image/jpeg', 'thumb');
      return row.id;
    } catch {
      fs.rmSync(out, { force: true });
    }
  }
  return null;
}

export async function addMedia(
  userId: string,
  file: FileRow,
  opts: { kind: MediaKind; source: string; prompt?: string | null; meta?: MediaMeta; thumb?: boolean },
): Promise<MediaItem> {
  const id = crypto.randomUUID();
  const thumbId = opts.thumb === false ? null : await makeThumb(userId, file, opts.kind);
  db.prepare(
    `INSERT INTO media (id, user_id, file_id, thumb_file_id, kind, source, prompt, meta, favorite, created_at) VALUES (?,?,?,?,?,?,?,?,0,?)`,
  ).run(id, userId, file.id, thumbId, opts.kind, opts.source.slice(0, 40), opts.prompt?.slice(0, 4000) ?? null, JSON.stringify(opts.meta ?? {}), now());
  return getMedia(userId, id);
}

export function getMedia(userId: string, id: string): MediaItem {
  const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.user_id = ?`).get(id, userId) as Joined | undefined;
  if (!row) throw notFound('Item not found');
  return toPublic(row);
}

/** Storage path of a gallery item's file, after an ownership check. */
export function mediaFilePath(userId: string, id: string) {
  const row = db.prepare(`${SELECT} WHERE m.id = ? AND m.user_id = ?`).get(id, userId) as Joined | undefined;
  if (!row || !fs.existsSync(row.f_path)) throw notFound('Item not found');
  return { path: row.f_path, mime: row.f_mime, item: toPublic(row) };
}

export function listMedia(
  userId: string,
  q: { kind?: string; source?: string; favorite?: boolean; search?: string; before?: number; limit?: number },
) {
  const where = ['m.user_id = ?'];
  const args: unknown[] = [userId];
  if (q.kind) {
    where.push('m.kind = ?');
    args.push(q.kind);
  }
  if (q.source) {
    where.push('m.source = ?');
    args.push(q.source);
  }
  if (q.favorite) where.push('m.favorite = 1');
  if (q.search) {
    where.push('m.prompt LIKE ?');
    args.push(`%${q.search.replace(/[%_]/g, '')}%`);
  }
  if (q.before) {
    where.push('m.created_at < ?');
    args.push(q.before);
  }
  const limit = Math.min(100, Math.max(1, q.limit ?? 40));
  const rows = db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT ?`).all(...args, limit + 1) as Joined[];
  const items = rows.slice(0, limit).map(toPublic);
  const counts = db
    .prepare(`SELECT kind, COUNT(*) AS n FROM media WHERE user_id = ? GROUP BY kind`)
    .all(userId) as { kind: string; n: number }[];
  return { items, nextBefore: rows.length > limit ? items[items.length - 1].createdAt : null, counts: Object.fromEntries(counts.map((c) => [c.kind, c.n])) };
}

export function setFavorite(userId: string, id: string, favorite: boolean) {
  const r = db.prepare('UPDATE media SET favorite = ? WHERE id = ? AND user_id = ?').run(favorite ? 1 : 0, id, userId);
  if (!r.changes) throw notFound('Item not found');
  return getMedia(userId, id);
}

/** Deletes a gallery item together with its stored file and thumbnail. */
export function deleteMedia(userId: string, id: string) {
  const row = db.prepare('SELECT file_id, thumb_file_id FROM media WHERE id = ? AND user_id = ?').get(id, userId) as
    | { file_id: string; thumb_file_id: string | null }
    | undefined;
  if (!row) throw notFound('Item not found');
  const files = db
    .prepare('SELECT id, storage_path FROM files WHERE user_id = ? AND id IN (?, ?)')
    .all(userId, row.file_id, row.thumb_file_id ?? '') as { id: string; storage_path: string }[];
  db.transaction(() => {
    db.prepare('DELETE FROM media WHERE id = ?').run(id);
    for (const f of files) db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
  })();
  for (const f of files) fs.rmSync(f.storage_path, { force: true });
}

export const publicMediaFile = publicFile;
