import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { NotConfiguredError } from '../errors.js';
import { parse } from '../validate.js';
import { runAiOperation } from '../services/quota.js';
import { lazySse } from '../services/sse.js';
import { getMedia, mediaFilePath } from '../services/gallery.js';
import { checkEditSources, ENHANCE_PROMPT, runEdit, runGenerate, type ImageParams } from '../services/imagejobs.js';
import { IMAGE_ASPECTS, IMAGE_SIZES, IMAGE_STYLE_IDS, imageModel, resolveSize, type ImageAspect, type ImageStyle } from '../ai/images.js';

export const imagesRouter = Router();

const params = {
  prompt: z.string().trim().min(2).max(4000),
  n: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).default(1),
  aspect: z.enum([...IMAGE_ASPECTS, 'auto']).default('1:1'),
  style: z.enum(IMAGE_STYLE_IDS).default('auto'),
  quality: z.enum(['low', 'medium', 'high']).default('high'),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  background: z.enum(['auto', 'transparent', 'opaque']).default('auto'),
  smart: z.boolean().default(false),
  lang: z.enum(['ar', 'en']).default('ar'),
  source: z.enum(['image', 'chat', 'design', 'logo']).default('image'),
};

function requireImages() {
  if (!config.openai.enabled) {
    throw new NotConfiguredError('AI image generation', 'set OPENAI_API_KEY on the server (images use the OpenAI GPT Image API)');
  }
}

imagesRouter.get('/options', (_req, res) => {
  res.json({
    enabled: config.openai.enabled,
    smartPrompt: config.anthropic.enabled,
    model: config.openai.enabled ? imageModel() : null,
    styles: IMAGE_STYLE_IDS,
    aspects: IMAGE_ASPECTS.map((a) => ({ id: a, size: resolveSize(IMAGE_SIZES[a]) })),
    maxImages: 4,
  });
});

/** Shared SSE flow: reserve quota → stream progress/partials/images → done (or error, quota released). */
async function streamJob(req: Request, res: Response, action: string, job: (signal: AbortSignal, emit: (e: string, d: Record<string, unknown>) => void) => Promise<unknown[]>) {
  const sse = lazySse(res);
  try {
    const items = await runAiOperation(req, res, { tool: 'image', action }, async (signal) => {
      sse.send('start', { action });
      return job(signal, (e, d) => sse.send(e, d));
    });
    sse.send('done', { items });
    sse.end();
  } catch (err) {
    sse.fail(err);
  }
}

imagesRouter.post('/generate', async (req, res) => {
  const b = parse(z.object(params), req.body);
  requireImages();
  const p: ImageParams = { ...b, aspect: b.aspect as ImageAspect | 'auto', style: b.style as ImageStyle };
  await streamJob(req, res, `generate:${b.n}`, (signal, emit) => runGenerate(req.user!.id, b.source, p, signal, emit));
});

/** Regenerates new variations from a gallery item's original prompt and settings. */
imagesRouter.post('/regenerate', async (req, res) => {
  const b = parse(z.object({ mediaId: z.string().uuid(), n: params.n, smart: z.boolean().optional(), source: params.source }), req.body);
  const item = getMedia(req.user!.id, b.mediaId);
  requireImages();
  const m = item.meta;
  const p: ImageParams = {
    prompt: item.prompt || 'image',
    n: b.n,
    aspect: (IMAGE_ASPECTS as string[]).includes(String(m.aspect)) ? (m.aspect as ImageAspect) : '1:1',
    style: (IMAGE_STYLE_IDS as string[]).includes(String(m.style)) ? (m.style as ImageStyle) : 'auto',
    quality: m.quality === 'low' || m.quality === 'medium' ? m.quality : 'high',
    format: 'png',
    background: 'auto',
    smart: b.smart ?? Boolean(m.smart),
    lang: 'ar',
  };
  if (m.action && m.action !== 'generate' && typeof m.parentId === 'string') {
    // Edited images are regenerated as new edits of the same source image.
    const parent = m.parentId;
    await streamJob(req, res, `regenerate-edit:${b.n}`, (signal, emit) =>
      runEdit(req.user!.id, b.source, { mediaId: parent }, { ...p, action: 'edit' }, signal, emit),
    );
    return;
  }
  await streamJob(req, res, `regenerate:${b.n}`, (signal, emit) => runGenerate(req.user!.id, b.source, p, signal, emit));
});

/** Edits a gallery image or uploaded reference images with a new description (optional mask). */
imagesRouter.post('/edit', async (req, res) => {
  const b = parse(
    z.object({
      ...params,
      aspect: params.aspect.default('auto'),
      mediaId: z.string().uuid().optional(),
      fileIds: z.array(z.string().uuid()).max(16).default([]),
      maskFileId: z.string().uuid().optional(),
    }),
    req.body,
  );
  const src = { mediaId: b.mediaId, fileIds: b.fileIds, maskFileId: b.maskFileId };
  checkEditSources(req.user!.id, src);
  requireImages();
  const p: ImageParams = { ...b, aspect: b.aspect as ImageAspect | 'auto', style: b.style as ImageStyle };
  await streamJob(req, res, `edit:${b.n}`, (signal, emit) =>
    runEdit(req.user!.id, b.source, src, { ...p, action: b.mediaId ? 'edit' : 'reference' }, signal, emit),
  );
});

/** AI enhancement: same image, more detail, at a higher resolution with the same aspect ratio. */
imagesRouter.post('/enhance', async (req, res) => {
  const b = parse(z.object({ mediaId: z.string().uuid(), source: params.source }), req.body);
  mediaFilePath(req.user!.id, b.mediaId);
  requireImages();
  const p: ImageParams = { prompt: ENHANCE_PROMPT, n: 1, aspect: 'auto', style: 'auto', quality: 'high', format: 'png', background: 'auto', smart: false, lang: 'en' };
  await streamJob(req, res, 'enhance', (signal, emit) =>
    runEdit(req.user!.id, b.source, { mediaId: b.mediaId }, { ...p, action: 'enhance', hd: true }, signal, emit),
  );
});
