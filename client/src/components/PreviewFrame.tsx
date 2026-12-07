import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Monitor, Smartphone, Tablet, RotateCw, Terminal, Trash2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export type Device = 'desktop' | 'tablet' | 'mobile';
const WIDTH: Record<Device, string> = { desktop: '100%', tablet: '820px', mobile: '390px' };

export interface ConsoleLine {
  level: string;
  text: string;
}

export interface IdeaMessage {
  type: string;
  [k: string]: unknown;
}

/** Sandboxed preview: scripts run in an opaque origin (no access to the app's cookies or storage). */
export function PreviewFrame({
  html,
  onMessage,
  frameRef,
  toolbar,
  showConsole = true,
  initialDevice = 'desktop',
}: {
  html: string;
  onMessage?: (m: IdeaMessage) => void;
  frameRef?: React.RefObject<HTMLIFrameElement | null>;
  toolbar?: ReactNode;
  showConsole?: boolean;
  initialDevice?: Device;
}) {
  const { tr } = useI18n();
  const localRef = useRef<HTMLIFrameElement>(null);
  const ref = frameRef ?? localRef;
  const [device, setDevice] = useState<Device>(initialDevice);
  const [logs, setLogs] = useState<ConsoleLine[]>([]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [nonce, setNonce] = useState(0);

  // Each new document gets a fresh frame (the host page's listener is gone after the first render).
  const htmlRef = useRef(html);
  const version = useRef({ html, n: 0 });
  if (version.current.html !== html) version.current = { html, n: version.current.n + 1 };
  htmlRef.current = html;

  useEffect(() => setLogs([]), [html, nonce]);
  useEffect(() => {
    const h = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || !e.data?.__idea) return;
      if (e.data.type === 'frame-ready') {
        ref.current?.contentWindow?.postMessage({ __ideaRender: true, html: htmlRef.current }, '*');
        return;
      }
      if (e.data.type === 'console') {
        setLogs((l) => [...l.slice(-300), { level: e.data.level, text: (e.data.args as string[]).join(' ') }]);
        if (e.data.level === 'error') setConsoleOpen(true);
      }
      onMessage?.(e.data);
    };
    window.addEventListener('message', h);
    return () => window.removeEventListener('message', h);
  }, [onMessage, ref]);

  return (
    <div className="preview">
      <div className="preview-bar">
        <div className="seg">
          {(['desktop', 'tablet', 'mobile'] as Device[]).map((d) => (
            <button key={d} className={device === d ? 'active' : ''} onClick={() => setDevice(d)} title={d} aria-label={d}>
              {d === 'desktop' ? <Monitor size={16} /> : d === 'tablet' ? <Tablet size={16} /> : <Smartphone size={16} />}
            </button>
          ))}
        </div>
        <button className="icon-btn" onClick={() => setNonce((n) => n + 1)} title={tr('Reload', 'إعادة تحميل')}>
          <RotateCw size={16} />
        </button>
        <div className="grow">{toolbar}</div>
        {showConsole && (
          <button className={`icon-btn ${logs.some((l) => l.level === 'error') ? 'text-danger' : ''}`} onClick={() => setConsoleOpen((o) => !o)} title={tr('Console', 'الطرفية')}>
            <Terminal size={16} />
            {logs.length > 0 && <span className="dot-count">{logs.length}</span>}
          </button>
        )}
      </div>
      <div className="preview-stage">
        <iframe
          key={`${nonce}-${version.current.n}`}
          ref={ref}
          title="preview"
          className={`preview-frame device-${device}`}
          style={{ width: WIDTH[device] }}
          sandbox="allow-scripts allow-forms allow-modals allow-popups"
          src="/api/preview-frame"
        />
      </div>
      {showConsole && consoleOpen && (
        <div className="console" dir="ltr">
          <div className="console-head">
            <span>Console</span>
            <button className="icon-btn" onClick={() => setLogs([])} aria-label="clear">
              <Trash2 size={14} />
            </button>
          </div>
          <div className="console-body">
            {logs.length === 0 && <div className="muted">No output</div>}
            {logs.map((l, i) => (
              <div key={i} className={`log log-${l.level}`}>
                {l.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
