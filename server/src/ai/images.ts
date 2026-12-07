import crypto from 'node:crypto';
import OpenAI, { toFile } from 'openai';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';
import { imageDimensions } from '../services/imagemeta.js';

/**
 * Real image generation / editing engine (OpenAI GPT Image models).
 * API keys stay on the server; when no key is configured every call throws NotConfiguredError
 * (HTTP 503 NOT_CONFIGURED) and the caller's quota reservation is released.
 */

let client: OpenAI | null = null;
function oa(feature = 'AI image generation') {
  if (!config.openai.enabled) {
    throw new NotConfiguredError(feature, 'set OPENAI_API_KEY on the server (images use the OpenAI GPT Image API)');
  }
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 1, timeout: 6 * 60_000 });
  return client;
}

export const IMAGE_STYLES = {
  auto: '',
  realistic: 'Photorealistic photograph, true-to-life detail and textures, natural lighting, professional full-frame camera, sharp focus, realistic colours.',
  cartoon: 'Vibrant cartoon illustration, clean bold outlines, expressive shapes, flat cel shading, playful and friendly.',
  '3d': 'High-quality 3D render, stylised animated-film look, soft global illumination, studio lighting, smooth detailed materials, depth of field.',
  anime: 'Anime illustration, Japanese animation style, crisp line art, cel shading, vivid colours, detailed painted background.',
  cinematic: 'Cinematic film still, dramatic lighting, anamorphic lens, shallow depth of field, rich colour grading, epic composition.',
  'digital-art': 'Polished digital painting, concept-art quality, rich lighting, intricate detail.',
  watercolor: 'Delicate watercolour painting on textured paper, soft washes, gentle bleeding edges.',
  minimal: 'Minimalist composition, generous negative space, simple shapes, elegant restrained palette.',
  product: 'Professional e-commerce product photograph, studio lighting, sharp focus, realistic soft shadows, high-end commercial look.',
} as const;
export type ImageStyle = keyof typeof IMAGE_STYLES;
export const IMAGE_STYLE_IDS = Object.keys(IMAGE_STYLES) as [ImageStyle, ...ImageStyle[]];

/** Aspect presets. Sizes are multiples of 16 within 1:3–3:1 and at most 2560x1440 pixels. */
export const IMAGE_SIZES = {
  '1:1': '1024x1024',
  '3:2': '1536x1024',
  '2:3': '1024x1536',
  '16:9': '1536x864',
  '9:16': '864x1536',
  '4:3': '1280x960',
  '3:4': '960x1280',
  '1:1-hd': '1536x1536',
  '16:9-hd': '2048x1152',
  '9:16-hd': '1152x2048',
} as const;
export type ImageAspect = keyof typeof IMAGE_SIZES;
export const IMAGE_ASPECTS = Object.keys(IMAGE_SIZES) as [ImageAspect, ...ImageAspect[]];
export type ImageQuality = 'low' | 'medium' | 'high';
export type ImageFormat = 'png' | 'jpeg' | 'webp';

const STANDARD = ['1024x1024', '1536x1024', '1024x1536'] as const;
/** Models documented to accept arbitrary WIDTHxHEIGHT sizes; others get the nearest standard size. */
const flexibleSizes = (model: string) => /^gpt-image-2(\.5)?(-|$)/.test(model);

export function resolveSize(aspect: ImageAspect | string, model = config.openai.imageModel): string {
  const size = (IMAGE_SIZES as Record<string, string>)[aspect] ?? aspect;
  if (flexibleSizes(model) || (STANDARD as readonly string[]).includes(size)) return size;
  const [w, h] = size.split('x').map(Number);
  const r = w / h;
  return r > 1.15 ? '1536x1024' : r < 0.87 ? '1024x1536' : '1024x1024';
}

export const imageModel = () => config.openai.imageModel;
export const imagesEnabled = () => config.openai.enabled;

export interface GeneratedImage {
  buf: Buffer;
  mime: string;
  ext: ImageFormat;
  width: number;
  height: number;
}

export interface ImageRunHooks {
  /** Low-resolution progressive preview of image `index` (base64, same format as the final image). */
  onPartial?: (index: number, b64: string, format: ImageFormat) => void;
  /** A final image is ready (images may finish out of order). */
  onImage?: (index: number, img: GeneratedImage) => void;
  /** One image of the batch failed (others may still succeed). */
  onImageError?: (index: number, message: string) => void;
}

