import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ElementType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Loader2, Sparkles, UploadCloud, X } from 'lucide-react';
import { observeReveal } from '../lib/fx';

export function Button({
  variant = 'primary',
  loading,
  icon,
  children,
  className = '',
  size,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'gold'; loading?: boolean; icon?: ReactNode; size?: 'sm' | 'lg' | 'xl' }) {
  return (
    <button
      {...rest}
      className={`btn btn-${variant} ${size ? `btn-${size}` : ''} ${loading ? 'is-loading' : ''} ${className}`}
      disabled={loading || disabled}
      aria-busy={loading || undefined}
    >
      {loading ? <Loader2 className="spin" size={16} /> : icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export const Spinner = ({ size = 20 }: { size?: number }) => <Loader2 className="spin" size={size} />;

export function Card({ children, className = '', title, actions, style }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode; style?: CSSProperties }) {
  return (
    <section className={`card ${className}`} style={style}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h3>{title}</h3>}
          {actions && <div className="row gap-s wrap">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** Tabs with an animated sliding indicator. */
export function Tabs<T extends string>({ tabs, value, onChange, className = '' }: { tabs: { id: T; label: string; icon?: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const active = el.querySelector<HTMLElement>('.tab.active');
      if (active) setInd({ x: active.offsetLeft, w: active.offsetWidth });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, tabs.length, tabs.map((t) => t.label).join('|')]);
  return (
    <div className={`tabs ${ind ? 'ready' : ''} ${className}`} role="tablist" ref={wrap}>
      <span className="tab-ind" style={ind ? { transform: `translateX(${ind.x - 4}px)`, width: ind.w, left: 4 } : undefined} />
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={`tab ${value === t.id ? 'active' : ''}`} onClick={() => onChange(t.id)}>
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: ReactNode; title?: string }[]; value: T; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} title={o.title} className={value === o.id ? 'active' : ''} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

let openModals = 0;

/**
 * Animated modal rendered in a portal (so transformed/blurred ancestors never trap it).
 * Plays an exit animation before unmounting; Escape and backdrop clicks close it.
 */
export function Modal({ open, onClose, title, children, wide, size, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; size?: 'xl'; footer?: ReactNode }) {
  const [phase, setPhase] = useState<'open' | 'closing' | 'closed'>(open ? 'open' : 'closed');
  if (open && phase !== 'open') setPhase('open');
  if (!open && phase === 'open') setPhase('closing');
  const last = useRef({ title, children, footer });
  if (open) last.current = { title, children, footer };
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (phase !== 'closing') return;
    const t = setTimeout(() => setPhase('closed'), 210);
    return () => clearTimeout(t);
  }, [phase]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    openModals++;
    document.body.classList.add('modal-open');
    requestAnimationFrame(() => {
      const focusable = dialog.current?.querySelector<HTMLElement>('[autofocus], input, textarea, select, button:not(.modal-x)');
      (focusable ?? dialog.current)?.focus({ preventScroll: true });
    });
    return () => {
      document.removeEventListener('keydown', onKey);
      openModals = Math.max(0, openModals - 1);
      if (!openModals) document.body.classList.remove('modal-open');
      prev?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (phase === 'closed') return null;
  const view = open ? { title, children, footer } : last.current;
  return createPortal(
    <div className={`modal-backdrop ${phase === 'closing' ? 'closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} className={`modal ${wide ? 'modal-wide' : ''} ${size === 'xl' ? 'modal-xl' : ''}`} role="dialog" aria-modal="true">
        <header className="modal-head">
          <h3>{view.title}</h3>
          <button className="icon-btn modal-x" onClick={onClose} aria-label="close">
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{view.children}</div>
        {view.footer && <div className="modal-foot">{view.footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Empty({ icon, title, text, action }: { icon?: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <h4>{title}</h4>
      {text && <p className="muted">{text}</p>}
      {action}
    </div>
  );
}

export function PageHeader({ icon, title, subtitle, actions, color, grad }: { icon?: ReactNode; title: string; subtitle?: string; actions?: ReactNode; color?: string; grad?: string }) {
  return (
    <div className="page-header" style={{ ['--tool' as string]: color, ['--tool-grad' as string]: grad }}>
      <div className="row gap">
        {icon && <div className="page-icon">{icon}</div>}
        <div>
          <h1>{title}</h1>
          {subtitle && <p className="muted">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="row gap-s wrap">{actions}</div>}
    </div>
  );
}

export function Badge({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'success' | 'warn' | 'danger' | 'brand' | 'gold' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** Determinate (value 0..100) or indeterminate progress bar. */
export function Progress({ value, label, detail }: { value?: number | null; label?: ReactNode; detail?: ReactNode }) {
  const indeterminate = value === undefined || value === null;
  const pct = indeterminate ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div>
      {(label || detail || !indeterminate) && (
        <div className="progress-label">
          <span>{label}</span>
          <strong>{detail ?? (indeterminate ? '' : `${Math.round(pct)}%`)}</strong>
        </div>
      )}
      <div className={`progress ${indeterminate ? 'progress-indeterminate' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={indeterminate ? undefined : Math.round(pct)}>
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Branded "AI is working" state with optional cycling step messages. */
export function AiLoader({ label, steps, icon }: { label: ReactNode; steps?: string[]; icon?: ReactNode }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!steps?.length) return;
    setI(0);
    const t = setInterval(() => setI((x) => Math.min(x + 1, steps.length - 1)), 2600);
    return () => clearInterval(t);
  }, [steps?.join('|')]);
  return (
    <div className="ai-loader" role="status" aria-live="polite">
      <div className="ai-orb">
        <span className="ai-orb-ring" />
        <span className="ai-orb-ring r2" />
        <div className="ai-orb-core">{icon ?? <Sparkles size={22} />}</div>
      </div>
      <div className="ai-loader-text">{label}</div>
      {steps?.length ? (
        <div className="ai-loader-steps">
          <span key={i} className="ai-step">
            <span className="dots"><i /><i /><i /></span> {steps[i]}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function Skeleton({ h = 16, w = '100%', r, style }: { h?: number | string; w?: number | string; r?: number; style?: CSSProperties }) {
  return <div className="skeleton" style={{ height: h, width: w, borderRadius: r, ...style }} />;
}

export function InlineError({ children }: { children: ReactNode }) {
  return (
    <div className="inline-error" role="alert">
      <AlertTriangle size={18} />
      <div>{children}</div>
    </div>
  );
}

export function SuccessNote({ children }: { children: ReactNode }) {
  return (
    <div className="notice notice-success row gap-s" role="status">
      <CheckCircle2 size={18} className="text-success" />
      <div>{children}</div>
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="row gap-s" style={{ cursor: 'pointer' }}>
      <span className="switch">
        <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
        <span />
      </span>
      {label && <span className="small">{label}</span>}
    </label>
  );
}

/** Click-or-drop file picker. */
export function Dropzone({ accept, multiple, onFiles, title, hint, icon, disabled }: { accept?: string; multiple?: boolean; onFiles: (files: File[]) => void; title: string; hint?: string; icon?: ReactNode; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`dropzone ${over ? 'over' : ''}`}
      role="button"
      tabIndex={0}
      aria-disabled={disabled}
      onClick={() => !disabled && input.current?.click()}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !disabled && input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (disabled) return;
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
    >
      <div className="dropzone-icon">{icon ?? <UploadCloud size={26} />}</div>
      <strong>{title}</strong>
      {hint && <span className="small">{hint}</span>}
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </div>
  );
}

/** Fades/slides children in when scrolled into view. */
export function Reveal({ children, as, className = '', delay = 0, variant, style, id }: { children: ReactNode; as?: ElementType; className?: string; delay?: number; variant?: 'left' | 'right' | 'zoom'; style?: CSSProperties; id?: string }) {
  const Tag = (as ?? 'div') as ElementType;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => observeReveal(ref.current), []);
  return (
    <Tag ref={ref} id={id} className={`reveal ${variant ? `reveal-${variant}` : ''} ${className}`} style={{ ['--d' as string]: `${delay}ms`, ...style }}>
      {children}
    </Tag>
  );
}

export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
