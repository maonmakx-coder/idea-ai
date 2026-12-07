import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

/** Server capabilities from /api/status: which AI providers and tools are configured on the secure server. */
export interface ServerStatus {
  ai: { text: boolean; images: boolean; audio: boolean; removeBg: boolean; video: boolean; videoProvider?: string | null; imageModel?: string | null };
  tools: { ffmpeg: boolean; dotnet: boolean; serverBuilds: boolean };
  auth: { google: boolean };
  payments: { enabled: boolean; testMode: boolean; webhook: boolean };
  quota: { freeOps: number; windowHours: number; premiumOps: number };
  video?: { maxClipSeconds: number; maxStorySeconds: number; motion: boolean };
}

const Ctx = createContext<{ status: ServerStatus | null; refresh: () => Promise<void> }>({ status: null, refresh: async () => {} });

export function StatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<ServerStatus>('/status', { silent: true }));
    } catch {
      /* offline: keep previous */
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return <Ctx.Provider value={{ status, refresh }}>{children}</Ctx.Provider>;
}
export const useStatus = () => useContext(Ctx);
