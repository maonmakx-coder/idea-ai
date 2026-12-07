export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Listener = (e: ApiError) => void;
const listeners = new Set<Listener>();
/** Global subscription to API errors (quota exhausted, not configured, premium required...). */
export const onApiError = (l: Listener) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const usageListeners = new Set<() => void>();
export const onUsageChanged = (l: () => void) => {
  usageListeners.add(l);
  return () => {
    usageListeners.delete(l);
  };
};
export const emitUsageChanged = () => usageListeners.forEach((l) => l());

async function toError(res: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string } & Record<string, unknown> } = {};
  try {
    body = await res.json();
  } catch {
    /* non-JSON */
  }
  const { code = 'HTTP_' + res.status, message = res.statusText || 'Request failed', ...rest } = body.error ?? {};
  return new ApiError(res.status, code, message, rest);
}

export interface RequestOpts {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  /** Marks a request as an AI operation: sends an idempotency key and refreshes the usage counter afterwards. */
  ai?: boolean;
  silent?: boolean;
}

export async function api<T = unknown>(path: string, opts: RequestOpts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (opts.ai) headers['Idempotency-Key'] = crypto.randomUUID();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, signal: opts.signal, credentials: 'same-origin' });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    const err = new ApiError(0, 'NETWORK', 'Network error — check your connection');
    if (!opts.silent) listeners.forEach((l) => l(err));
    throw err;
  } finally {
    if (opts.ai) setTimeout(emitUsageChanged, 50);
  }
  if (!res.ok) {
    const err = await toError(res);
    if (!opts.silent) listeners.forEach((l) => l(err));
    throw err;
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** POST that returns a Server-Sent Events stream (chat). */
export async function apiStream(
  path: string,
  body: unknown,
  handlers: { onDelta: (t: string) => void; signal?: AbortSignal },
) {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify(body),
    signal: handlers.signal,
  });
  try {
    if (!res.ok) {
      const err = await toError(res);
      listeners.forEach((l) => l(err));
      throw err;
    }
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = /^event: (.*)$/m.exec(chunk)?.[1];
        const data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (!ev || !data) continue;
        const parsed = JSON.parse(data);
        if (ev === 'delta') handlers.onDelta(parsed.text);
        if (ev === 'error') {
          const err = new ApiError(500, parsed.code, parsed.message);
          listeners.forEach((l) => l(err));
          throw err;
        }
      }
    }
  } finally {
    emitUsageChanged();
  }
}

const SSE_STATUS: Record<string, number> = { QUOTA_EXCEEDED: 429, TOO_MANY_PENDING: 429, NOT_CONFIGURED: 503, CONTENT_BLOCKED: 422, CANCELLED: 499, PREMIUM_REQUIRED: 402 };

/**
 * POST that streams named Server-Sent Events (image generation, chat actions, video jobs...).
 * Errors before the stream opens arrive as normal JSON errors; errors inside the stream arrive as an
 * `error` event. Both are raised as ApiError and broadcast to the global notice handler.
 */
export async function apiEvents(
  path: string,
  body: unknown,
  onEvent: (event: string, data: any) => void,
  opts: { signal?: AbortSignal; silent?: boolean } = {},
): Promise<void> {
  const notify = (err: ApiError) => {
    if (!opts.silent) listeners.forEach((l) => l(err));
  };
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(body),
      signal: opts.signal,
      credentials: 'same-origin',
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    const err = new ApiError(0, 'NETWORK', 'Network error — check your connection');
    notify(err);
    throw err;
  }
  try {
    if (!res.ok) {
      const err = await toError(res);
      notify(err);
      throw err;
    }
    if (!(res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      onEvent('done', await res.json());
      return;
    }
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = /^event: (.*)$/m.exec(chunk)?.[1];
        const data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (!ev || !data) continue;
        const parsed = JSON.parse(data);
        if (ev === 'error') {
          const { code = 'INTERNAL', message = 'Something went wrong', ...rest } = parsed as { code?: string; message?: string };
          const err = new ApiError(SSE_STATUS[code] ?? 500, code, message, rest);
          notify(err);
          throw err;
        }
        onEvent(ev, parsed);
      }
    }
  } finally {
    emitUsageChanged();
  }
}

export async function uploadFiles(files: File[] | FileList): Promise<UploadedFile[]> {
  const fd = new FormData();
  Array.from(files).forEach((f) => fd.append('files', f));
  const r = await api<{ files: UploadedFile[] }>('/files', { body: fd });
  return r.files;
}

export interface UploadedFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: string;
  url: string;
  createdAt: number;
}

export interface Project<T = any> {
  id: string;
  type: string;
  /** For video projects: 'ai-video' (AI Video Generator) or null (video editor). */
  subtype?: string | null;
  title: string;
  thumbnail: string | null;
  publishedSlug: string | null;
  createdAt: number;
  updatedAt: number;
  data: T;
}

export interface ProjectFile {
  path: string;
  content: string;
}
