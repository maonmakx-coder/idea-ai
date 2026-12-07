import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';

/**
 * Replicate HTTP API: runs a hosted model ("owner/name" or "owner/name:version") and reads its input
 * schema, so one integration works with whichever video model the administrator picks on replicate.com.
 */

interface Prediction {
  id: string;
  status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled' | string;
  output?: unknown;
  error?: string | null;
  urls?: { get?: string; cancel?: string };
}

const headers = () => ({ Authorization: `Bearer ${config.replicate.token}`, 'Content-Type': 'application/json' });

function requireToken(feature: string, model: string, envName: string) {
  if (!config.replicate.token || !model) {
    throw new NotConfiguredError(feature, `set REPLICATE_API_TOKEN and ${envName} (a model from replicate.com, "owner/name") on the server`);
  }
}

async function replicateError(res: Response) {
  const text = (await res.text()).slice(0, 300);
  if (res.status === 401 || res.status === 403) return new HttpError(502, 'REPLICATE_AUTH', 'Replicate rejected the server token. The administrator needs to check REPLICATE_API_TOKEN.');
  if (res.status === 404) return new HttpError(502, 'REPLICATE_MODEL', 'The configured Replicate model was not found. The administrator should check the model name on replicate.com.');
  if (res.status === 402) return new HttpError(502, 'REPLICATE_BILLING', 'The Replicate account has no credit left. The administrator needs to add billing on replicate.com.');
  if (res.status === 429) return new HttpError(503, 'REPLICATE_BUSY', 'Replicate is rate limiting requests. Please try again in a minute.');
  if (res.status === 422) return new HttpError(422, 'REPLICATE_INPUT', `The video model rejected the input: ${text}`);
  return new HttpError(502, 'REPLICATE_ERROR', `Replicate error ${res.status}: ${text}`);
}

const cancelled = () => new HttpError(499, 'CANCELLED', 'Request cancelled');
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/** Poll / cancel URLs from a prediction, kept on the configured API origin so the token never goes elsewhere. */
function apiUrl(candidate: string | undefined, fallback: string) {
  try {
    if (candidate && new URL(candidate).origin === new URL(config.replicate.apiBase).origin) return candidate;
  } catch {
    /* malformed */
  }
  return fallback;
}

/** Starts a prediction and waits for it to finish. Returns the output URL(s). */
export async function runReplicate(
  model: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  opts: { feature?: string; envName?: string; timeoutMs?: number; onStatus?: (status: string) => void } = {},
) {
  requireToken(opts.feature ?? 'AI video generation', model, opts.envName ?? 'REPLICATE_VIDEO_MODEL');
  const base = config.replicate.apiBase;
  const [name, version] = model.split(':');
  const url = version ? `${base}/v1/predictions` : `${base}/v1/models/${name}/predictions`;
  const start = await fetch(url, {
    method: 'POST',
    // Ask Replicate to hold the request until the prediction finishes (up to 60 s), then poll.
    headers: { ...headers(), Prefer: 'wait=55' },
    body: JSON.stringify(version ? { version, input } : { input }),
    signal,
  });
  if (!start.ok) throw await replicateError(start);
  let pred = (await start.json()) as Prediction;
  const deadline = Date.now() + (opts.timeoutMs ?? 15 * 60_000);
  let status = '';
  while (!['succeeded', 'failed', 'canceled'].includes(pred.status)) {
    if (pred.status !== status) opts.onStatus?.((status = pred.status));
    const cancelUrl = apiUrl(pred.urls?.cancel, `${base}/v1/predictions/${pred.id}/cancel`);
    if (Date.now() > deadline) {
      void fetch(cancelUrl, { method: 'POST', headers: headers() }).catch(() => undefined);
      throw new HttpError(504, 'REPLICATE_TIMEOUT', 'The video model took too long to respond.');
    }
    try {
      await sleep(config.replicate.pollMs, signal);
    } catch (e) {
      void fetch(cancelUrl, { method: 'POST', headers: headers() }).catch(() => undefined);
      throw e;
    }
    const r = await fetch(apiUrl(pred.urls?.get, `${base}/v1/predictions/${pred.id}`), { headers: headers(), signal });
    if (!r.ok) throw await replicateError(r);
    pred = (await r.json()) as Prediction;
  }
  if (pred.status !== 'succeeded') {
    const msg = pred.error ?? 'Generation failed';
    if (/nsfw|safety|sensitive|flagged|policy/i.test(msg)) throw new HttpError(422, 'CONTENT_BLOCKED', 'The video model declined this scene under its safety policy. Please rephrase it.');
    throw new HttpError(502, 'REPLICATE_FAILED', msg);
  }
  const out = Array.isArray(pred.output) ? pred.output : [pred.output];
  return out.filter((x): x is string => typeof x === 'string');
}

