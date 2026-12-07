import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { db } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { parse } from '../validate.js';
import { runAiOperation } from '../services/quota.js';
import { isPremium } from '../services/subscription.js';
import { generateJSON, langInstruction, S } from '../ai/claude.js';
import { cleanFiles, filesSchema, mergeFiles, type ProjectFile } from '../services/sitefiles.js';
import { getOwnedProject, saveProject, toProject } from './projects.js';

export const websiteRouter = Router();

const FILE = S.obj({ path: S.str('relative path, e.g. index.html or src/App.jsx'), content: S.str() });
const GEN_SCHEMA = S.obj({
  title: S.str(),
  summary: S.str('2-3 sentence description of what was built'),
  files: S.arr(FILE),
});
const EDIT_SCHEMA = S.obj({
  summary: S.str('what changed'),
  changedFiles: S.arr(FILE),
  deletedPaths: S.arr(S.str()),
});

const SYSTEM = `You are IDEA AI's senior web engineer and designer. You build complete, production-quality, responsive websites.
Rules:
- Output every file in full. No placeholders like "..." or "rest of code".
- Modern, polished design: clear hierarchy, generous spacing, accessible colour contrast, semantic HTML, mobile-first responsive CSS (flex/grid, media queries), subtle animations.
- Images: use https://picsum.photos/seed/<keyword>/<w>/<h> URLs or inline SVG/CSS art. No other external assets except Google Fonts.
- Forms must validate input client-side. Stores need product grid, product details, cart (localStorage), and a checkout form UI (state that real payments need a payment provider).
- Multi-page sites: each page links to the others with relative links and shares the same header/footer and navigation.`;

const FRAMEWORK_RULES = {
  html: `Framework: static HTML/CSS/JavaScript. Files: index.html plus one .html file per extra page, css/styles.css, js/main.js. No build step.`,
  react: `Framework: React 18 + Vite. Files: index.html (with <div id="root"> and <script type="module" src="/src/main.jsx">), package.json (react, react-dom, vite, @vitejs/plugin-react), vite.config.js, src/main.jsx, src/App.jsx, src/styles.css, src/components/*.jsx, src/pages/*.jsx.
Use only "react" and "react-dom/client" as external imports (no router library: implement page switching with useState + hash links). Import CSS with import './styles.css'. Use relative imports with explicit .jsx extensions.`,
};

const KIND_HINT = {
  website: 'A complete multi-page website (at least Home, About, Services/Features, Contact).',
  landing: 'A high-converting single landing page: hero, benefits, features, social proof, pricing, FAQ, CTA, footer.',
  store: 'An online store: home, products listing with filters, product details, cart and checkout pages.',
};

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
  const result = await runAiOperation(req, res, { tool: 'website', action: `generate:${b.kind}` }, (signal) =>
    generateJSON<{ title: string; summary: string; files: ProjectFile[] }>({
      system: `${SYSTEM}\n${FRAMEWORK_RULES[b.framework]}\n${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `${KIND_HINT[b.kind]}\n\nUser request:\n${b.prompt}` }],
      schema: GEN_SCHEMA,
      signal,
    }),
  );
  const files = cleanFiles(result.files);
  if (!files.some((f) => f.path === 'index.html')) throw new HttpError(502, 'AI_INCOMPLETE', 'Generated site had no index.html; please retry.');
  const project = saveProject(req.user!.id, 'website', result.title.slice(0, 120) || 'Website', {
    framework: b.framework,
    kind: b.kind,
    prompt: b.prompt,
    lang: b.lang,
    files,
    chat: [
      { role: 'user', content: b.prompt },
      { role: 'assistant', content: result.summary },
    ],
  });
  res.json({ project: toProject(project), summary: result.summary });
});

websiteRouter.post('/:id/refine', async (req, res) => {
  const b = parse(
    z.object({ instruction: z.string().trim().min(2).max(8000), lang: z.enum(['ar', 'en']).default('ar'), files: filesSchema.optional() }),
    req.body,
  );
  const p = getOwnedProject(req.user!.id, req.params.id);
  const data = JSON.parse(p.data) as { framework: 'html' | 'react'; files: ProjectFile[]; chat?: { role: string; content: string }[] };
  const files = b.files ?? data.files;
  const listing = files.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join('\n');
  const result = await runAiOperation(req, res, { tool: 'website', action: 'refine' }, (signal) =>
    generateJSON<{ summary: string; changedFiles: ProjectFile[]; deletedPaths: string[] }>({
      system: `${SYSTEM}\n${FRAMEWORK_RULES[data.framework ?? 'html']}\n${langInstruction(b.lang)}\nYou are editing an existing project. Return only files you changed or added (each in full) and paths to delete.`,
      messages: [{ role: 'user', content: `Current project files:\n${listing}\n\nRequested change:\n${b.instruction}` }],
      schema: EDIT_SCHEMA,
      signal,
    }),
  );
  const merged = mergeFiles(files, result.changedFiles, result.deletedPaths);
  const chat = [...(data.chat ?? []), { role: 'user', content: b.instruction }, { role: 'assistant', content: result.summary }].slice(-50);
  const saved = saveProject(req.user!.id, 'website', p.title, { ...data, files: merged, chat }, p.id);
  res.json({ project: toProject(saved), summary: result.summary, changed: result.changedFiles.map((f) => f.path) });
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
