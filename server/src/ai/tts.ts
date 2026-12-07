import OpenAI from 'openai';
import { OpenAIRealtimeWebSocket } from 'openai/realtime/websocket';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';

/**
 * Text-to-speech for voice-overs.
 *
 * Two OpenAI back ends:
 *  - the Speech API (`gpt-4o-mini-tts`, `tts-1`…), which OpenAI shuts down on 2027-01-06;
 *  - the Realtime API (`gpt-realtime-2.1-mini`), OpenAI's replacement. The model is told to read the
 *    script verbatim and its own transcript is checked against the script, so a paraphrase is
 *    retried once and then reported as an error instead of being passed off as the voice-over.
 * When the configured Speech model is no longer available the Realtime model is used automatically.
 */

export const VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'] as const;
export type Voice = (typeof VOICES)[number];
const REALTIME_VOICES = new Set<string>(['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar']);
/** Speech-API-only voices mapped to the closest Realtime voice. */
const REALTIME_EQUIV: Record<string, string> = { fable: 'ballad', nova: 'marin', onyx: 'cedar' };

export interface SpeechResult {
  buf: Buffer;
  mime: 'audio/mpeg' | 'audio/wav';
  ext: 'mp3' | 'wav';
  model: string;
  /** What the voice model reports it said (Realtime only). */
  transcript?: string;
}

export interface SpeechOptions {
  /** Language of the text, used for delivery instructions. */
  lang?: 'ar' | 'en';
  /** Extra delivery guidance, e.g. "warm documentary narrator". */
  tone?: string;
  signal?: AbortSignal;
}

