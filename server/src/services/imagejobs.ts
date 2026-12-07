import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from '../config.js';
import { badRequest } from '../errors.js';
import { generateText } from '../ai/claude.js';
import {
  editImages, generateImages, imageModel, nearestAspect, resolveSize, styledPrompt,
  type GeneratedImage, type ImageAspect, type ImageFormat, type ImageQuality, type ImageStyle,
} from '../ai/images.js';
import { imageDimensions } from './imagemeta.js';
import { getUserFile, storeBuffer } from './files.js';
import { addMedia, mediaFilePath, type MediaItem } from './gallery.js';

/** Event sink: the image route forwards these as SSE, the chat engine wraps them as tool progress. */
export type Emit = (event: 'stage' | 'prompt' | 'partial' | 'image' | 'image_error', data: Record<string, unknown>) => void;

export interface ImageParams {
  prompt: string;
  n: number;
  aspect: ImageAspect | 'auto';
  style: ImageStyle;
  quality: ImageQuality;
  format: ImageFormat;
  background: 'auto' | 'transparent' | 'opaque';
  /** Let Claude turn a short request into a detailed English prompt (same operation, no extra quota). */
  smart: boolean;
  lang: 'ar' | 'en';
}

const SMART_SYSTEM = `You write prompts for a state-of-the-art text-to-image model.
Turn the user's request (any language) into ONE vivid, specific English prompt of 40-110 words.
Keep the user's subject, intent and every concrete detail they gave; never change what they asked for.
Add composition, setting, lighting, lens/medium and mood details that fit the requested style.
If the user wants visible text in the image, keep that text verbatim in its original language inside quotes.
Output only the prompt, with no preamble, quotes or markdown.`;

