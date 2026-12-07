import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, HelpCircle } from 'lucide-react';
import { Button, Modal } from '../components/ui';
import { useI18n } from './i18n';

interface ConfirmOpts { title: string; message?: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean }
interface PromptOpts { title: string; message?: ReactNode; label?: string; defaultValue?: string; placeholder?: string; confirmLabel?: string; validate?: (v: string) => string | null }
interface ChooseOpts { title: string; message?: ReactNode; options: { id: string; label: string; variant?: 'primary' | 'secondary' | 'danger' | 'ghost' }[] }

type Pending =
  | { kind: 'confirm'; opts: ConfirmOpts; resolve: (v: boolean) => void }
  | { kind: 'prompt'; opts: PromptOpts; resolve: (v: string | null) => void }
  | { kind: 'choose'; opts: ChooseOpts; resolve: (v: string | null) => void };

interface Dialogs {
  confirm: (o: ConfirmOpts) => Promise<boolean>;
  prompt: (o: PromptOpts) => Promise<string | null>;
  choose: (o: ChooseOpts) => Promise<string | null>;
}
const Ctx = createContext<Dialogs>(null!);

/** In-app replacements for window.confirm / window.prompt with the platform's animated modal. */
export function DialogProvider({ children }: { children: ReactNode }) {
  const { tr } = useI18n();
  const [pending, setPending] = useState<Pending | null>(null);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const queue = useRef<Pending[]>([]);

  const open = useCallback((p: Pending) => {
    setPending((cur) => {
      if (cur) {
        queue.current.push(p);
        return cur;
      }
      if (p.kind === 'prompt') setValue(p.opts.defaultValue ?? '');
      setError(null);
      return p;
    });
  }, []);
  const finish = useCallback(() => {
    setPending(null);
    const next = queue.current.shift();
    if (next) setTimeout(() => open(next), 230);
  }, [open]);

  const api: Dialogs = {
    confirm: (opts) => new Promise((resolve) => open({ kind: 'confirm', opts, resolve })),
    prompt: (opts) => new Promise((resolve) => open({ kind: 'prompt', opts, resolve })),
    choose: (opts) => new Promise((resolve) => open({ kind: 'choose', opts, resolve })),
  };
  const apiRef = useRef(api);

  const cancel = () => {
    if (!pending) return;
    if (pending.kind === 'confirm') pending.resolve(false);
    else pending.resolve(null);
    finish();
  };
  const submitPrompt = () => {
    if (pending?.kind !== 'prompt') return;
    const err = pending.opts.validate?.(value) ?? null;
    if (err) return setError(err);
    pending.resolve(value);
    finish();
  };

  return (
    <Ctx.Provider value={apiRef.current}>
      {children}
      <Modal
        open={Boolean(pending)}
        onClose={cancel}
        title={
          <span className="row gap-s">
            {pending?.kind === 'confirm' && pending.opts.danger ? <AlertTriangle size={18} className="text-danger" /> : <HelpCircle size={18} />}
            {pending?.opts.title}
          </span>
        }
        footer={
          pending?.kind === 'choose' ? (
            <>
              <Button variant="ghost" onClick={cancel}>{tr('Cancel', 'إلغاء')}</Button>
              {pending.opts.options.map((o) => (
                <Button key={o.id} variant={o.variant ?? 'secondary'} onClick={() => { pending.resolve(o.id); finish(); }}>{o.label}</Button>
              ))}
            </>
          ) : pending?.kind === 'prompt' ? (
            <>
              <Button variant="ghost" onClick={cancel}>{tr('Cancel', 'إلغاء')}</Button>
              <Button onClick={submitPrompt}>{pending.opts.confirmLabel ?? tr('OK', 'موافق')}</Button>
            </>
          ) : pending ? (
            <>
              <Button variant="ghost" onClick={cancel}>{pending.opts.cancelLabel ?? tr('Cancel', 'إلغاء')}</Button>
              <Button variant={pending.opts.danger ? 'danger' : 'primary'} onClick={() => { (pending as Extract<Pending, { kind: 'confirm' }>).resolve(true); finish(); }} autoFocus>
                {pending.opts.confirmLabel ?? tr('Confirm', 'تأكيد')}
              </Button>
            </>
          ) : null
        }
      >
        {pending?.opts.message && <div className="muted" style={{ marginBottom: pending.kind === 'prompt' ? '0.75rem' : 0 }}>{pending.opts.message}</div>}
        {pending?.kind === 'prompt' && (
          <form onSubmit={(e) => { e.preventDefault(); submitPrompt(); }} className="field">
            {pending.opts.label && <span className="field-label">{pending.opts.label}</span>}
            <input autoFocus value={value} placeholder={pending.opts.placeholder} onChange={(e) => { setValue(e.target.value); setError(null); }} dir="auto" />
            {error && <span className="field-hint text-danger">{error}</span>}
          </form>
        )}
      </Modal>
    </Ctx.Provider>
  );
}

export const useDialogs = () => useContext(Ctx);
