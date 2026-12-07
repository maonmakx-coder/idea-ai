import { HttpError } from '../errors.js';
import { generateJSON, langInstruction, S } from '../ai/claude.js';
import { cleanFiles, mergeFiles, type ProjectFile } from './sitefiles.js';
import { getOwnedProject, saveProject, toProject } from '../routes/projects.js';

/** Website generation / refinement shared by the Website Builder routes and the chat assistant's tools. */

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

export const SITE_SYSTEM = `You are IDEA AI's senior web engineer and designer. You build complete, production-quality, responsive websites.
Rules:
- Output every file in full. No placeholders like "..." or "rest of code".
- Modern, polished design: clear hierarchy, generous spacing, accessible colour contrast, semantic HTML, mobile-first responsive CSS (flex/grid, media queries), subtle animations.
- Images: use https://picsum.photos/seed/<keyword>/<w>/<h> URLs or inline SVG/CSS art. No other external assets except Google Fonts.
- Forms must validate input client-side. Stores need product grid, product details, cart (localStorage), and a checkout form UI (state that real payments need a payment provider).
- Multi-page sites: each page links to the others with relative links and shares the same header/footer and navigation.`;

export const FRAMEWORK_RULES = {
  html: `Framework: static HTML/CSS/JavaScript. Files: index.html plus one .html file per extra page, css/styles.css, js/main.js. No build step.`,
  react: `Framework: React 18 + Vite. Files: index.html (with <div id="root"> and <script type="module" src="/src/main.jsx">), package.json (react, react-dom, vite, @vitejs/plugin-react), vite.config.js, src/main.jsx, src/App.jsx, src/styles.css, src/components/*.jsx, src/pages/*.jsx.
Use only "react" and "react-dom/client" as external imports (no router library: implement page switching with useState + hash links). Import CSS with import './styles.css'. Use relative imports with explicit .jsx extensions.`,
};

export const KIND_HINT = {
  website: 'A complete multi-page website (at least Home, About, Services/Features, Contact).',
  landing: 'A high-converting single landing page: hero, benefits, features, social proof, pricing, FAQ, CTA, footer.',
  store: 'An online store: home, products listing with filters, product details, cart and checkout pages.',
};

export interface SiteRequest {
  prompt: string;
  kind: 'website' | 'landing' | 'store';
  framework: 'html' | 'react';
  lang: 'ar' | 'en';
}

export async function generateSite(userId: string, b: SiteRequest, signal: AbortSignal) {
  const result = await generateJSON<{ title: string; summary: string; files: ProjectFile[] }>({
    system: `${SITE_SYSTEM}\n${FRAMEWORK_RULES[b.framework]}\n${langInstruction(b.lang)}`,
    messages: [{ role: 'user', content: `${KIND_HINT[b.kind]}\n\nUser request:\n${b.prompt}` }],
    schema: GEN_SCHEMA,
    signal,
  });
  const files = cleanFiles(result.files);
  if (!files.some((f) => f.path === 'index.html')) throw new HttpError(502, 'AI_INCOMPLETE', 'Generated site had no index.html; please retry.');
  const project = saveProject(userId, 'website', result.title.slice(0, 120) || 'Website', {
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
  return { project: toProject(project), summary: result.summary };
}

export async function refineSite(
  userId: string,
  projectId: string,
  b: { instruction: string; lang: 'ar' | 'en'; files?: ProjectFile[] },
  signal: AbortSignal,
) {
  const p = getOwnedProject(userId, projectId);
  const data = JSON.parse(p.data) as { framework: 'html' | 'react'; files: ProjectFile[]; chat?: { role: string; content: string }[] };
  const files = b.files ?? data.files;
  const listing = files.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join('\n');
  const result = await generateJSON<{ summary: string; changedFiles: ProjectFile[]; deletedPaths: string[] }>({
    system: `${SITE_SYSTEM}\n${FRAMEWORK_RULES[data.framework ?? 'html']}\n${langInstruction(b.lang)}\nYou are editing an existing project. Return only files you changed or added (each in full) and paths to delete.`,
    messages: [{ role: 'user', content: `Current project files:\n${listing}\n\nRequested change:\n${b.instruction}` }],
    schema: EDIT_SCHEMA,
    signal,
  });
  const merged = mergeFiles(files, result.changedFiles, result.deletedPaths);
  const chat = [...(data.chat ?? []), { role: 'user', content: b.instruction }, { role: 'assistant', content: result.summary }].slice(-50);
  const saved = saveProject(userId, 'website', p.title, { ...data, files: merged, chat }, p.id);
  return { project: toProject(saved), summary: result.summary, changed: result.changedFiles.map((f) => f.path) };
}
