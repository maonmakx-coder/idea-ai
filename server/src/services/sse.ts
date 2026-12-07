import type { Response } from 'express';
import { HttpError } from '../errors.js';

/**
 * Server-Sent Events over a POST response, opened lazily: errors raised before the first event
 * (not configured, quota, validation) still go out as normal JSON errors with the right HTTP status.
 */
export function lazySse(res: Response) {
  let open = false;
  let ping: ReturnType<typeof setInterval> | null = null;
  const ensure = () => {
    if (open) return;
    open = true;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    // Keeps proxies from closing a long generation as idle.
    ping = setInterval(() => res.writableEnded || res.write(': ping\n\n'), 15_000);
    res.on('close', () => ping && clearInterval(ping));
  };
  return {
    get open() {
      return open;
    },
    send(event: string, data: unknown) {
      ensure();
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    /** Reports an error: as an SSE event once the stream is open, otherwise rethrows for the JSON error handler. */
    fail(err: unknown) {
      if (!open) throw err;
      const e = err instanceof HttpError ? err : null;
      this.send('error', {
        code: e?.code ?? 'INTERNAL',
        message: e?.message ?? 'Something went wrong. Please try again.',
        ...(e?.details ?? {}),
      });
      this.end();
    },
    end() {
      if (ping) clearInterval(ping);
      if (open && !res.writableEnded) res.end();
    },
  };
}
export type Sse = ReturnType<typeof lazySse>;