/** Downloads a model output (Replicate delivery URLs need no credentials). */
export async function downloadOutput(url: string, signal?: AbortSignal, maxBytes = 512 * 1024 * 1024) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new HttpError(502, 'REPLICATE_DOWNLOAD', `Could not download the generated file (${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(502, 'REPLICATE_DOWNLOAD', 'The generated file is too large.');
  return buf;
}

// ---------------- input schema introspection ----------------

interface JsonSchema {
  type?: string;
  enum?: unknown[];
  allOf?: { $ref?: string }[];
  $ref?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  format?: string;
  description?: string;
  'x-order'?: number;
}

export interface VideoModelInfo {
  model: string;
  promptKey: string;
  imageKey?: string;
  lastImageKey?: string;
  durationKey?: string;
  /** Allowed clip lengths in seconds (enum), or a [min, max] range. */
  durations?: number[];
  durationRange?: [number, number];
  /** The model's own values for `durations` (e.g. 5 or "5s"), in the same order. */
  durationValues?: unknown[];
  durationIsFrames?: boolean;
  /** Frame rate used to convert seconds to a frame count when the model takes frames. */
  fps?: number;
  defaultSeconds: number;
  aspectKey?: string;
  aspects?: string[];
  resolutionKey?: string;
  resolutions?: string[];
  audioKey?: string;
  negativeKey?: string;
  fpsKey?: string;
}

const cache = new Map<string, { at: number; info: VideoModelInfo }>();

function resolve(root: { components?: { schemas?: Record<string, JsonSchema> } }, s: JsonSchema): JsonSchema {
  const ref = s.$ref ?? s.allOf?.find((x) => x.$ref)?.$ref;
  if (!ref) return s;
  const target = root.components?.schemas?.[ref.split('/').pop() ?? ''] ?? {};
  return { ...target, ...s, enum: s.enum ?? target.enum, type: s.type ?? target.type };
}

const pick = (props: Record<string, JsonSchema>, names: string[]) => names.find((n) => n in props);

/** Reads the model's OpenAPI input schema and maps our concepts (prompt, first frame, duration…) to its field names. */
export async function videoModelInfo(model = config.replicate.videoModel, signal?: AbortSignal): Promise<VideoModelInfo> {
  requireToken('AI video generation', model, 'REPLICATE_VIDEO_MODEL');
  const hit = cache.get(model);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.info;
  const [name, version] = model.split(':');
  const base = config.replicate.apiBase;
  const res = await fetch(version ? `${base}/v1/models/${name}/versions/${version}` : `${base}/v1/models/${name}`, { headers: headers(), signal });
  if (!res.ok) throw await replicateError(res);
  const j = (await res.json()) as { latest_version?: { openapi_schema?: unknown }; openapi_schema?: unknown };
  const root = (version ? j.openapi_schema : j.latest_version?.openapi_schema) as { components?: { schemas?: Record<string, JsonSchema> } } | undefined;
  const input = root?.components?.schemas?.Input as { properties?: Record<string, JsonSchema> } | undefined;
  const props = input?.properties ?? {};
  if (!Object.keys(props).length) throw new HttpError(502, 'REPLICATE_SCHEMA', 'Could not read the video model’s inputs from Replicate.');
  const full = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, resolve(root!, v)]));

  const promptKey = pick(full, ['prompt', 'text', 'text_prompt', 'caption']);
  if (!promptKey) throw new HttpError(502, 'REPLICATE_SCHEMA', 'The configured Replicate model has no text prompt input, so it cannot be used for text-to-video.');
  const imageKey = pick(full, ['image', 'start_image', 'first_frame_image', 'first_frame', 'input_image', 'image_url', 'init_image']);
  const lastImageKey = pick(full, ['last_frame_image', 'end_image', 'last_frame', 'last_image', 'tail_image']);
  const durationKey = pick(full, ['duration', 'seconds', 'duration_seconds', 'video_length', 'length']);
  const framesKey = durationKey ? undefined : pick(full, ['num_frames', 'frames']);
  const fpsKey = pick(full, ['fps', 'frames_per_second', 'frame_rate']);
  const aspectKey = pick(full, ['aspect_ratio', 'aspect', 'ratio']);
  const resolutionKey = pick(full, ['resolution', 'quality']);
  const audioKey = pick(full, ['generate_audio', 'audio', 'with_audio', 'enable_audio']);
  const negativeKey = pick(full, ['negative_prompt']);

  const info: VideoModelInfo = { model, promptKey, imageKey, lastImageKey, fpsKey, negativeKey, defaultSeconds: 5 };
  const dk = durationKey ?? framesKey;
  if (dk) {
    const d = full[dk];
    info.durationKey = dk;
    info.durationIsFrames = Boolean(framesKey);
    const fps = Number(fpsKey ? full[fpsKey].default : 24) || 24;
    const toSec = (v: unknown) => (framesKey ? Number(v) / fps : Number(String(v).replace(/s$/, '')));
    if (framesKey) info.fps = fps;
    if (d.enum?.length) {
      const options = d.enum
        .map((v) => ({ v, s: toSec(v) }))
        .filter((o) => Number.isFinite(o.s) && o.s > 0)
        .sort((a, b) => a.s - b.s);
      info.durations = options.map((o) => o.s);
      info.durationValues = options.map((o) => o.v);
    }
    else if (d.minimum !== undefined || d.maximum !== undefined) info.durationRange = [toSec(d.minimum ?? 1), toSec(d.maximum ?? d.default ?? 10)];
    const def = d.default !== undefined ? toSec(d.default) : info.durations?.[0] ?? info.durationRange?.[1];
    if (def && Number.isFinite(def)) info.defaultSeconds = def;
  }
  if (aspectKey) {
    info.aspectKey = aspectKey;
    info.aspects = full[aspectKey].enum?.map(String);
  }
  if (resolutionKey && full[resolutionKey].enum?.length) {
    info.resolutionKey = resolutionKey;
    info.resolutions = full[resolutionKey].enum!.map(String);
  }
  if (audioKey && full[audioKey].type === 'boolean') info.audioKey = audioKey;
  cache.set(model, { at: Date.now(), info });
  return info;
}

/** The shortest allowed clip length that covers `seconds` (or the longest available). */
export function clipLengthFor(info: VideoModelInfo, seconds: number) {
  if (info.durations?.length) return info.durations.find((d) => d >= seconds - 0.05) ?? info.durations[info.durations.length - 1];
  if (info.durationRange) return Math.min(info.durationRange[1], Math.max(info.durationRange[0], Math.ceil(seconds)));
  return info.defaultSeconds;
}

/** The longest single clip the model can make. */
export function maxClipSeconds(info: VideoModelInfo) {
  return info.durations?.[info.durations.length - 1] ?? info.durationRange?.[1] ?? info.defaultSeconds;
}

/** Builds the model input for one scene. */
export function clipInput(info: VideoModelInfo, o: { prompt: string; seconds: number; aspect: string; image?: string; resolution?: number }) {
  const input: Record<string, unknown> = { [info.promptKey]: o.prompt };
  if (info.durationKey) {
    if (info.durationIsFrames) input[info.durationKey] = Math.round(o.seconds * (info.fps ?? 24));
    else if (info.durations?.length) {
      const i = info.durations.indexOf(o.seconds);
      const k = i >= 0 ? i : info.durations.length - 1;
      input[info.durationKey] = info.durationValues?.[k] ?? info.durations[k];
    } else input[info.durationKey] = Math.round(o.seconds);
  }
  if (info.aspectKey && (!info.aspects || info.aspects.includes(o.aspect))) input[info.aspectKey] = o.aspect;
  if (o.image && info.imageKey) input[info.imageKey] = o.image;
  if (info.audioKey) input[info.audioKey] = false;
  if (info.negativeKey) input[info.negativeKey] = 'text, subtitles, captions, watermark, logo, letters, distorted faces, low quality';
  if (info.resolutionKey && info.resolutions?.length) {
    const want = `${o.resolution ?? 720}p`;
    const r = info.resolutions.find((x) => x.toLowerCase() === want) ?? info.resolutions.find((x) => /720/.test(x)) ?? undefined;
    if (r) input[info.resolutionKey] = r;
  }
  return input;
}
