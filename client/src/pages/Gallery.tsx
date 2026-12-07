import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Film, Heart, ImageIcon, Images, Search, Sparkles, Gem, LayoutGrid, Play } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDialogs } from '../lib/dialogs';
import { deleteMedia, setFavorite, type MediaItem } from '../lib/media';
import { Button, Empty, PageHeader, Skeleton } from '../components/ui';
import { ImageGrid, type ImageAction } from '../components/ImageGrid';
import { Lightbox } from '../components/Lightbox';

type Filter = 'all' | 'image' | 'video' | 'logo' | 'design' | 'favorite';

/** The user's gallery: every image, video, logo and design produced by the AI tools. */
export default function Gallery() {
  const { tr, fmtDate } = useI18n();
  const toast = useToast();
  const dialogs = useDialogs();
  const nav = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<MediaItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const sentinel = useRef<HTMLDivElement>(null);

  const query = useCallback(
    (before?: number | null) => {
      const p = new URLSearchParams({ limit: '36' });
      if (filter === 'favorite') p.set('favorite', '1');
      else if (filter !== 'all') p.set('kind', filter);
      if (q.trim()) p.set('q', q.trim());
      if (before) p.set('before', String(before));
      return api<{ items: MediaItem[]; nextBefore: number | null; counts: Record<string, number> }>(`/gallery?${p}`);
    },
    [filter, q],
  );

  useEffect(() => {
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      query()
        .then((r) => {
          if (!live) return;
          setItems(r.items);
          setNext(r.nextBefore);
          setCounts(r.counts);
        })
        .catch(() => {})
        .finally(() => live && setLoading(false));
    }, q ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, q]);

  const loadMore = useCallback(async () => {
    if (!next || more) return;
    setMore(true);
    try {
      const r = await query(next);
      setItems((s) => [...s, ...r.items.filter((x) => !s.some((y) => y.id === x.id))]);
      setNext(r.nextBefore);
    } finally {
      setMore(false);
    }
  }, [next, more, query]);

  // Infinite scroll.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && void loadMore(), { rootMargin: '600px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore]);

  const onAction = async (a: ImageAction, item: MediaItem) => {
    if (a === 'open') setLightbox(items.findIndex((x) => x.id === item.id));
    else if (a === 'favorite') {
      const it = await setFavorite(item.id, !item.favorite);
      setItems((s) => (filter === 'favorite' && !it.favorite ? s.filter((x) => x.id !== it.id) : s.map((x) => (x.id === it.id ? it : x))));
    } else if (a === 'edit' || a === 'reference') {
      nav(`/image?edit=${item.id}`);
    } else if (a === 'enhance' || a === 'regenerate') {
      // Router state (not URL params) so a shared link can never start a paid operation by itself.
      nav('/image', { state: { action: a, mediaId: item.id } });
    } else if (a === 'copy') {
      await navigator.clipboard?.writeText(item.prompt ?? '');
      toast('success', tr('Prompt copied', 'تم نسخ الوصف'));
    } else if (a === 'delete') {
      const ok = await dialogs.confirm({ title: tr('Delete this item?', 'حذف هذا العنصر؟'), message: tr('The file will be removed permanently.', 'سيتم حذف الملف نهائيًا.'), danger: true, confirmLabel: tr('Delete', 'حذف') });
      if (!ok) return;
      await deleteMedia(item.id);
      setItems((s) => s.filter((x) => x.id !== item.id));
      setCounts((c) => ({ ...c, [item.kind]: Math.max(0, (c[item.kind] ?? 1) - 1) }));
      setLightbox(null);
      toast('success', tr('Deleted', 'تم الحذف'));
    }
  };

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const tabs: { id: Filter; label: string; icon: ReactNode; n?: number }[] = [
    { id: 'all', label: tr('All', 'الكل'), icon: <LayoutGrid size={15} />, n: total },
    { id: 'image', label: tr('Images', 'الصور'), icon: <ImageIcon size={15} />, n: counts.image ?? 0 },
    { id: 'video', label: tr('Videos', 'الفيديوهات'), icon: <Film size={15} />, n: counts.video ?? 0 },
    { id: 'logo', label: tr('Logos', 'الشعارات'), icon: <Gem size={15} />, n: counts.logo ?? 0 },
    { id: 'favorite', label: tr('Favourites', 'المفضلة'), icon: <Heart size={15} /> },
  ];
  const images = items.filter((i) => i.kind !== 'video' && i.kind !== 'audio');
  const videos = items.filter((i) => i.kind === 'video');

  return (
    <div className="page wide gallery-page">
      <PageHeader
        icon={<Images size={24} />}
        color="#ec4899"
        grad="linear-gradient(135deg,#f472b6,#8b5cf6)"
        title={tr('My gallery', 'معرض أعمالي')}
        subtitle={tr('Everything you created with IDEA AI — images, videos and logos, saved automatically.', 'كل ما أنشأته في IDEA AI — صور وفيديوهات وشعارات، تُحفظ تلقائيًا.')}
        actions={
          <div className="row gap-s">
            <Link to="/video-generator" className="btn btn-secondary"><Film size={16} /> {tr('New video', 'فيديو جديد')}</Link>
            <Link to="/image" className="btn btn-primary"><Sparkles size={16} /> {tr('New image', 'صورة جديدة')}</Link>
          </div>
        }
      />

      <div className="gallery-bar">
        <div className="seg gallery-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={filter === t.id} className={filter === t.id ? 'active' : ''} onClick={() => setFilter(t.id)}>
              {t.icon} {t.label}
              {t.n !== undefined && t.n > 0 && <em className="tab-count">{t.n}</em>}
            </button>
          ))}
        </div>
        <label className="search-input">
          <Search size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Search by description…', 'ابحث في الأوصاف…')} dir="auto" />
        </label>
      </div>

      {loading ? (
        <div className="img-grid compact">
          {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} h={0} style={{ aspectRatio: '1', height: 'auto', borderRadius: 18 }} />)}
        </div>
      ) : items.length === 0 ? (
        <Empty
          icon={<Images size={30} />}
          title={q ? tr('Nothing matches your search', 'لا توجد نتائج مطابقة') : tr('Your gallery is empty', 'معرضك فارغ')}
          text={tr('Images, videos and logos you create are saved here automatically.', 'الصور والفيديوهات والشعارات التي تنشئها تُحفظ هنا تلقائيًا.')}
          action={<Link to="/image" className="btn btn-primary"><Sparkles size={16} /> {tr('Create your first image', 'أنشئ صورتك الأولى')}</Link>}
        />
      ) : (
        <>
          {videos.length > 0 && (
            <div className="video-grid">
              {videos.map((v) => (
                <button key={v.id} type="button" className="video-card" onClick={() => setLightbox(items.findIndex((x) => x.id === v.id))}>
                  {v.thumbUrl ? <img src={v.thumbUrl} alt="" loading="lazy" /> : <video src={`${v.file.url}#t=0.5`} preload="metadata" muted playsInline />}
                  <span className="video-play"><Play size={22} /></span>
                  <span className="video-meta">
                    <strong className="ellipsis" dir="auto">{v.prompt || v.file.name}</strong>
                    <span className="xsmall">{v.meta.duration ? `${Math.round(Number(v.meta.duration))}s · ` : ''}{fmtDate(v.createdAt)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {images.length > 0 && <ImageGrid items={images} thumbs className="compact masonry" onAction={(a, it) => void onAction(a, it)} actions={['download', 'edit', 'enhance', 'favorite', 'copy', 'delete']} />}
          <div ref={sentinel} />
          {next && (
            <div className="center">
              <Button variant="secondary" loading={more} onClick={() => void loadMore()}>{tr('Load more', 'تحميل المزيد')}</Button>
            </div>
          )}
        </>
      )}

      <Lightbox
        items={items}
        index={lightbox}
        onClose={() => setLightbox(null)}
        onIndex={setLightbox}
        onAction={(a, it) => void onAction(a, it)}
        actions={['download', 'edit', 'enhance', 'regenerate', 'favorite', 'delete']}
      />
    </div>
  );
}
