import { Router } from 'express';
import fs from 'node:fs';
import { db } from '../db.js';
import { badRequest } from '../errors.js';
import { getUserFile, publicFile, storeUpload, upload, type FileRow } from '../services/files.js';

export const filesRouter = Router();

filesRouter.post('/', upload.array('files', 10), (req, res) => {
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw badRequest('No files uploaded');
  const stored = files.map((f) => publicFile(storeUpload(req.user!.id, f)));
  res.status(201).json({ files: stored });
});

filesRouter.get('/', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM files WHERE user_id = ? ORDER BY created_at DESC LIMIT 200')
    .all(req.user!.id) as FileRow[];
  res.json({ files: rows.map(publicFile) });
});

filesRouter.get('/:id', (req, res) => {
  const f = getUserFile(req.user!.id, req.params.id);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // SVG/HTML uploads are always downloaded, never rendered inline on our origin.
  const inline = /^(image\/(png|jpe?g|webp|gif)|video\/|audio\/|application\/pdf)/.test(f.mime);
  res.setHeader(
    'Content-Disposition',
    `${inline && req.query.download === undefined ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`,
  );
  res.sendFile(f.storage_path, { acceptRanges: true });
});

filesRouter.delete('/:id', (req, res) => {
  const f = getUserFile(req.user!.id, req.params.id);
  fs.rmSync(f.storage_path, { force: true });
  db.prepare('DELETE FROM files WHERE id = ?').run(f.id);
  res.json({ ok: true });
});
