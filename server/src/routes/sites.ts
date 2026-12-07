import { Router } from 'express';
import path from 'node:path';
import { db } from '../db.js';

/** Public hosting for published websites. Content is user-generated, so it is sandboxed (opaque origin). */
export const sitesRouter = Router();

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

sitesRouter.get('/:slug/{*rest}', (req, res) => {
  const row = db.prepare('SELECT data FROM projects WHERE published_slug = ?').get(req.params.slug) as { data: string } | undefined;
  const files = row ? (JSON.parse(row.data).published?.files as { path: string; content: string }[] | undefined) : undefined;
  if (!files) return res.status(404).type('text/plain').send('Site not found');
  const rest = (req.params as { rest?: string[] }).rest;
  let p = (Array.isArray(rest) ? rest.join('/') : '') || 'index.html';
  if (p.endsWith('/')) p += 'index.html';
  let f = files.find((x) => x.path === p) ?? files.find((x) => x.path === `${p}/index.html`) ?? files.find((x) => x.path === `${p}.html`);
  if (!f) f = files.find((x) => x.path === '404.html');
  if (!f) return res.status(404).type('text/plain').send('Page not found');
  res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=60');
  res.type(TYPES[path.extname(f.path).toLowerCase()] ?? 'text/plain; charset=utf-8').send(f.content);
});

sitesRouter.get('/:slug', (req, res) => res.redirect(301, `/sites/${encodeURIComponent(req.params.slug)}/`));
