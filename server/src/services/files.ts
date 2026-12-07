import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { badRequest, notFound } from '../errors.js';

export interface FileRow {
  id: string;
  user_id: string;
  original_name: string;
  mime: string;
  size: number;
  storage_path: string;
  kind: string;
  created_at: number;
}

const ALLOWED: Record<string, RegExp> = {
  image: /^image\/(png|jpe?g|webp|gif|svg\+xml)$/,
  video: /^video\/(mp4|webm|quicktime|x-matroska|x-msvideo)$/,
  audio: /^audio\/(mpeg|mp3|wav|x-wav|ogg|webm|mp4|aac|x-m4a)$/,
  document:
    /^(application\/(pdf|msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-excel|json|rtf)|text\/(plain|csv|markdown|html))$/,
};
const CODE_EXT = /\.(html?|css|m?js|jsx|tsx?|py|cs|sql|json|md|txt|xml|ya?ml|csproj|sln|sh|bat|ps1|ini|toml)$/i;

export function classify(mime: string, name: string): string | null {
  for (const [kind, re] of Object.entries(ALLOWED)) if (re.test(mime)) return kind;
  if (CODE_EXT.test(name)) return 'code';
  if (/\.(xlsx|xls|csv|docx|pdf|pptx)$/i.test(name)) return 'document';
  return null;
}

const MAX = { image: 20, video: 500, audio: 100, document: 50, code: 5 } as Record<string, number>;

export const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const dir = path.join(config.uploadsDir, 'tmp');
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: 500 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (!classify(file.mimetype, file.originalname)) {
      return cb(badRequest(`Unsupported file type: ${file.originalname}`));
    }
    cb(null, true);
  },
});

function userDir(userId: string) {
  const dir = path.join(config.uploadsDir, userId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(name: string) {
  return path.basename(name).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || 'file';
}

/** Moves a multer temp upload into the user's private storage and records it. */
export function storeUpload(userId: string, f: Express.Multer.File): FileRow {
  const kind = classify(f.mimetype, f.originalname)!;
  if (f.size > (MAX[kind] ?? 20) * 1024 * 1024) {
    fs.rmSync(f.path, { force: true });
    throw badRequest(`${f.originalname} exceeds the ${MAX[kind]}MB limit for ${kind} files`);
  }
  const id = crypto.randomUUID();
  const dest = path.join(userDir(userId), id);
  fs.renameSync(f.path, dest);
  const row: FileRow = {
    id,
    user_id: userId,
    original_name: safeName(Buffer.from(f.originalname, 'latin1').toString('utf8')),
    mime: f.mimetype,
    size: f.size,
    storage_path: dest,
    kind,
    created_at: now(),
  };
  insert(row);
  return row;
}

export function storeBuffer(userId: string, buf: Buffer, name: string, mime: string, kind?: string): FileRow {
  const id = crypto.randomUUID();
  const dest = path.join(userDir(userId), id);
  fs.writeFileSync(dest, buf);
  const row: FileRow = {
    id,
    user_id: userId,
    original_name: safeName(name),
    mime,
    size: buf.length,
    storage_path: dest,
    kind: kind ?? classify(mime, name) ?? 'other',
    created_at: now(),
  };
  insert(row);
  return row;
}

export function storePath(userId: string, srcPath: string, name: string, mime: string, kind: string): FileRow {
  const id = crypto.randomUUID();
  const dest = path.join(userDir(userId), id);
  try {
    fs.renameSync(srcPath, dest);
  } catch (e) {
    // Temp files may live on another filesystem than DATA_DIR (e.g. a Docker volume): copy instead.
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    fs.copyFileSync(srcPath, dest);
    fs.rmSync(srcPath, { force: true });
  }
  const row: FileRow = {
    id,
    user_id: userId,
    original_name: safeName(name),
    mime,
    size: fs.statSync(dest).size,
    storage_path: dest,
    kind,
    created_at: now(),
  };
  insert(row);
  return row;
}

function insert(r: FileRow) {
  db.prepare(
    `INSERT INTO files (id, user_id, original_name, mime, size, storage_path, kind, created_at) VALUES (?,?,?,?,?,?,?,?)`,
  ).run(r.id, r.user_id, r.original_name, r.mime, r.size, r.storage_path, r.kind, r.created_at);
}

/** Returns a file only if it belongs to the user (per-user permission check). */
export function getUserFile(userId: string, id: string): FileRow {
  const row = db.prepare('SELECT * FROM files WHERE id = ? AND user_id = ?').get(id, userId) as FileRow | undefined;
  if (!row || !fs.existsSync(row.storage_path)) throw notFound('File not found');
  return row;
}

export const publicFile = (f: FileRow) => ({
  id: f.id,
  name: f.original_name,
  mime: f.mime,
  size: f.size,
  kind: f.kind,
  url: `/api/files/${f.id}`,
  createdAt: f.created_at,
});