let client: OpenAI | null = null;
function oa() {
  if (!config.openai.enabled) {
    throw new NotConfiguredError('AI voice-over', 'set OPENAI_API_KEY on the server (voice-over uses OpenAI text-to-speech)');
  }
  client ??= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

export const isRealtimeModel = (m: string) => /^gpt-(realtime|audio)/.test(m);

const languageName = (lang?: string) => (lang === 'en' ? 'English' : lang === 'ar' ? 'Modern Standard Arabic' : 'the language of the text');

function deliveryInstructions(o: SpeechOptions) {
  return [
    `Speak in ${languageName(o.lang)} with clear, natural pronunciation and a steady, engaging pace.`,
    o.tone ? `Delivery: ${o.tone}.` : 'Delivery: a warm, professional voice-over narrator.',
  ].join(' ');
}

/** Speech API path (deprecated by OpenAI, shut down on 2027-01-06). */
async function speechApi(text: string, voice: string, model: string, o: SpeechOptions): Promise<SpeechResult> {
  const res = await oa().audio.speech.create(
    {
      model,
      voice: voice as Voice,
      input: text,
      response_format: 'mp3',
      ...(model.startsWith('gpt-4o-mini-tts') ? { instructions: deliveryInstructions(o) } : {}),
    },
    { signal: o.signal },
  );
  return { buf: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg', ext: 'mp3', model };
}

/** Wraps raw 16-bit little-endian mono PCM in a WAV container. */
export function pcmToWav(pcm: Buffer, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Word-level similarity between the script and what the voice model says it spoke (0..1). */
export function scriptSimilarity(script: string, spoken: string) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[ً-ْٰـ]/g, '') // Arabic diacritics + tatweel
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
  const a = words(script);
  const b = words(spoken);
  if (!a.length) return 1;
  if (!b.length) return 0;
  const count = new Map<string, number>();
  for (const w of b) count.set(w, (count.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of a) {
    const n = count.get(w) ?? 0;
    if (n > 0) {
      hit++;
      count.set(w, n - 1);
    }
  }
  // Penalise additions as well as omissions.
  return (2 * hit) / (a.length + b.length);
}

/** Realtime API path: one short session per script, PCM 24 kHz collected into a WAV file. */
function realtimeOnce(text: string, voice: string, model: string, o: SpeechOptions): Promise<SpeechResult> {
  const v = REALTIME_VOICES.has(voice) ? voice : (REALTIME_EQUIV[voice] ?? 'marin');
  const rt = new OpenAIRealtimeWebSocket(
    { model, ...(config.openai.realtimeUrl ? { buildRealtimeURL: () => new URL(`${config.openai.realtimeUrl}?model=${encodeURIComponent(model)}`) } : {}) },
    oa(),
  );
  return new Promise<SpeechResult>((resolve, reject) => {
    const pcm: Buffer[] = [];
    let transcript = '';
    let settled = false;
    const timer = setTimeout(() => fail(new HttpError(504, 'TTS_TIMEOUT', 'The voice service took too long to respond.')), Math.max(60_000, text.length * 300));
    const cleanup = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      try {
        rt.close({ code: 1000, reason: 'done' });
      } catch {
        /* already closed */
      }
    };
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(e);
    };
    const onAbort = () => fail(new HttpError(499, 'CANCELLED', 'Request cancelled'));
    if (o.signal?.aborted) return onAbort();
    o.signal?.addEventListener('abort', onAbort);

    rt.on('error', (err) => fail(new HttpError(502, 'TTS_ERROR', `Voice service error: ${err.message}`)));
    // The SDK only re-emits `close` in reconnect mode, so listen on the socket itself.
    rt.socket.addEventListener('close', (ev) =>
      fail(new HttpError(502, 'TTS_ERROR', `The voice service closed the connection before the voice-over was complete${ev.code && ev.code !== 1000 ? ` (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ''})` : ''}.`)),
    );
    rt.socket.addEventListener('open', () => {
      rt.send({
        type: 'session.update',
        session: {
          type: 'realtime',
          output_modalities: ['audio'],
          instructions: [
            'You are a professional voice-over artist and a text-to-speech engine.',
            'The user message contains a script between <script> tags. Read the script aloud exactly as written, word for word, from beginning to end.',
            'Never add, skip, translate, summarise or change words. Never greet, answer, comment or ask questions. Do not read the tags.',
            deliveryInstructions(o),
          ].join('\n'),
          audio: { output: { voice: v, format: { type: 'audio/pcm', rate: 24000 } } },
        },
      });
      rt.send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<script>\n${text}\n</script>` }] } });
      rt.send({ type: 'response.create' });
    });
    rt.on('response.output_audio.delta', (e) => pcm.push(Buffer.from(e.delta, 'base64')));
    rt.on('response.output_audio_transcript.delta', (e) => {
      transcript += e.delta;
    });
    rt.on('response.done', (e) => {
      const status = e.response?.status;
      if (status && status !== 'completed') return fail(new HttpError(502, 'TTS_INCOMPLETE', `The voice-over was not completed (${status}).`));
      if (!pcm.length) return fail(new HttpError(502, 'TTS_EMPTY', 'The voice service returned no audio.'));
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ buf: pcmToWav(Buffer.concat(pcm)), mime: 'audio/wav', ext: 'wav', model, transcript });
    });
  });
}

async function realtimeSpeech(text: string, voice: string, model: string, o: SpeechOptions): Promise<SpeechResult> {
  let last: SpeechResult | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await realtimeOnce(text, voice, model, o);
    if (!r.transcript || scriptSimilarity(text, r.transcript) >= 0.8) return r;
    last = r;
  }
  throw new HttpError(
    502,
    'TTS_MISMATCH',
    `The voice model did not read the script word for word (it said: "${(last?.transcript ?? '').slice(0, 120)}…"). Try again or shorten the text.`,
  );
}

/** A Speech API model that OpenAI has retired (or that this account cannot use any more). */
const modelGone = (err: unknown) =>
  err instanceof OpenAI.APIError && (err.status === 404 || err.status === 410 || (err.status === 400 && /model|deprecat|shut ?down|not (supported|available)/i.test(err.message)));

function friendly(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof OpenAI.APIUserAbortError) throw new HttpError(499, 'CANCELLED', 'Request cancelled');
  if (err instanceof OpenAI.APIError) {
    if (err.status === 401 || err.status === 403) throw new HttpError(502, 'TTS_AUTH', 'The voice service rejected the server API key. The administrator needs to check OPENAI_API_KEY.');
    if (err.status === 429) throw new HttpError(503, 'TTS_BUSY', 'The voice service is busy or the account limit was reached. Please try again in a minute.');
    throw new HttpError(502, 'TTS_ERROR', `Voice service error (${err.status ?? 'network'}): ${err.message}`);
  }
  throw err;
}

/** Generates speech for one script. Long scripts should be split by the caller (≈4000 characters max). */
export async function synthesizeSpeech(text: string, voice: string, o: SpeechOptions = {}): Promise<SpeechResult> {
  const input = text.trim().slice(0, 4000);
  if (!input) throw new HttpError(400, 'TTS_EMPTY_TEXT', 'There is no text to speak.');
  const model = config.openai.ttsModel;
  try {
    if (isRealtimeModel(model)) return await realtimeSpeech(input, voice, model, o);
    try {
      return await speechApi(input, voice, model, o);
    } catch (err) {
      if (!modelGone(err)) throw err;
      return await realtimeSpeech(input, voice, config.openai.realtimeTtsModel, o);
    }
  } catch (err) {
    friendly(err);
  }
}
