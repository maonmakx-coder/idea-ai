import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import { db, now } from '../db.js';
import { badRequest, notFound, NotConfiguredError } from '../errors.js';
import { parse } from '../validate.js';
import { config } from '../config.js';
import { runMeteredOperation } from '../services/quota.js';
import { lazySse } from '../services/sse.js';
import { getMedia } from '../services/gallery.js';
import { detectEditIntent, detectImageIntent, detectVideoIntent, parseDurationSeconds } from '../services/intent.js';
import { artifactNote, CHAT_ASPECTS, ChatToolbox, hydrateArtifacts, type ChatArtifact, type ChatAspect } from '../services/chattools.js';
import { IMAGE_STYLE_IDS, type ImageStyle } from '../ai/images.js';
import { runAgent } from '../ai/agent.js';
import { getUserFile, publicFile } from '../services/files.js';
import { fileToBlocks } from '../services/extract.js';
import { langInstruction } from '../ai/claude.js';
import { getOwnedProject } from './projects.js';

export const chatRouter = Router();

const SYSTEM = `You are the IDEA AI assistant: the production engine of the IDEA AI platform. You do not just describe things — you create them with your tools, and the real results (images, videos, website projects, Office files, logos) appear in the chat with preview, download and save buttons.

Your tools:
- generate_image: brand-new images (photos, illustrations, posters, wallpapers, avatars, product shots, art).
- edit_image: change, restyle or enhance an image attached to the message or created earlier in this chat.
- create_video: a real AI video (MP4) from a description or from attached photos — storyboard, scenes, voice-over, subtitles, transitions — rendered in the background with live progress in the chat.
- create_website: a complete website / landing page / online store project with real code and a live preview.
- create_document: a real Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file.
- create_logo: 4 vector logo concepts with a palette and fonts.

Rules:
- When the user asks you to create, draw, generate, make, design or build something a tool can produce, call the tool immediately in this turn. Never reply with a text description, a prompt suggestion or a plan instead of the real result, and do not announce the call first. Only ask a question when the request cannot be acted on at all; otherwise choose sensible defaults.
- For generate_image write the prompt in English: vivid and specific (subject, setting, lighting, composition, lens or medium, mood), faithful to everything the user asked for. Choose style, aspect and count from the request.
- After the tools finish, answer in 1-3 short sentences: what was created and what the user can do next (edit, enhance, regenerate, download, open in the tool). The results are displayed automatically under your message: never paste links, ids, file contents or base64, and do not describe images in detail.
- If a tool fails, say so plainly in one or two sentences (for example that a service is not configured on the server). Never pretend something was created.
- For create_video use the length the user asked for (10 minutes = 600 seconds). A video takes minutes to render: say it is being made and that progress shows below — never say it is finished. To edit a video the user uploaded (trim, subtitles, transcription, voice-over), recommend the Video Studio with the marker [[tool:video]].
- Other IDEA AI tools you can recommend with a marker on its own line: [[tool:video-ai]] (AI Video Generator — edit the storyboard scene by scene and re-render), [[tool:website]] (Website Builder — editing, ZIP, publishing), [[tool:design]] (Graphic Design canvas, ads, social posts, background removal), [[tool:video]] (Video Studio — edit uploaded videos), [[tool:office]] (Office: Word/Excel/PowerPoint editing, PDF summaries, conversion), [[tool:windows]] (Windows desktop apps), [[tool:code]] (Programming workspace).
- For questions, explanations, writing and code, answer directly with Markdown (fenced code blocks with language tags). Work with attached files and project context when provided.
- Never claim to have done something (publishing, payments, exports) that you did not do with a tool.`;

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
    .prepare('SELECT id, role, content, attachments, artifacts, created_at FROM chat_messages WHERE chat_id = ? ORDER BY id')
    .all(chat.id) as { attachments: string | null; artifacts: string | null }[];
  res.json({
    session: chat,
    messages: messages.map((m) => ({
      ...m,
      attachments: m.attachments ? JSON.parse(m.attachments) : [],
      artifacts: m.artifacts ? hydrateArtifacts(req.user!.id, JSON.parse(m.artifacts) as ChatArtifact[]) : [],
    })),
  });
});

