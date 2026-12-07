import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiEvents } from './api';
import type { MediaItem } from './media';

export type SlotStatus = 'pending' | 'partial' | 'done' | 'error';
export interface Slot {
  index: number;
  status: SlotStatus;
  preview?: string;
  item?: MediaItem;
  error?: string;
}
export type JobStage = 'idle' | 'queued' | 'prompt' | 'render' | 'saving' | 'done' | 'error';

/**
 * Runs an image request (generate / edit / enhance / regenerate) against the streaming API and exposes
 * live state: per-image slots with progressive previews, the current stage, elapsed time and errors.
 */
export function useImageJob() {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [stage, setStage] = useState<JobStage>('idle');
  const [improvedPrompt, setImprovedPrompt] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const ctrl = useRef<AbortController | null>(null);
  const running = stage === 'queued' || stage === 'prompt' || stage === 'render' || stage === 'saving';

  useEffect(() => {
    if (!running || !startedAt) return;
    const t = setInterval(() => setElapsed(Date.now() - startedAt), 250);
    return () => clearInterval(t);
  }, [running, startedAt]);
  useEffect(() => () => ctrl.current?.abort(), []);

  const run = useCallback(async (path: string, body: Record<string, unknown>, n: number): Promise<MediaItem[]> => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setSlots(Array.from({ length: n }, (_, index) => ({ index, status: 'pending' })));
    setStage('queued');
    setImprovedPrompt(null);
    setError(null);
    setStartedAt(Date.now());
    setElapsed(0);
    let items: MediaItem[] = [];
    try {
      await apiEvents(
        path,
        body,
        (ev, d) => {
          if (ev === 'stage') setStage(d.stage as JobStage);
          else if (ev === 'prompt') setImprovedPrompt(d.prompt);
          else if (ev === 'partial')
            setSlots((s) => s.map((x) => (x.index === d.index && x.status !== 'done' ? { ...x, status: 'partial', preview: d.dataUrl } : x)));
          else if (ev === 'image') setSlots((s) => s.map((x) => (x.index === d.index ? { ...x, status: 'done', item: d.item } : x)));
          else if (ev === 'image_error') setSlots((s) => s.map((x) => (x.index === d.index ? { ...x, status: 'error', error: d.message } : x)));
          else if (ev === 'done') items = d.items ?? [];
        },
        { signal: c.signal },
      );
      if (ctrl.current !== c) return items;
      setStage('done');
      return items;
    } catch (e) {
      if (ctrl.current !== c) return [];
      if ((e as Error).name === 'AbortError') {
        setStage('idle');
        setSlots([]);
        return [];
      }
      const err = e instanceof ApiError ? e : new ApiError(0, 'UNKNOWN', (e as Error).message);
      setError(err);
      setStage('error');
      setSlots((s) => s.map((x) => (x.status === 'done' ? x : { ...x, status: 'error', error: err.message })));
      return [];
    }
  }, []);

  const cancel = useCallback(() => {
    ctrl.current?.abort();
    ctrl.current = null;
    setStage('idle');
    setSlots([]);
  }, []);

  const reset = useCallback(() => {
    setSlots([]);
    setStage('idle');
    setError(null);
    setImprovedPrompt(null);
  }, []);

  return { slots, stage, running, improvedPrompt, error, elapsed, run, cancel, reset, setSlots };
}

export const formatElapsed = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
