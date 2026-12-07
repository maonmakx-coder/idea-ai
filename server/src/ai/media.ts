import OpenAI, { toFile } from 'openai';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';
import { editImages, generateImages } from './images.js';
import { synthesizeSpeech } from './tts.js';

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

/** Single-image helpers kept for the design routes; both use the shared GPT Image engine (current model). */
export async function generateImage(prompt: string, size: ImageSize, signal?: AbortSignal): Promise<Buffer> {
  const [img] = await generateImages({ prompt, n: 1, aspect: size, quality: 'high', signal });
  return img.buf;
}

export async function editImage(image: Buffer, mime: string, prompt: string, size: ImageSize, signal?: AbortSignal): Promise<Buffer> {
  const [img] = await editImages({ images: [{ buf: image, mime }], prompt, n: 1, aspect: size, quality: 'high', signal });
  return img.buf;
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

export { VOICES } from './tts.js';

/** Voice-over for the editor: returns the audio and its real format (MP3 from the Speech API, WAV from the Realtime API). */
export async function textToSpeech(text: string, voice: string, signal?: AbortSignal, lang?: 'ar' | 'en') {
  return synthesizeSpeech(text, voice, { signal, lang });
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

export { runReplicate } from './replicate.js';
