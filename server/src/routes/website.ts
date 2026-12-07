import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { parse } from '../validate.js';
import { runAiOperation } from '../services/quota.js';
import { isPremium } from '../services/subscription.js';
import { generateSite, refineSite } from '../services/sitegen.js';
import { cleanFiles, filesSchema, mergeFiles, type ProjectFile } from '../services/sitefiles.js';
import { getOwnedProject, saveProject, toProject } from './projects.js';

export const websiteRouter = Router();

websiteRouter.post('/generate', async (req, res) => {
  const b = parse(
    z.object({
      prompt: z.string().trim().min(5).max(8000),
      kind: z.enum(['website', 'landing', 'store']).default('website'),
      framework: z.enum(['html', 'react']).default('html'),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const out = await runAiOperation(req, res, { tool: 'website', action: `generate:${b.kind}` }, (signal) => generateSite(req.user!.id, b, signal));
  res.json(out);
});

websiteRouter.post('/:id/refine', async (req, res) => {
  const b = parse(
    z.object({ instruction: z.string().trim().min(2).max(8000), lang: z.enum(['ar', 'en']).default('ar'), files: filesSchema.optional() }),
    req.body,
  );
  getOwnedProject(req.user!.id, req.params.id);
  const out = await runAiOperation(req, res, { tool: 'website', action: 'refine' }, (signal) => refineSite(req.user!.id, req.params.id, b, signal));
  res.json(out);
});

/**
 * Publishes static output (the client sends the built files: HTML sites as-is, React sites
 * pre-bundled by the in-browser builder). Served from /sites/<slug>/ in a sandboxed origin.
 */
websiteRouter.post('/:id/publish', (req, res) => {
  const b = parse(z.object({ files: filesSchema.min(1), slug: z.string().regex(/^[a-z0-9-]{3,40}$/).optional() }), req.body);
  const p = getOwnedProject(req.user!.id, req.params.id);
  if (!isPremium(req.user!.id)) {
    throw new HttpError(402, 'PREMIUM_REQUIRED', 'Publishing websites with a public URL requires an active IDEA AI subscription.');
  }
  if (!b.files.some((f) => f.path === 'index.html')) throw new HttpError(400, 'BAD_REQUEST', 'index.html is required');
  let slug = p.published_slug ?? b.slug ?? `${p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'site'}-${crypto.randomBytes(3).toString('hex')}`;
  if (b.slug && b.slug !== p.published_slug) {
    const taken = db.prepare('SELECT id FROM projects WHERE published_slug = ? AND id != ?').get(b.slug, p.id);
    if (taken) throw new HttpError(409, 'SLUG_TAKEN', 'This address is already in use');
    slug = b.slug;
  }
  const data = JSON.parse(p.data);
  data.published = { files: b.files, at: Date.now() };
  db.prepare('UPDATE projects SET data = ?, published_slug = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), slug, Date.now(), p.id);
  res.json({ url: `${config.publicSiteBaseUrl}/sites/${slug}/`, slug });
});

websiteRouter.post('/:id/unpublish', (req, res) => {
  const p = getOwnedProject(req.user!.id, req.params.id);
  db.prepare('UPDATE projects SET published_slug = NULL WHERE id = ?').run(p.id);
  res.json({ ok: true });
});
