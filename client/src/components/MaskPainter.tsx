import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Brush, Eraser, RotateCcw } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export interface MaskPainterHandle {
  /** PNG mask at the image's natural size: painted areas are fully transparent (= the area to change). */
  exportMask: () => Promise<Blob | null>;
  hasMask: () => boolean;
}

/** Brush over an image to choose exactly which area the AI edit may change (optional). */
export function MaskPainter({ src, ref, onChange }: { src: string; ref?: Ref<MaskPainterHandle>; onChange?: (has: boolean) => void }) {
  const { tr } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [brush, setBrush] = useState(6);
  const [mode, setMode] = useState<'paint' | 'erase'>('paint');
  const [painted, setPainted] = useState(false);
  const last = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setSize(null);
    setPainted(false);
    const img = new Image();
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = src;
  }, [src]);
  useEffect(() => onChange?.(painted), [painted, onChange]);

  useImperativeHandle(ref, () => ({
    hasMask: () => painted,
    exportMask: async () => {
      const c = canvas.current;
      if (!c || !painted || !size) return null;
      const out = document.createElement('canvas');
      out.width = size.w;
      out.height = size.h;
      const ctx = out.getContext('2d')!;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, size.w, size.h);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.drawImage(c, 0, 0);
      return new Promise((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
    },
  }));

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };
  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const c = canvas.current!;
    const ctx = c.getContext('2d')!;
    ctx.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ec4899';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = (brush / 100) * Math.max(c.width, c.height);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x + 0.01, to.y);
    ctx.stroke();
    if (mode === 'paint') setPainted(true);
  };
  const clear = () => {
    const c = canvas.current;
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    setPainted(false);
  };

  return (
    <div className="mask-painter">
      <div className="mask-stage">
        <img src={src} alt="" draggable={false} />
        {size && (
          <canvas
            ref={canvas}
            width={size.w}
            height={size.h}
            className={`mask-canvas ${mode}`}
            onPointerDown={(e) => {
              (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
              const p = point(e);
              last.current = p;
              stroke(p, p);
            }}
            onPointerMove={(e) => {
              if (!last.current) return;
              const p = point(e);
              stroke(last.current, p);
              last.current = p;
            }}
            onPointerUp={() => (last.current = null)}
            onPointerCancel={() => (last.current = null)}
          />
        )}
      </div>
      <div className="mask-tools">
        <div className="seg" role="group" aria-label={tr('Brush mode', 'وضع الفرشاة')}>
          <button type="button" className={mode === 'paint' ? 'active' : ''} onClick={() => setMode('paint')}><Brush size={14} /> {tr('Mark area', 'تحديد المنطقة')}</button>
          <button type="button" className={mode === 'erase' ? 'active' : ''} onClick={() => setMode('erase')}><Eraser size={14} /> {tr('Erase', 'مسح')}</button>
        </div>
        <label className="row gap-s small grow">
          <span className="muted">{tr('Brush', 'الفرشاة')}</span>
          <input type="range" min={2} max={20} value={brush} onChange={(e) => setBrush(Number(e.target.value))} aria-label={tr('Brush size', 'حجم الفرشاة')} />
        </label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={clear} disabled={!painted}><RotateCcw size={14} /> {tr('Clear', 'مسح الكل')}</button>
      </div>
      <p className="muted xsmall">
        {painted
          ? tr('Only the highlighted area will change.', 'ستتغير المنطقة المحددة فقط.')
          : tr('Optional: paint over the part you want to change. Leave empty to let the AI edit the whole image.', 'اختياري: لوّن الجزء الذي تريد تغييره. اتركه فارغًا ليعدّل الذكاء الاصطناعي الصورة كاملة.')}
      </p>
    </div>
  );
}