const MIME: Record<ImageFormat, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

/** Stable, non-reversible per-user id for the provider's abuse monitoring (no personal data is sent). */
const safetyId = (userId?: string) =>
  userId ? crypto.createHash('sha256').update(`${config.sessionSecret}:${userId}`).digest('hex').slice(0, 32) : undefined;

function friendly(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  if (err instanceof OpenAI.APIError) {
    const raw = `${err.message ?? ''} ${JSON.stringify((err as { error?: unknown }).error ?? '')}`;
    if (err.status === 400 && /moderation|safety|content[_ ]policy|blocked/i.test(raw)) {
      return new HttpError(422, 'CONTENT_BLOCKED', 'The image service declined this request under its safety policy. Please rephrase your description.');
    }
    if (err.status === 401 || err.status === 403) {
      return new HttpError(502, 'MEDIA_AI_AUTH', 'The image service rejected the server API key. The administrator needs to check OPENAI_API_KEY.');
    }
    if (err.status === 429) {
      return new HttpError(503, 'MEDIA_AI_BUSY', 'The image service is busy or the account limit was reached. Please try again in a minute.');
    }
    if (err.status === 404 || (err.status === 400 && /model/i.test(raw))) {
      return new HttpError(502, 'MEDIA_AI_MODEL', `The configured image model "${config.openai.imageModel}" is not available. The administrator should set OPENAI_IMAGE_MODEL to a current GPT Image model.`);
    }
    return new HttpError(502, 'MEDIA_AI_ERROR', `Image service error (${err.status ?? 'network'}): ${err.message}`);
  }
  if (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message))) return new HttpError(499, 'CANCELLED', 'Request cancelled');
  return new HttpError(502, 'MEDIA_AI_ERROR', err instanceof Error ? err.message : 'Image service error');
}

const looksLikeStreamUnsupported = (err: unknown) =>
  err instanceof OpenAI.APIError && err.status === 400 && /stream|partial/i.test(`${err.message}`);

type StreamEvent = { type: string; b64_json?: string; partial_image_index?: number };

interface OneJob {
  index: number;
  run: (stream: boolean) => Promise<unknown>;
}

/** Runs one request per image so each image can stream its own progressive preview. */
async function runBatch(jobs: OneJob[], size: string, format: ImageFormat, hooks: ImageRunHooks): Promise<GeneratedImage[]> {
  const [width, height] = size.split('x').map(Number);
  const results: (GeneratedImage | null)[] = jobs.map(() => null);
  const errors: HttpError[] = [];
  await Promise.all(
    jobs.map(async ({ index, run }) => {
      const finish = (b64: string | undefined) => {
        if (!b64) throw new HttpError(502, 'MEDIA_AI_EMPTY', 'The image service returned no image');
        const buf = Buffer.from(b64, 'base64');
        // Report the real pixel size (providers may adjust the requested size).
        const dims = imageDimensions(buf);
        const img: GeneratedImage = { buf, mime: MIME[format], ext: format, width: dims?.width ?? width, height: dims?.height ?? height };
        results[index] = img;
        hooks.onImage?.(index, img);
      };
      try {
        let res: unknown;
        try {
          res = await run(true);
        } catch (e) {
          if (!looksLikeStreamUnsupported(e)) throw e;
          res = await run(false);
        }
        if (res && typeof (res as AsyncIterable<StreamEvent>)[Symbol.asyncIterator] === 'function') {
          let done = false;
          for await (const ev of res as AsyncIterable<StreamEvent>) {
            if (ev.type.endsWith('partial_image') && ev.b64_json) hooks.onPartial?.(index, ev.b64_json, format);
            else if (ev.type.endsWith('completed')) {
              finish(ev.b64_json);
              done = true;
            }
          }
          if (!done) throw new HttpError(502, 'MEDIA_AI_EMPTY', 'The image service ended the stream without an image');
        } else {
          finish((res as { data?: { b64_json?: string }[] }).data?.[0]?.b64_json);
        }
      } catch (e) {
        const err = friendly(e);
        errors.push(err);
        hooks.onImageError?.(index, err.message);
      }
    }),
  );
  const ok = results.filter((r): r is GeneratedImage => r !== null);
  if (!ok.length) throw errors.find((e) => e.code === 'CANCELLED') ?? errors[0] ?? new HttpError(502, 'MEDIA_AI_EMPTY', 'No image was produced');
  return ok;
}

