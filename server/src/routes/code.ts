import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../validate.js';
import { runAiOperation } from '../services/quota.js';
import { generateJSON, generateText, langInstruction, S } from '../ai/claude.js';
import { cleanFiles, filesSchema, type ProjectFile } from '../services/sitefiles.js';

export const codeRouter = Router();

const LANGS = ['html', 'css', 'javascript', 'typescript', 'react', 'node', 'python', 'csharp', 'sql'] as const;
const FILE = S.obj({ path: S.str(), content: S.str() });

const context = (files?: ProjectFile[]) =>
  files?.length ? `Existing workspace files:\n${files.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join('\n')}\n\n` : '';

codeRouter.post('/generate', async (req, res) => {
  const b = parse(
    z.object({ prompt: z.string().trim().min(3).max(10000), language: z.enum(LANGS), files: filesSchema.max(60).optional(), lang: z.enum(['ar', 'en']).default('ar') }),
    req.body,
  );
  const r = await runAiOperation(req, res, { tool: 'code', action: `generate:${b.language}` }, (signal) =>
    generateJSON<{ files: ProjectFile[]; explanation: string }>({
      system: `You are an expert ${b.language} engineer. Write complete, idiomatic, secure, well-commented code. Return every new or changed file in full. For browser code (html/css/javascript/react) make it runnable in a live preview: entry index.html; React uses src/App.jsx + src/main.jsx with imports from "react" and "react-dom/client" only and explicit .jsx extensions. The explanation is Markdown. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `${context(b.files)}Task:\n${b.prompt}` }],
      schema: S.obj({ files: S.arr(FILE), explanation: S.str() }),
      signal,
    }),
  );
  res.json({ files: cleanFiles(r.files), explanation: r.explanation });
});

codeRouter.post('/explain', async (req, res) => {
  const b = parse(z.object({ code: z.string().min(1).max(200_000), language: z.string().max(30), lang: z.enum(['ar', 'en']).default('ar'), level: z.enum(['beginner', 'intermediate', 'expert']).default('intermediate') }), req.body);
  const text = await runAiOperation(req, res, { tool: 'code', action: 'explain' }, (signal) =>
    generateText({
      system: `You are a patient programming teacher. Explain code for a ${b.level} developer: overall purpose, then section-by-section walkthrough, key concepts, potential issues and improvements. Use Markdown; keep code identifiers as-is. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `Language: ${b.language}\n\n\`\`\`\n${b.code}\n\`\`\`` }],
      signal,
      effort: 'low',
    }),
  );
  res.json({ explanation: text });
});

codeRouter.post('/fix', async (req, res) => {
  const b = parse(
    z.object({ code: z.string().min(1).max(200_000), language: z.string().max(30), error: z.string().max(20_000).default(''), path: z.string().max(200).default('file'), lang: z.enum(['ar', 'en']).default('ar') }),
    req.body,
  );
  const r = await runAiOperation(req, res, { tool: 'code', action: 'fix' }, (signal) =>
    generateJSON<{ code: string; issues: { line: number; severity: string; message: string }[]; explanation: string }>({
      system: `You are a meticulous code reviewer and debugger. Detect bugs, errors, security problems and bad practices; return the full corrected file, the list of issues found (line numbers refer to the ORIGINAL code, 0 if general), and a Markdown explanation. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `File: ${b.path} (${b.language})\n\`\`\`\n${b.code}\n\`\`\`\n${b.error ? `\nReported error:\n${b.error}` : ''}` }],
      schema: S.obj({ code: S.str(), issues: S.arr(S.obj({ line: S.num(), severity: S.enm(['error', 'warning', 'info']), message: S.str() })), explanation: S.str() }),
      signal,
    }),
  );
  res.json(r);
});
