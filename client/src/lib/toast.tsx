import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';

type Kind = 'success' | 'error' | 'info';
interface Toast { id: number; kind: Kind; text: string; ms: number; leaving?: boolean }
const Ctx = createContext<(kind: Kind, text: string) => void>(() => {});

const SuccessIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="toast-check" aria-hidden>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

function ToastItem({ t, onDone }: { t: Toast; onDone: (id: number, leaving: boolean) => void }) {
  const remaining = useRef(t.ms);
  const started = useRef(Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arm = useCallback(() => {
    started.current = Date.now();
    timer.current = setTimeout(() => onDone(t.id, true), remaining.current);
  }, [onDone, t.id]);
  useEffect(() => {
    arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [arm]);
  return (
    <div
      className={`toast toast-${t.kind} ${t.leaving ? 'leaving' : ''}`}
      role={t.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => {
        if (timer.current) clearTimeout(timer.current);
        remaining.current = Math.max(800, remaining.current - (Date.now() - started.current));
      }}
      onMouseLeave={arm}
    >
      <span className="toast-icon">{t.kind === 'success' ? <SuccessIcon /> : t.kind === 'error' ? <AlertTriangle size={17} /> : <Info size={17} />}</span>
      <span className="toast-text">{t.text}</span>
      <button className="icon-btn" aria-label="close" onClick={() => onDone(t.id, true)}>
        <X size={14} />
      </button>
      <span className="toast-bar" style={{ animationDuration: `${t.ms}ms` }} />
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Kind, text: string) => {
    const id = Date.now() + Math.random();
    const ms = kind === 'error' ? 7000 : 4200;
    setItems((s) => {
      // Collapse identical consecutive messages (e.g. repeated network errors).
      if (s.some((x) => x.text === text && x.kind === kind && !x.leaving)) return s;
      return [...s.slice(-3), { id, kind, text, ms }];
    });
  }, []);
  const done = useCallback((id: number, leaving: boolean) => {
    if (!leaving) return setItems((s) => s.filter((t) => t.id !== id));
    setItems((s) => s.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), 280);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => (
          <ToastItem key={t.id} t={t} onDone={done} />
        ))}
      </div>
    </Ctx.Provider>
  );
}
export const useToast = () => useContext(Ctx);
