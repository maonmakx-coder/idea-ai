import type { CSSProperties, ReactNode } from 'react';
import { AlertTriangle, Copy, Download, Heart, ImagePlus, Maximize2, Pencil, RefreshCw, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { mediaDownloadUrl, ratioOf, type MediaItem } from '../lib/media';
import type { Slot } from '../lib/useImageJob';

export type ImageAction = 'open' | 'download' | 'enhance' | 'edit' | 'regenerate' | 'favorite' | 'delete' | 'copy' | 'reference';

interface Props {
  slots?: Slot[];
  items?: MediaItem[];
  /** Width / height of pending tiles before the real image is known. */
  ratio?: number;
  actions?: ImageAction[];
  onAction?: (a: ImageAction, item: MediaItem) => void;
  /** Disables AI actions (another generation is running). */
  busy?: boolean;
  /** Use small thumbnails (gallery) instead of the full image. */
  thumbs?: boolean;
  className?: string;
}

const DEFAULT_ACTIONS: ImageAction[] = ['download', 'edit', 'enhance', 'regenerate', 'favorite', 'copy'];

/** Grid of AI images: live generation tiles (pending → progressive preview → final) or saved items. */
export function ImageGrid({ slots, items, ratio = 1, actions = DEFAULT_ACTIONS, onAction, busy, thumbs, className = '' }: Props) {
  const { tr } = useI18n();
  const tiles: Slot[] = slots ?? (items ?? []).map((item, index) => ({ index, status: 'done', item }));
  const count = tiles.length;
  const label: Record<ImageAction, string> = {
    open: tr('View', 'عرض'),
    download: tr('Download HD', 'تنزيل بجودة عالية'),
    enhance: tr('Enhance (AI)', 'تحسين الصورة (AI)'),
    edit: tr('Edit with a new description', 'تعديل بوصف جديد'),
    regenerate: tr('Regenerate', 'إعادة التوليد'),
    favorite: tr('Favourite', 'مفضلة'),
    delete: tr('Delete', 'حذف'),
    copy: tr('Copy prompt', 'نسخ الوصف'),
    reference: tr('Use as reference', 'استخدام كمرجع'),
  };
  const icon: Record<ImageAction, ReactNode> = {
    open: <Maximize2 size={15} />,
    download: <Download size={15} />,
    enhance: <Wand2 size={15} />,
    edit: <Pencil size={15} />,
    regenerate: <RefreshCw size={15} />,
    favorite: <Heart size={15} />,
    delete: <Trash2 size={15} />,
    copy: <Copy size={15} />,
    reference: <ImagePlus size={15} />,
  };
  const aiAction = (a: ImageAction) => a === 'enhance' || a === 'edit' || a === 'regenerate' || a === 'reference';

  return (
    <div className={`img-grid n${Math.min(count, 4)} ${className}`}>
      {tiles.map((t) => {
        const r = t.item ? ratioOf(t.item) : ratio;
        const style = { aspectRatio: String(r), animationDelay: `${t.index * 70}ms` } as CSSProperties;
        return (
          <figure key={t.item?.id ?? `slot-${t.index}`} className={`img-tile ${t.status}`} style={style}>
            {t.status === 'pending' && (
              <div className="img-pending" aria-live="polite">
                <span className="img-orb" />
                <Sparkles size={26} className="img-spark" />
                <span className="small">{tr('Creating…', 'جارٍ الإنشاء…')}</span>
              </div>
            )}
            {t.status === 'partial' && t.preview && (
              <>
                <img className="img-partial" src={t.preview} alt="" />
                <span className="img-scan" />
                <span className="img-chip">{tr('Refining details…', 'تحسين التفاصيل…')}</span>
              </>
            )}
            {t.status === 'error' && (
              <div className="img-error" role="alert">
                <AlertTriangle size={22} />
                <span className="small">{t.error ?? tr('This image could not be created', 'تعذر إنشاء هذه الصورة')}</span>
              </div>
            )}
            {t.status === 'done' && t.item && (
              <>
                <img
                  className="img-final"
                  src={thumbs && t.item.thumbUrl ? t.item.thumbUrl : t.item.file.url}
                  alt={t.item.prompt ?? ''}
                  loading="lazy"
                  decoding="async"
                  onClick={() => onAction?.('open', t.item!)}
                />
                {actions.includes('favorite') && (
                  <button
                    type="button"
                    className={`img-fav ${t.item.favorite ? 'on' : ''}`}
                    aria-label={label.favorite}
                    aria-pressed={t.item.favorite}
                    title={label.favorite}
                    onClick={() => onAction?.('favorite', t.item!)}
                  >
                    <Heart size={16} />
                  </button>
                )}
                <figcaption className="img-actions">
                  <button type="button" className="img-act" title={label.open} aria-label={label.open} onClick={() => onAction?.('open', t.item!)}>
                    {icon.open}
                  </button>
                  {actions
                    .filter((a) => a !== 'favorite' && a !== 'open')
                    .map((a) =>
                      a === 'download' ? (
                        <a key={a} className="img-act" href={mediaDownloadUrl(t.item!)} download={t.item!.file.name} title={label.download} aria-label={label.download}>
                          {icon.download}
                        </a>
                      ) : (
                        <button
                          key={a}
                          type="button"
                          className={`img-act ${a === 'delete' ? 'danger' : ''}`}
                          title={label[a]}
                          aria-label={label[a]}
                          disabled={busy && aiAction(a)}
                          onClick={() => onAction?.(a, t.item!)}
                        >
                          {icon[a]}
                        </button>
                      ),
                    )}
                </figcaption>
              </>
            )}
          </figure>
        );
      })}
    </div>
  );
}