chatRouter.delete('/sessions/:id', (req, res) => {
  ownedChat(req.user!.id, req.params.id);
  db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  attachments: string | null;
  artifacts: string | null;
}

/** Previous turns as plain text, with one-line notes about what the tools produced (so "edit it" works). */
function historyMessages(rows: StoredMessage[]): Anthropic.Beta.BetaMessageParam[] {
  const out: { role: 'user' | 'assistant'; content: string }[] = [];
  for (const m of rows) {
    let text = m.content || '';
    if (m.role === 'user' && m.attachments) {
      const att = JSON.parse(m.attachments) as { name: string }[];
      if (att.length) text += `\n[Attached: ${att.map((a) => a.name).join(', ')}]`;
    }
    if (m.artifacts) {
      const arts = JSON.parse(m.artifacts) as ChatArtifact[];
      if (arts.length) text += `${text ? '\n\n' : ''}${arts.map(artifactNote).join('\n')}`;
    }
    if (!text.trim()) text = m.role === 'assistant' ? '[No reply]' : '[Empty message]';
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content += `\n\n${text}`;
    else out.push({ role: m.role, content: text });
  }
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}

/** The newest image produced in this chat that still exists (target of "edit it" requests). */
function lastImageOf(userId: string, rows: StoredMessage[]): string | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!rows[i].artifacts) continue;
    const arts = JSON.parse(rows[i].artifacts!) as ChatArtifact[];
    for (let j = arts.length - 1; j >= 0; j--) {
      const a = arts[j];
      if (a.type !== 'images') continue;
      for (const it of a.items) {
        try {
          return getMedia(userId, it.id).id;
        } catch {
          /* deleted from the gallery */
        }
      }
    }
  }
  return null;
}

const EDITABLE = /^image\/(png|jpe?g|webp)$/;

