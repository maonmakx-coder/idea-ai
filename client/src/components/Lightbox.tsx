import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Copy, Download, Heart, Pencil, RefreshCw, Trash2, Wand2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { IMAGE_STYLE_LABELS, mediaDownloadUrl, type MediaItem } from '../lib/media';
import { formatBytes } from './ui';
import type { ImageAction } from './ImageGrid';

/** Full-screen viewer for gallery items: zoom, keyboard navigation, details and actions. */
export function Lightbox({
  items,
  index,
  onClose,
  onIndex,
  onAction,
  actions = ['download', 'edit', 'enhance', 'regenerate', 'favorite', 'copy', 'delete'],
  busy,
}: {
  items: MediaItem[];
  index: number | null;
  onClose: () => void;
  onIndex: (i: number) => void;
  onAction?: (a: ImageAction, item: MediaItem) => void;
  actions?: ImageAction[];
  busy?: boolean;
}) {
  const { tr, lang, fmtDate, dir } = useI18n();
  const toast = useToast();
  const [zoom, setZoom] = useState(false);
  const [origin, setOrigin] = useState('50% 50%');
  const item = index !== null ? items[index] : null;
  const go = useCallback(
    (d: number) => {
      if (index === null || !items.length) return;
      setZoom(false);
      onIndex((index + d + items.length) % items.length);
    },
    [index, items.length, onIndex],
  );

  useEffect(() => {
    if (index === null) return;
    const prev = (dir === 'rtl' ? 1 : -1) as number;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(prev);
      else if (e.key === 'ArrowRight') go(-prev);
    };
    document.body.classList.add('modal-open');
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
    };
  }, [index, go, onClose, dir]);

  if (!item) return null;
  const isVideo = item.kind === 'video' || item.file.mime.startsWith('video/');
  const style = item.meta.style ? IMAGE_STYLE_LABELS[String(item.meta.style)] : null;
  const has = (a: ImageAction) => actions.includes(a) && !isVideo;

  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={tr('Preview', 'معاينة')} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lb-stage" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        {items.length > 1 && (
          <button className="lb-nav prev" aria-label={tr('Previous', 'السابق')} onClick={() => go(-1)}>
            {dir === 'rtl' ? <ChevronRight size={26} /> : <ChevronLeft size={26} />}
          </button>
        )}
        {isVideo ? (
          <video key={item.id} className="lb-media" src={item.file.url} controls autoPlay playsInline />
        ) : (
          <img
            key={item.id}
            className={`lb-media ${zoom ? 'zoomed' : ''}`}
            src={item.file.url}
            alt={item.prompt ?? ''}
            style={{ transformOrigin: origin }}
            onClick={(e) => {
              const r = (e.target as HTMLImageElement).getBoundingClientRect();
              setOrigin(`${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`);
              setZoom((z) => !z);
            }}
          />
        )}
        {items.length > 1 && (
          <button className="lb-nav next" aria-label={tr('Next', 'التالي')} onClick={() => go(1)}>
            {dir === 'rtl' ? <ChevronLeft size={26} /> : <ChevronRight size={26} />}
          </button>
        )}
      </div>
      <aside className="lb-side">
        <div className="row between">
          <span className="muted small">{index! + 1} / {items.length}</span>
          <div className="row gap-xs">
            {!isVideo && (
              <button className="icon-btn" onClick={() => setZoom((z) => !z)} aria-label={tr('Zoom', 'تكبير')}>
                {zoom ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
              </button>
            )}
            <button className="icon-btn" onClick={onClose} aria-label={tr('Close', 'إغلاق')}><X size={18} /></button>
          </div>
        </div>
        {item.prompt && (
          <div className="lb-prompt">
            <p dir="auto">{item.prompt}</p>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                void navigator.clipboard?.writeText(item.prompt ?? '');
                toast('success', tr('Prompt copied', 'تم نسخ الوصف'));
              }}
            >
              <Copy size={14} /> {tr('Copy prompt', 'نسخ الوصف')}
            </button>
          </div>
        )}
        <dl className="lb-meta">
          {style && (<><dt>{tr('Style', 'النمط')}</dt><dd>{lang === 'ar' ? style[1] : style[0]}</dd></>)}
          {(item.meta.width && item.meta.height) ? (<><dt>{tr('Size', 'الأبعاد')}</dt><dd className="ltr">{item.meta.width}×{item.meta.height}</dd></>) : null}
          {item.meta.duration ? (<><dt>{tr('Duration', 'المدة')}</dt><dd className="ltr">{Math.round(Number(item.meta.duration))}s</dd></>) : null}
          <dt>{tr('File', 'الملف')}</dt><dd className="ltr">{item.file.mime.split('/')[1]?.toUpperCase()} · {formatBytes(item.file.size)}</dd>
          {item.meta.model && (<><dt>{tr('Model', 'النموذج')}</dt><dd className="ltr">{String(item.meta.model)}</dd></>)}
          <dt>{tr('Created', 'تاريخ الإنشاء')}</dt><dd>{fmtDate(item.createdAt)}</dd>
        </dl>
        <div className="lb-actions">
          <a className="btn btn-primary" href={mediaDownloadUrl(item)} download={item.file.name}>
            <Download size={16} /> {isVideo ? tr('Download MP4', 'تنزيل MP4') : tr('Download HD', 'تنزيل بجودة عالية')}
          </a>
          {has('edit') && <button className="btn btn-secondary" disabled={busy} onClick={() => onAction?.('edit', item)}><Pencil size={16} /> {tr('Edit', 'تعديل')}</button>}
          {has('enhance') && <button className="btn btn-secondary" disabled={busy} onClick={() => onAction?.('enhance', item)}><Wand2 size={16} /> {tr('Enhance', 'تحسين')}</button>}
          {has('regenerate') && <button className="btn btn-secondary" disabled={busy} onClick={() => onAction?.('regenerate', item)}><RefreshCw size={16} /> {tr('Regenerate', 'إعادة التوليد')}</button>}
          {actions.includes('favorite') && (
            <button className={`btn btn-ghost ${item.favorite ? 'text-danger' : ''}`} onClick={() => onAction?.('favorite', item)}>
              <Heart size={16} fill={item.favorite ? 'currentColor' : 'none'} /> {item.favorite ? tr('In favourites', 'في المفضلة') : tr('Add to favourites', 'إضافة للمفضلة')}
            </button>
          )}
          {actions.includes('delete') && <button className="btn btn-ghost text-danger" onClick={() => onAction?.('delete', item)}><Trash2 size={16} /> {tr('Delete', 'حذف')}</button>}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
