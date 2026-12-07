import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import { db, now } from '../db.js';
import { notFound } from '../errors.js';
import { parse } from '../validate.js';
import { runAiOperation } from '../services/quota.js';
import { getUserFile, publicFile } from '../services/files.js';
import { fileToBlocks } from '../services/extract.js';
import { streamText, langInstruction } from '../ai/claude.js';
import { getOwnedProject } from './projects.js';

export const chatRouter = Router();

const SYSTEM = `You are the IDEA AI assistant, the central guide of the IDEA AI platform.
IDEA AI tools (route ids in brackets):
- AI Website Builder [website]: full websites, landing pages, online stores (HTML/CSS/JS/React), live preview, publish, ZIP, GitHub.
- AI Graphic Design Studio [design]: image generation, logos & brand identity, ads, social posts, banners, business cards, brochures, background removal, photo editing.
- AI Video Studio [video]: trim/merge/crop/resize, subtitles & transcription (Arabic/English), voice-over, music, short videos for TikTok/Instagram/YouTube.
- Office AI [office]: Word, Excel (formulas, charts), PowerPoint, reports, CVs, PDF/Word summaries, file conversion.
- Windows App Development [windows]: C#/.NET (WinForms/WPF), Python (Tkinter/PyQt), Electron desktop apps with full source & build steps.
- Programming Workspace [code]: code generation, explanation, debugging for HTML, CSS, JS, TS, React, Node.js, Python, C#, SQL.

Behaviour:
- Understand the user's idea, ask a brief clarifying question only when essential.
- When a dedicated tool fits better, recommend it and add a marker on its own line exactly like [[tool:website]] (one per recommended tool). Also give a ready-to-use prompt the user can paste into that tool.
- Generate content and code directly in the chat when asked; use fenced code blocks with language tags.
- Explain your steps clearly and concisely. Use Markdown.
- Work with attached files and project context when provided.
- Never claim to have performed actions (publishing, payments, file exports) — the user does those in the tools.`;

chatRouter.get('/sessions', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM chat_sessions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100')
    .all(req.user!.id);
  res.json({ sessions: rows });
});

chatRouter.post('/sessions', (req, res) => {
  const { title } = parse(z.object({ title: z.string().trim().max(120).default('') }), req.body ?? {});
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES (?,?,?,?,?)').run(
    id,
    req.user!.id,
    title || 'New chat',
    now(),
    now(),
  );
  res.status(201).json({ session: { id, title: title || 'New chat' } });
});

function ownedChat(userId: string, id: string) {
  const c = db.prepare('SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?').get(id, userId) as
    | { id: string; title: string }
    | undefined;
  if (!c) throw notFound('Chat not found');
  return c;
}

chatRouter.get('/sessions/:id', (req, res) => {
  const chat = ownedChat(req.user!.id, req.params.id);
  const messages = db
    .prepare('SELECT id, role, content, attachments, created_at FROM chat_messages WHERE chat_id = ? ORDER BY id')
    .all(chat.id) as { attachments: string | null }[];
  res.json({
    session: chat,
    messages: messages.map((m) => ({ ...m, attachments: m.attachments ? JSON.parse(m.attachments) : [] })),
  });
});

chatRouter.delete('/sessions/:id', (req, res) => {
  ownedChat(req.user!.id, req.params.id);
  db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

chatRouter.post('/sessions/:id/messages', async (req, res) => {
  const chat = ownedChat(req.user!.id, req.params.id);
  const body = parse(
    z.object({
      content: z.string().trim().min(1).max(20000),
      fileIds: z.array(z.string().uuid()).max(10).default([]),
      projectId: z.string().uuid().optional(),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const files = body.fileIds.map((id) => getUserFile(req.user!.id, id));
  const project = body.projectId ? getOwnedProject(req.user!.id, body.projectId) : null;

  const history = db
    .prepare('SELECT role, content FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 40')
    .all(chat.id)
    .reverse() as { role: 'user' | 'assistant'; content: string }[];

  const newContent: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const f of files) newContent.push(...(await fileToBlocks(f)));
  if (project) {
    newContent.push({
      type: 'text',
      text: `<project id="${project.id}" type="${project.type}" title="${project.title}">\n${project.data.slice(0, 300_000)}\n</project>${project.data.length > 300_000 ? '\n[Project data truncated — mention that only part was loaded.]' : ''}`,
    });
  }
  newContent.push({ type: 'text', text: body.content });

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: newContent },
  ];

  await runAiOperation(req, res, { tool: 'chat', action: 'message' }, async (signal) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const full = await streamText({
        system: `${SYSTEM}\n${langInstruction(body.lang)}`,
        messages,
        signal,
        maxTokens: 32000,
        onDelta: (t) => send('delta', { text: t }),
      });
      const t = now();
      const attachments = JSON.stringify(files.map(publicFile));
      db.prepare('INSERT INTO chat_messages (chat_id, role, content, attachments, created_at) VALUES (?,?,?,?,?)').run(
        chat.id,
        'user',
        body.content,
        attachments,
        t,
      );
      db.prepare('INSERT INTO chat_messages (chat_id, role, content, created_at) VALUES (?,?,?,?)').run(
        chat.id,
        'assistant',
        full,
        t + 1,
      );
      const title = chat.title === 'New chat' ? body.content.slice(0, 60) : chat.title;
      db.prepare('UPDATE chat_sessions SET updated_at = ?, title = ? WHERE id = ?').run(t, title, chat.id);
      return full;
    } catch (err) {
      const e = err as { status?: number; code?: string; message?: string };
      send('error', { code: e.code ?? 'AI_ERROR', message: e.message ?? 'AI request failed' });
      throw err;
    }
  }).then(
    () => {
      res.write(`event: done\ndata: {}\n\n`);
      res.end();
    },
    (err) => {
      // Headers already sent -> close the stream; otherwise let the error handler respond.
      if (res.headersSent) return res.end();
      throw err;
    },
  );
});