chatRouter.post('/sessions/:id/messages', async (req, res) => {
  const userId = req.user!.id;
  const chat = ownedChat(userId, req.params.id);
  const body = parse(
    z.object({
      content: z.string().trim().min(1).max(20000),
      fileIds: z.array(z.string().uuid()).max(10).default([]),
      projectId: z.string().uuid().optional(),
      lang: z.enum(['ar', 'en']).default('ar'),
      /** "image": the composer's image mode — always create (or edit) an image from this message. */
      mode: z.enum(['auto', 'image']).default('auto'),
      image: z
        .object({
          n: z.number().int().min(1).max(4).optional(),
          aspect: z.enum(CHAT_ASPECTS).optional(),
          style: z.enum(IMAGE_STYLE_IDS).optional(),
        })
        .default({}),
      /** An image picked from an earlier result card: edit it with this message, regenerate it or enhance it. */
      ref: z
        .object({
          mediaId: z.string().uuid(),
          action: z.enum(['edit', 'regenerate', 'enhance']),
          n: z.number().int().min(1).max(4).optional(),
        })
        .optional(),
    }),
    req.body,
  );
  const files = body.fileIds.map((id) => getUserFile(userId, id));
  const refItem = body.ref ? getMedia(userId, body.ref.mediaId) : null;
  if (refItem && body.ref!.action === 'regenerate' && (refItem.kind !== 'image' || !refItem.prompt)) {
    throw badRequest('Only AI images with a description can be regenerated.');
  }
  if (refItem && body.ref!.action !== 'regenerate' && !EDITABLE.test(refItem.file.mime)) {
    throw badRequest('Only PNG, JPEG or WebP images can be edited.');
  }
  /** Regenerate / enhance run directly (no assistant turn needed). */
  const direct = body.ref && body.ref.action !== 'edit' ? body.ref : null;
  const project = body.projectId ? getOwnedProject(userId, body.projectId) : null;
  const rows = (
    db
      .prepare('SELECT id, role, content, attachments, artifacts FROM chat_messages WHERE chat_id = ? ORDER BY id DESC LIMIT 40')
      .all(chat.id) as StoredMessage[]
  ).reverse();

  const editable = files.filter((f) => EDITABLE.test(f.mime));
  const imageMode = body.mode === 'image';
  // A request for a new video wins over image wording ("make a video from these photos"); an attached video means editing it.
  const wantsVideo = !imageMode && !body.ref && !files.some((f) => f.kind === 'video') && detectVideoIntent(body.content);
  const videoSeconds = wantsVideo ? parseDurationSeconds(body.content) : null;
  const wantsEdit =
    !wantsVideo &&
    (body.ref?.action === 'edit' || (editable.length > 0 && (imageMode || detectEditIntent(body.content) || detectImageIntent(body.content))));
  const wantsImage = !wantsVideo && !wantsEdit && (imageMode || detectImageIntent(body.content));
  const useClaude = config.anthropic.enabled;

  // Without the assistant model, image requests still work directly; anything else needs it.
  if (!useClaude && !wantsImage && !wantsEdit && !direct) {
    throw new NotConfiguredError('The AI assistant', 'set ANTHROPIC_API_KEY on the server (see .env.example)');
  }
  if ((wantsImage || wantsEdit || direct) && !config.openai.enabled && (!useClaude || imageMode || body.ref)) {
    throw new NotConfiguredError('AI image generation', 'set OPENAI_API_KEY on the server (images use the OpenAI GPT Image API)');
  }

  const sse = lazySse(res);
  const send = (event: string, data: unknown) => sse.send(event, data);
  const box = new ChatToolbox({
    userId,
    lang: body.lang,
    attachments: files,
    imageDefaults: { n: body.image.n, aspect: body.image.aspect, style: body.image.style as ImageStyle | undefined },
    lastImageId: refItem?.id ?? lastImageOf(userId, rows),
    send,
    contentLang: /[؀-ۿ]/.test(body.content) ? 'ar' : body.lang,
  });
  const userArtifacts: ChatArtifact[] = refItem && body.ref ? [{ id: 'ref', type: 'ref', action: body.ref.action, items: [refItem] }] : [];

  const action = direct
    ? `image-${direct.action}`
    : !useClaude
      ? wantsEdit
        ? 'image-edit'
        : 'image'
      : imageMode
        ? 'message:image'
        : 'message';
  try {
    const result = await runMeteredOperation(req, res, { tool: 'chat', action }, async (signal, metered) => {
      // A video started in this turn takes over the turn's operation: charged only when the video is finished.
      box.metered = metered;
      send('start', { mode: useClaude && !direct ? 'assistant' : 'direct' });
      let text = '';
      let refused = false;

      if (direct && refItem) {
        const id = `direct_${crypto.randomUUID()}`;
        if (direct.action === 'enhance') {
          await box.editImage(id, { prompt: 'Enhance this image', image: refItem.id, mode: 'enhance' }, signal);
        } else {
          const m = refItem.meta;
          await box.generateImage(
            id,
            {
              prompt: refItem.prompt!,
              count: direct.n ?? 1,
              aspect: (CHAT_ASPECTS as readonly string[]).includes(String(m.aspect)) ? (m.aspect as ChatAspect) : undefined,
              style: (IMAGE_STYLE_IDS as readonly string[]).includes(String(m.style)) ? (m.style as ImageStyle) : undefined,
              smart: useClaude && Boolean(m.smart),
            },
            signal,
          );
        }
      } else if (useClaude) {
        const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
        for (const f of files) blocks.push(...(await fileToBlocks(f)));
        if (project) {
          blocks.push({
            type: 'text',
            text: `<project id="${project.id}" type="${project.type}" title="${project.title}">\n${project.data.slice(0, 300_000)}\n</project>${project.data.length > 300_000 ? '\n[Project data truncated — mention that only part was loaded.]' : ''}`,
          });
        }
        blocks.push({ type: 'text', text: body.content });
        const history = historyMessages(rows);
        // Keep strict user/assistant alternation if the last stored turn was a user message.
        if (history[history.length - 1]?.role === 'user') {
          const orphan = history.pop()!;
          blocks.unshift({ type: 'text', text: `(Earlier message without a reply: ${String(orphan.content)})` });
        }
        const hints = [
          body.image.n || body.image.aspect || body.image.style
            ? `Image settings chosen by the user in the chat: count=${body.image.n ?? 1}, aspect=${body.image.aspect ?? '1:1'}, style=${body.image.style ?? 'auto'} (use them unless the message asks otherwise).`
            : '',
          editable.length ? `The current message has ${editable.length} attached image(s) the edit_image tool can use (image: "attached").` : '',
          refItem && body.ref?.action === 'edit' ? `The user selected the image media_id ${refItem.id} and wants it changed as described in this message: call edit_image with image "${refItem.id}".` : '',
          box.lastImageId ? `Latest image created in this chat: media_id ${box.lastImageId}.` : '',
          wantsEdit ? 'This message asks to change the attached image: call edit_image now.' : '',
          wantsImage ? 'This message asks for a new image: call generate_image now (do not answer with a description).' : '',
          wantsVideo
            ? `This message asks for a new video${videoSeconds ? ` of ${videoSeconds} seconds` : ''}: call create_video now${videoSeconds ? ` with seconds=${videoSeconds}` : ''}${editable.length ? ' (use_attached_images=true if it should be made from the attached photos)' : ''} — do not answer with a script or a description.`
            : '',
        ].filter(Boolean);
        try {
          const r = await runAgent({
            system: `${SYSTEM}\n${langInstruction(body.lang)}${hints.length ? `\n\nContext for this turn:\n- ${hints.join('\n- ')}` : ''}`,
            messages: [...history, { role: 'user', content: blocks }],
            tools: box.tools(),
            signal,
            hooks: {
              onText: (t) => send('delta', { text: t }),
              onRewind: (length) => send('rewind', { length }),
              onToolPending: (id, name) => send('tool_pending', { id, name }),
            },
          });
          text = r.text;
          refused = r.refused;
          if (r.truncated) {
            const note = body.lang === 'ar' ? '\n\n(توقف الرد قبل اكتمال الطلب. جرّب طلبًا أقصر.)' : '\n\n(The reply stopped before the request was complete. Try a shorter request.)';
            text += note;
            send('delta', { text: note });
          }
        } catch (err) {
          // Results already produced are kept (they are in the gallery/projects): finish the turn with them.
          if (signal.aborted || box.ok === 0) throw err;
          const note = body.lang === 'ar' ? '\n\n(تعذّر إكمال الرد، لكن النتائج أدناه محفوظة.)' : '\n\n(The reply could not be completed, but the results below are saved.)';
          text += note;
          send('delta', { text: note });
        }
        if (refused && !text.trim()) {
          text = body.lang === 'ar' ? 'لا يمكنني المساعدة في هذا الطلب.' : "I can't help with this request.";
          send('delta', { text });
        }
      }

      // Safety net: a clear video request always starts a real video, never only a script.
      if (!direct && wantsVideo && box.calls === 0 && !refused) {
        await box.createVideo(`direct_${crypto.randomUUID()}`, { prompt: body.content, seconds: videoSeconds ?? undefined, use_attached_images: editable.length > 0 }, signal);
      }
      // Safety net: a clear image request always produces a real image, never only a description.
      if (!direct && (wantsImage || wantsEdit) && box.calls === 0 && !refused) {
        const id = `direct_${crypto.randomUUID()}`;
        if (wantsEdit) await box.editImage(id, { prompt: body.content }, signal);
        else await box.generateImage(id, { prompt: body.content, smart: useClaude }, signal);
      }

      const t = now();
      const userRow = db
        .prepare('INSERT INTO chat_messages (chat_id, role, content, attachments, artifacts, created_at) VALUES (?,?,?,?,?,?)')
        .run(chat.id, 'user', body.content, JSON.stringify(files.map(publicFile)), JSON.stringify(userArtifacts), t);
      const botRow = db
        .prepare('INSERT INTO chat_messages (chat_id, role, content, artifacts, created_at) VALUES (?,?,?,?,?)')
        .run(chat.id, 'assistant', text, JSON.stringify(box.artifacts), t + 1);
      const title = chat.title === 'New chat' ? body.content.slice(0, 60) : chat.title;
      db.prepare('UPDATE chat_sessions SET updated_at = ?, title = ? WHERE id = ?').run(t, title, chat.id);

      // One operation per turn; released when every tool the turn tried failed (nothing was produced).
      const charge = !(box.calls > 0 && box.ok === 0);
      return {
        charge,
        note: charge ? undefined : 'All tools failed',
        value: {
          // A turn that started a video is charged by the video job, only once the video is finished.
          charged: charge && !box.videoJobId,
          videoJobId: box.videoJobId,
          title,
          userMessage: { id: Number(userRow.lastInsertRowid), role: 'user', content: body.content, attachments: files.map(publicFile), artifacts: userArtifacts, created_at: t },
          message: { id: Number(botRow.lastInsertRowid), role: 'assistant', content: text, attachments: [], artifacts: box.artifacts, created_at: t + 1 },
        },
      };
    });
    send('done', result);
    sse.end();
  } catch (err) {
    sse.fail(err);
  }
});