export interface GenerateOpts extends ImageRunHooks {
  prompt: string;
  n?: number;
  aspect?: ImageAspect | string;
  quality?: ImageQuality;
  format?: ImageFormat;
  background?: 'auto' | 'transparent' | 'opaque';
  userId?: string;
  signal?: AbortSignal;
}

export async function generateImages(o: GenerateOpts): Promise<GeneratedImage[]> {
  const api = oa();
  const model = config.openai.imageModel;
  const size = resolveSize(o.aspect ?? '1:1', model);
  const format: ImageFormat = o.background === 'transparent' && o.format === 'jpeg' ? 'png' : (o.format ?? 'png');
  const n = Math.min(4, Math.max(1, o.n ?? 1));
  const base = {
    model,
    prompt: o.prompt.slice(0, 32000),
    size,
    n: 1,
    quality: o.quality ?? 'high',
    output_format: format,
    ...(o.background && o.background !== 'auto' ? { background: o.background } : {}),
    ...(format !== 'png' ? { output_compression: 92 } : {}),
    ...(o.userId ? { safety_identifier: safetyId(o.userId) } : {}),
  };
  const jobs: OneJob[] = Array.from({ length: n }, (_, index) => ({
    index,
    run: (stream) =>
      stream
        ? api.images.generate({ ...base, stream: true, partial_images: 2 }, { signal: o.signal })
        : api.images.generate(base, { signal: o.signal }),
  }));
  return runBatch(jobs, size, format, o);
}

export interface EditOpts extends ImageRunHooks {
  images: { buf: Buffer; mime: string; name?: string }[];
  prompt: string;
  /** PNG mask: fully transparent pixels mark the area to change (same size as the first image). */
  mask?: { buf: Buffer; mime: string };
  n?: number;
  aspect?: ImageAspect | string;
  quality?: ImageQuality;
  format?: ImageFormat;
  background?: 'auto' | 'transparent' | 'opaque';
  userId?: string;
  signal?: AbortSignal;
}

export async function editImages(o: EditOpts): Promise<GeneratedImage[]> {
  const api = oa('AI image editing');
  const model = config.openai.imageModel;
  const size = resolveSize(o.aspect ?? '1:1', model);
  const format: ImageFormat = o.format ?? 'png';
  const n = Math.min(4, Math.max(1, o.n ?? 1));
  const toUpload = (img: { buf: Buffer; mime: string; name?: string }, i: number) =>
    toFile(img.buf, img.name ?? `image-${i}.${img.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'}`, { type: img.mime });
  const jobs: OneJob[] = Array.from({ length: n }, (_, index) => ({
    index,
    run: async (stream) => {
      // Files are single-use streams, so each request builds its own uploads.
      const image = await Promise.all(o.images.slice(0, 16).map(toUpload));
      const mask = o.mask ? await toFile(o.mask.buf, 'mask.png', { type: 'image/png' }) : undefined;
      const body = {
        model,
        image,
        prompt: o.prompt.slice(0, 32000),
        size,
        n: 1,
        quality: o.quality ?? 'high',
        output_format: format,
        ...(mask ? { mask } : {}),
        ...(o.background && o.background !== 'auto' ? { background: o.background } : {}),
        ...(format !== 'png' ? { output_compression: 92 } : {}),
        ...(o.userId ? { safety_identifier: safetyId(o.userId) } : {}),
      };
      return stream
        ? api.images.edit({ ...body, stream: true, partial_images: 2 }, { signal: o.signal })
        : api.images.edit(body, { signal: o.signal });
    },
  }));
  return runBatch(jobs, size, format, o);
}

/** Builds the final prompt from the user's description and the chosen style. */
export function styledPrompt(prompt: string, style: ImageStyle = 'auto', extra = '') {
  return [prompt.trim(), IMAGE_STYLES[style] ?? '', extra.trim()].filter(Boolean).join('\n');
}

/** Picks the preset whose aspect ratio is closest to an image's real dimensions. */
export function nearestAspect(width: number, height: number): ImageAspect {
  const r = width / height;
  let best: ImageAspect = '1:1';
  let diff = Infinity;
  for (const a of ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'] as ImageAspect[]) {
    const [w, h] = IMAGE_SIZES[a].split('x').map(Number);
    const d = Math.abs(Math.log(w / h / r));
    if (d < diff) {
      diff = d;
      best = a;
    }
  }
  return best;
}
