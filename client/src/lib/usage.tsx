import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, onUsageChanged } from './api';
import { useAuth } from './auth';

export interface Usage {
  plan: 'free' | 'premium';
  limit: number;
  used: number;
  remaining: number;
  pending: number;
  windowStart: number | null;
  resetAt: number | null;
  windowHours: number;
  serverTime: number;
}

interface UsageCtx {
  usage: Usage | null;
  /** Milliseconds until the quota window resets (based on server time). */
  msLeft: number | null;
  refresh: () => Promise<void>;
}
const Ctx = createContext<UsageCtx>({ usage: null, msLeft: null, refresh: async () => {} });

export function UsageProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [msLeft, setMsLeft] = useState<number | null>(null);
  const skew = useRef(0);

  const refresh = useCallback(async () => {
    if (!user) return setUsage(null);
    try {
      const r = await api<{ usage: Usage }>('/account/usage', { silent: true });
      skew.current = r.usage.serverTime - Date.now();
      setUsage(r.usage);
    } catch {
      /* ignore */
    }
  }, [user]);

  useEffect(() => {
    void refresh();
    const off = onUsageChanged(() => void refresh());
    const poll = setInterval(() => void refresh(), 60_000);
    return () => {
      off();
      clearInterval(poll);
    };
  }, [refresh]);

  // Live countdown; when it reaches zero, re-fetch so the server-side reset is reflected without reload.
  useEffect(() => {
    if (!usage?.resetAt) return setMsLeft(null);
    let fired = false;
    const tick = () => {
      const left = usage.resetAt! - (Date.now() + skew.current);
      setMsLeft(Math.max(0, left));
      if (left <= 0 && !fired) {
        fired = true;
        setTimeout(() => void refresh(), 1000);
      }
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [usage?.resetAt, refresh]);

  return <Ctx.Provider value={{ usage, msLeft, refresh }}>{children}</Ctx.Provider>;
}
export const useUsage = () => useContext(Ctx);

export function formatCountdown(ms: number) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