async function improvePrompt(prompt: string, style: ImageStyle, signal: AbortSignal) {
  if (!config.anthropic.enabled) return prompt;
  try {
    const out = await generateText({
      system: SMART_SYSTEM,
      messages: [{ role: 'user', content: `Style: ${style}\nRequest: ${prompt}` }],
      maxTokens: 4000,
      effort: 'low',
      signal,
    });
    const clean = out.trim().replace(/^["'`]+|["'`]+$/g, '');
    return clean.length >= 10 ? clean : prompt;
  } catch (e) {
    if (signal.aborted) throw e;
    // The rewrite is an optional enhancement: fall back to the user's own words.
    return prompt;
  }
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

function slug(s: string) {
  return (
    s
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'image'
  );
}

function makeSaver(userId: string, source: string, baseName: string, meta: Record<string, unknown>, prompt: string, emit: Emit) {
  const pending: Promise<void>[] = [];
  const saved: { index: number; item: MediaItem }[] = [];
  const onImage = (index: number, img: GeneratedImage) => {
    pending.push(
      (async () => {
        const file = storeBuffer(userId, img.buf, `${baseName}-${index + 1}.${EXT[img.mime] ?? img.ext}`, img.mime, 'image');
        const item = await addMedia(userId, file, {
          kind: 'image',
          source,
          prompt,
          meta: { ...meta, width: img.width, height: img.height, size: `${img.width}x${img.height}`, format: img.ext, index },
        });
        saved.push({ index, item });
        emit('image', { index, item });
      })(),
    );
  };
  const finish = async () => {
    await Promise.all(pending);
    return saved.sort((a, b) => a.index - b.index).map((s) => s.item);
  };
  return { onImage, finish };
}

export async function runGenerate(userId: string, source: string, p: ImageParams, signal: AbortSignal, emit: Emit): Promise<MediaItem[]> {
  const aspect = p.aspect === 'auto' ? '1:1' : p.aspect;
  let prompt = p.prompt;
  if (p.smart && config.anthropic.enabled) {
    emit('stage', { stage: 'prompt' });
    prompt = await improvePrompt(p.prompt, p.style, signal);
    emit('prompt', { prompt });
  }
  const finalPrompt = styledPrompt(prompt, p.style);
  emit('stage', { stage: 'render', n: p.n, size: resolveSize(aspect) });
  const meta = { style: p.style, aspect, quality: p.quality, model: imageModel(), provider: 'openai', action: 'generate', finalPrompt, smart: p.smart, batchId: crypto.randomUUID() };
  const saver = makeSaver(userId, source, slug(p.prompt), meta, p.prompt, emit);
  await generateImages({
    prompt: finalPrompt,
    n: p.n,
    aspect,
    quality: p.quality,
    format: p.format,
    background: p.background,
    userId,
    signal,
    onPartial: (index, b64, format) => emit('partial', { index, dataUrl: `data:image/${format};base64,${b64}` }),
    onImage: saver.onImage,
    onImageError: (index, message) => emit('image_error', { index, message }),
  });
  emit('stage', { stage: 'saving' });
  return saver.finish();
}

export interface EditSource {
  /** Uploaded reference images (files the user owns). */
  fileIds?: string[];
  /** A gallery item to edit. */
  mediaId?: string;
  /** Optional PNG mask file: transparent pixels mark the area to change. */
  maskFileId?: string;
}

function loadSources(userId: string, src: EditSource) {
  const images: { buf: Buffer; mime: string; name: string }[] = [];
  let parentId: string | undefined;
  if (src.mediaId) {
    const m = mediaFilePath(userId, src.mediaId);
    if (!/^image\/(png|jpe?g|webp)$/.test(m.mime)) throw badRequest('Only PNG, JPEG or WebP images can be edited');
    images.push({ buf: fs.readFileSync(m.path), mime: m.mime, name: m.item.file.name });
    parentId = src.mediaId;
  }
  for (const id of src.fileIds ?? []) {
    const f = getUserFile(userId, id);
    if (f.kind !== 'image' || !/^image\/(png|jpe?g|webp)$/.test(f.mime)) throw badRequest(`${f.original_name}: please use a PNG, JPEG or WebP image`);
    images.push({ buf: fs.readFileSync(f.storage_path), mime: f.mime, name: f.original_name });
  }
  if (!images.length) throw badRequest('Choose or upload an image to edit');
  if (images.length > 16) throw badRequest('Up to 16 reference images are supported');
  let mask: { buf: Buffer; mime: string } | undefined;
  if (src.maskFileId) {
    const f = getUserFile(userId, src.maskFileId);
    if (f.mime !== 'image/png') throw badRequest('The mask must be a PNG image');
    mask = { buf: fs.readFileSync(f.storage_path), mime: f.mime };
  }
  return { images, mask, parentId };
}

/** Validates the sources up front so input errors are reported before any quota is reserved. */
export function checkEditSources(userId: string, src: EditSource) {
  loadSources(userId, src);
}

export async function runEdit(
  userId: string,
  source: string,
  src: EditSource,
  p: ImageParams & { action?: 'edit' | 'enhance' | 'reference'; hd?: boolean },
  signal: AbortSignal,
  emit: Emit,
): Promise<MediaItem[]> {
  const { images, mask, parentId } = loadSources(userId, src);
  const dims = imageDimensions(images[0].buf);
  const aspect: ImageAspect = p.aspect !== 'auto' ? p.aspect : dims ? nearestAspect(dims.width, dims.height) : '1:1';
  let prompt = p.prompt;
  if (p.smart && config.anthropic.enabled && p.action !== 'enhance') {
    emit('stage', { stage: 'prompt' });
    prompt = await improvePrompt(p.prompt, p.style, signal);
    emit('prompt', { prompt });
  }
  const finalPrompt = styledPrompt(prompt, p.style);
  const target = p.hd ? hdSize(aspect) : aspect;
  emit('stage', { stage: 'render', n: p.n, size: resolveSize(target) });
  const meta = { style: p.style, aspect, quality: p.quality, model: imageModel(), provider: 'openai', action: p.action ?? 'edit', finalPrompt, parentId, masked: Boolean(mask), references: images.length, batchId: crypto.randomUUID() };
  const saver = makeSaver(userId, source, slug(p.action === 'enhance' ? 'enhanced' : p.prompt), meta, p.prompt, emit);
  await editImages({
    images,
    mask,
    prompt: finalPrompt,
    n: p.n,
    aspect: target,
    quality: p.quality,
    format: p.format,
    background: p.background,
    userId,
    signal,
    onPartial: (index, b64, format) => emit('partial', { index, dataUrl: `data:image/${format};base64,${b64}` }),
    onImage: saver.onImage,
    onImageError: (index, message) => emit('image_error', { index, message }),
  });
  emit('stage', { stage: 'saving' });
  return saver.finish();
}

export const ENHANCE_PROMPT =
  'Enhance this exact image: keep the same subject, composition, framing, colours and identity. Increase fine detail, sharpness and texture clarity, improve lighting and dynamic range, remove noise, blur and compression artifacts. Do not add, remove or move any element.';

/** Higher-resolution size with the same aspect ratio, used when enhancing an image (≤ 2560x1440 pixels). */
export function hdSize(aspect: ImageAspect): string {
  const HD: Partial<Record<ImageAspect, string>> = {
    '1:1': '1536x1536',
    '3:2': '1920x1280',
    '2:3': '1280x1920',
    '16:9': '2048x1152',
    '9:16': '1152x2048',
    '4:3': '1920x1440',
    '3:4': '1440x1920',
  };
  return HD[aspect] ?? aspect;
}
