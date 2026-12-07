import OpenAI, { toFile } from 'openai';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';

let openai: OpenAI | null = null;
function oa(feature: string) {
  if (!config.openai.enabled) {
    throw new NotConfiguredError(feature, 'set OPENAI_API_KEY on the server (images, transcription and voice-over use OpenAI)');
  }
  openai ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return openai;
}

function wrap(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof OpenAI.APIError) {
    throw new HttpError(502, 'MEDIA_AI_ERROR', `Media AI provider error (${err.status ?? 'network'}): ${err.message}`);
  }
  throw err;
}

export type ImageSize = '1024x1024' | '1536x1024' | '1024x1536';

export async function generateImage(prompt: string, size: ImageSize, signal?: AbortSignal): Promise<Buffer> {
  try {
    const res = await oa('Image generation').images.generate(
      { model: config.openai.imageModel, prompt, size, n: 1 },
      { signal },
    );
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new HttpError(502, 'MEDIA_AI_EMPTY', 'The image provider returned no image');
    return Buffer.from(b64, 'base64');
  } catch (e) {
    wrap(e);
  }
}

export async function editImage(
  image: Buffer,
  mime: string,
  prompt: string,
  size: ImageSize,
  signal?: AbortSignal,
): Promise<Buffer> {
  try {
    const file = await toFile(image, `input.${mime.split('/')[1] ?? 'png'}`, { type: mime });
    const res = await oa('AI photo editing').images.edit(
      { model: config.openai.imageModel, image: file, prompt, size },
      { signal },
    );
    const b64 = res.data?.[0]?.b64_json;
    if (!b64) throw new HttpError(502, 'MEDIA_AI_EMPTY', 'The image provider returned no image');
    return Buffer.from(b64, 'base64');
  } catch (e) {
    wrap(e);
  }
}

export async function transcribe(
  audio: Buffer,
  filename: string,
  language: 'ar' | 'en' | undefined,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const file = await toFile(audio, filename);
    const res = await oa('Transcription / subtitles').audio.transcriptions.create(
      { file, model: config.openai.transcribeModel, response_format: 'srt', ...(language ? { language } : {}) },
      { signal },
    );
    return typeof res === 'string' ? res : ((res as { text?: string }).text ?? '');
  } catch (e) {
    wrap(e);
  }
}

export const VOICES = ['alloy', 'ash', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer'] as const;

export async function textToSpeech(text: string, voice: string, signal?: AbortSignal): Promise<Buffer> {
  try {
    const res = await oa('AI voice-over').audio.speech.create(
      { model: config.openai.ttsModel, voice: voice as (typeof VOICES)[number], input: text, response_format: 'mp3' },
      { signal },
    );
    return Buffer.from(await res.arrayBuffer());
  } catch (e) {
    wrap(e);
  }
}

export async function removeBackground(image: Buffer, mime: string, signal?: AbortSignal): Promise<Buffer> {
  if (!config.removeBg.apiKey) {
    throw new NotConfiguredError('Background removal', 'set REMOVEBG_API_KEY on the server (remove.bg API)');
  }
  const form = new FormData();
  form.append('image_file', new Blob([new Uint8Array(image)], { type: mime }), 'image');
  form.append('size', 'auto');
  const res = await fetch('https://api.remove.bg/v1.0/removebg', {
    method: 'POST',
    headers: { 'X-Api-Key': config.removeBg.apiKey },
    body: form,
    signal,
  });
  if (!res.ok) {
    throw new HttpError(502, 'REMOVEBG_ERROR', `remove.bg error ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

/** Runs a Replicate model and waits for completion. Returns the output URL(s). */
export async function runReplicate(model: string, input: Record<string, unknown>, signal?: AbortSignal) {
  if (!config.replicate.token || !model) {
    throw new NotConfiguredError(
      'AI video generation',
      'set REPLICATE_API_TOKEN and the model env var (REPLICATE_VIDEO_MODEL / REPLICATE_VIDEO_BG_MODEL)',
    );
  }
  const headers = { Authorization: `Bearer ${config.replicate.token}`, 'Content-Type': 'application/json' };
  const start = await fetch(`https://api.replicate.com/v1/models/${model}/predictions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ input }),
    signal,
  });
  if (!start.ok) throw new HttpError(502, 'REPLICATE_ERROR', `Replicate error ${start.status}: ${(await start.text()).slice(0, 200)}`);
  let pred = (await start.json()) as { id: string; status: string; output?: unknown; error?: string; urls: { get: string } };
  const deadline = Date.now() + 10 * 60_000;
  while (!['succeeded', 'failed', 'canceled'].includes(pred.status)) {
    if (Date.now() > deadline) throw new HttpError(504, 'REPLICATE_TIMEOUT', 'Video generation timed out');
    await new Promise((r) => setTimeout(r, 3000));
    if (signal?.aborted) throw new Error('aborted');
    const r = await fetch(pred.urls.get, { headers, signal });
    pred = (await r.json()) as typeof pred;
  }
  if (pred.status !== 'succeeded') throw new HttpError(502, 'REPLICATE_FAILED', pred.error ?? 'Generation failed');
  const out = Array.isArray(pred.output) ? pred.output : [pred.output];
  return out.filter((x): x is string => typeof x === 'string');
}
