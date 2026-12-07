import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Box, Camera, Clapperboard, Circle, Droplets, Images, ImagePlus, Lightbulb, Palette, Pencil, Settings2, ShoppingBag,
  Smile, Sparkles, Star, Wand2, X, Zap, CircleStop, Upload,
} from 'lucide-react';
import { api, uploadFiles, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDialogs } from '../lib/dialogs';
import { useUsage } from '../lib/usage';
import { useStatus } from '../lib/status';
import { celebrate } from '../lib/fx';
import { TOOL_BY_ID } from '../lib/tools';
import { ASPECT_LABELS, IMAGE_STYLE_LABELS, deleteMedia, setFavorite, type ImageOptions, type MediaItem } from '../lib/media';
import { formatElapsed, useImageJob } from '../lib/useImageJob';
import { Button, Empty, PageHeader, Segmented, Switch } from '../components/ui';
import { ImageGrid, type ImageAction } from '../components/ImageGrid';
import { Lightbox } from '../components/Lightbox';
import { MaskPainter, type MaskPainterHandle } from '../components/MaskPainter';

const STYLE_ICONS: Record<string, ReactNode> = {
  auto: <Sparkles size={18} />, realistic: <Camera size={18} />, cartoon: <Smile size={18} />, '3d': <Box size={18} />, anime: <Star size={18} />,
  cinematic: <Clapperboard size={18} />, 'digital-art': <Palette size={18} />, watercolor: <Droplets size={18} />, minimal: <Circle size={18} />, product: <ShoppingBag size={18} />,
};
const STYLE_GRADS: Record<string, string> = {
  auto: 'linear-gradient(135deg,#8b5cf6,#22d3ee)', realistic: 'linear-gradient(135deg,#78716c,#f59e0b)', cartoon: 'linear-gradient(135deg,#facc15,#f97316)',
  '3d': 'linear-gradient(135deg,#6366f1,#ec4899)', anime: 'linear-gradient(135deg,#f472b6,#a78bfa)', cinematic: 'linear-gradient(135deg,#0f172a,#ef4444)',
  'digital-art': 'linear-gradient(135deg,#06b6d4,#8b5cf6)', watercolor: 'linear-gradient(135deg,#93c5fd,#f9a8d4)', minimal: 'linear-gradient(135deg,#94a3b8,#e2e8f0)',
  product: 'linear-gradient(135deg,#10b981,#3b82f6)',
};
const MAIN_ASPECTS = ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'];
const ratioNum = (a: string) => {
  const [w, h] = a.replace('-hd', '').split(':').map(Number);
  return w / h;
};

const EXAMPLES: [string, string][] = [
  ['A majestic lion at golden hour in the savanna, wind in its mane', 'أسد مهيب في السافانا وقت الغروب والرياح تحرك لبدته'],
  ['A cozy Arabic café at night with warm lanterns and rain outside', 'مقهى عربي دافئ ليلاً بفوانيس مضيئة ومطر في الخارج'],
  ['Futuristic city skyline with flying cars, neon reflections', 'أفق مدينة مستقبلية بسيارات طائرة وانعكاسات نيون'],
  ['A cute robot watering plants on a sunny balcony', 'روبوت لطيف يسقي النباتات في شرفة مشمسة'],
  ['Luxury perfume bottle on black marble with gold light', 'زجاجة عطر فاخرة على رخام أسود مع إضاءة ذهبية'],
];

export default function ImageStudio() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const dialogs = useDialogs();
  const { usage } = useUsage();
  const { status } = useStatus();
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const navigate = useNavigate();
  const intentDone = useRef(false);
  const tool = TOOL_BY_ID.image;
  const job = useImageJob();
  const resultsRef = useRef<HTMLDivElement>(null);
  const mask = useRef<MaskPainterHandle>(null);

  const [opts, setOpts] = useState<ImageOptions | null>(null);
  const [mode, setMode] = useState<'create' | 'edit'>(params.get('edit') ? 'edit' : 'create');
  const [prompt, setPrompt] = useState(params.get('prompt') ?? '');
  const [style, setStyle] = useState(params.get('style') ?? 'auto');
  const [aspect, setAspect] = useState(params.get('aspect') ?? '1:1');
  const [n, setN] = useState<'1' | '2' | '4'>((['1', '2', '4'].includes(params.get('n') ?? '') ? params.get('n') : '1') as '1' | '2' | '4');
  const [quality, setQuality] = useState<'low' | 'medium' | 'high'>('high');
  const [format, setFormat] = useState<'png' | 'jpeg' | 'webp'>('png');
  const [transparent, setTransparent] = useState(false);
  const [smart, setSmart] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Edit mode
  const [editItem, setEditItem] = useState<MediaItem | null>(null);
  const [refs, setRefs] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [editPrompt, setEditPrompt] = useState('');
  const [masked, setMasked] = useState(false);
  // Results & history
  const [lastItems, setLastItems] = useState<MediaItem[]>([]);
  const [recent, setRecent] = useState<MediaItem[]>([]);
  const [lightbox, setLightbox] = useState<{ list: MediaItem[]; index: number } | null>(null);

  const enabled = opts?.enabled ?? status?.ai.images ?? true;

  useEffect(() => {
    api<ImageOptions>('/images/options', { silent: true }).then(setOpts).catch(() => {});
    api<{ items: MediaItem[] }>('/gallery?kind=image&limit=24', { silent: true }).then((r) => setRecent(r.items)).catch(() => {});
  }, []);

  // ?edit=<mediaId> opens the editor with a gallery image (from the gallery, chat or dashboard).
  useEffect(() => {
    const id = params.get('edit');
    if (!id) return;
    api<{ item: MediaItem }>(`/gallery/${id}`)
      .then((r) => {
        setEditItem(r.item);
        setRefs([]);
        setMode('edit');
      })
      .catch(() => {});
  }, [params]);

  // Enhance / regenerate requested from the gallery (router state, never from a URL).
  useEffect(() => {
    const st = loc.state as { action?: 'enhance' | 'regenerate'; mediaId?: string } | null;
    if (intentDone.current || !st?.mediaId || !st.action) return;
    intentDone.current = true;
    navigate(loc.pathname + loc.search, { replace: true, state: null });
    api<{ item: MediaItem }>(`/gallery/${st.mediaId}`)
      .then((r) => void onAction(st.action!, r.item))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaceItem = useCallback((it: MediaItem) => {
    const up = (l: MediaItem[]) => l.map((x) => (x.id === it.id ? it : x));
    setRecent(up);
    setLastItems(up);
    job.setSlots((s) => s.map((x) => (x.item?.id === it.id ? { ...x, item: it } : x)));
    setLightbox((lb) => (lb ? { ...lb, list: up(lb.list) } : lb));
    if (editItem?.id === it.id) setEditItem(it);
  }, [job, editItem]);

  const finished = (items: MediaItem[]) => {
    if (!items.length) return;
    setLastItems(items);
    setRecent((r) => [...items, ...r.filter((x) => !items.some((i) => i.id === x.id))].slice(0, 36));
    celebrate(resultsRef.current);
    toast(
      'success',
      items.length === 1
        ? tr('Image created and saved to your gallery', 'تم إنشاء الصورة وحفظها في معرضك')
        : items.length === 2
          ? tr('2 images created and saved to your gallery', 'تم إنشاء صورتين وحفظهما في معرضك')
          : tr(`${items.length} images created and saved to your gallery`, `تم إنشاء ${items.length} صور وحفظها في معرضك`),
    );
  };

  const generate = async () => {
    if (prompt.trim().length < 2) return toast('error', tr('Describe the image you want first', 'اكتب وصف الصورة أولاً'));
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const count = Number(n);
    const items = await job.run(
      '/images/generate',
      { prompt: prompt.trim(), n: count, aspect, style, quality, format: transparent && format === 'jpeg' ? 'png' : format, background: transparent ? 'transparent' : 'auto', smart, lang, source: 'image' },
      count,
    );
    finished(items);
  };

  const applyEdit = async () => {
    if (editPrompt.trim().length < 2) return toast('error', tr('Describe the change you want', 'اكتب التعديل المطلوب'));
    if (!editItem && !refs.length) return toast('error', tr('Choose an image or upload a reference first', 'اختر صورة أو ارفع صورة مرجعية أولاً'));
    let maskFileId: string | undefined;
    if (masked && mask.current) {
      const blob = await mask.current.exportMask();
      if (blob) {
        const [f] = await uploadFiles([new File([blob], 'mask.png', { type: 'image/png' })]);
        maskFileId = f.id;
      }
    }
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const count = Number(n);
    const items = await job.run(
      '/images/edit',
      { mediaId: editItem?.id, fileIds: refs.map((r) => r.id), maskFileId, prompt: editPrompt.trim(), n: count, aspect: 'auto', style, quality, format, smart, lang, source: 'image' },
      count,
    );
    finished(items);
  };

  const onAction = async (a: ImageAction, item: MediaItem, list?: MediaItem[]) => {
    if (a === 'open') {
      const l = list ?? (lastItems.some((x) => x.id === item.id) ? lastItems : recent);
      setLightbox({ list: l, index: Math.max(0, l.findIndex((x) => x.id === item.id)) });
    } else if (a === 'edit' || a === 'reference') {
      setLightbox(null);
      setEditItem(item);
      setRefs([]);
      setEditPrompt('');
      setMode('edit');
      setParams((p) => {
        p.set('edit', item.id);
        return p;
      }, { replace: true });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (a === 'enhance') {
      setLightbox(null);
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      finished(await job.run('/images/enhance', { mediaId: item.id, source: 'image' }, 1));
    } else if (a === 'regenerate') {
      setLightbox(null);
      const count = Number(n);
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      finished(await job.run('/images/regenerate', { mediaId: item.id, n: count, source: 'image' }, count));
    } else if (a === 'favorite') {
      replaceItem(await setFavorite(item.id, !item.favorite));
    } else if (a === 'copy') {
      await navigator.clipboard?.writeText(item.prompt ?? '');
      toast('success', tr('Prompt copied', 'تم نسخ الوصف'));
    } else if (a === 'delete') {
      const ok = await dialogs.confirm({ title: tr('Delete this image?', 'حذف هذه الصورة؟'), message: tr('It will be removed from your gallery permanently.', 'سيتم حذفها من معرضك نهائيًا.'), danger: true, confirmLabel: tr('Delete', 'حذف') });
      if (!ok) return;
      await deleteMedia(item.id);
      setRecent((r) => r.filter((x) => x.id !== item.id));
      setLastItems((r) => r.filter((x) => x.id !== item.id));
      job.setSlots((s) => s.filter((x) => x.item?.id !== item.id));
      setLightbox(null);
      if (editItem?.id === item.id) setEditItem(null);
      toast('success', tr('Deleted', 'تم الحذف'));
    }
  };

  const addRefs = async (files: File[]) => {
    const imgs = files.filter((f) => /^image\/(png|jpe?g|webp)$/.test(f.type));
    if (!imgs.length) return toast('error', tr('Use PNG, JPEG or WebP images', 'استخدم صور PNG أو JPEG أو WebP'));
    setUploading(true);
    try {
      const up = await uploadFiles(imgs.slice(0, 4 - refs.length));
      setRefs((r) => [...r, ...up].slice(0, 4));
      setEditItem(null);
      setMode('edit');
    } finally {
      setUploading(false);
    }
  };

  const stageSteps = useMemo(
    () => [
      ...(smart ? [{ id: 'prompt', label: tr('Understanding your idea', 'فهم فكرتك') }] : []),
      { id: 'render', label: tr('Rendering', 'الرسم') },
      { id: 'saving', label: tr('Saving to gallery', 'الحفظ في المعرض') },
    ],
    [smart, tr],
  );
  const stageIdx = stageSteps.findIndex((s) => s.id === job.stage);
  const remaining = usage?.remaining ?? null;
  const pendingRatio = mode === 'edit' && editItem?.meta.width ? editItem.meta.width / (editItem.meta.height ?? 1) : ratioNum(aspect);

  return (
    <div className="page wide image-studio" style={{ ['--tool' as string]: tool.color, ['--tool-grad' as string]: tool.grad }}>
      <PageHeader
        icon={tool.icon(24)}
        color={tool.color}
        grad={tool.grad}
        title={lang === 'ar' ? tool.name[1] : tool.name[0]}
        subtitle={lang === 'ar' ? tool.tagline[1] : tool.tagline[0]}
        actions={<Link to="/gallery" className="btn btn-secondary"><Images size={16} /> {tr('My gallery', 'معرض أعمالي')}</Link>}
      />

      {!enabled && (
        <div className="notice notice-warn service-notice" role="status">
          <Settings2 size={20} />
          <div>
            <strong>{tr('Image generation is not connected yet', 'توليد الصور غير متصل بعد')}</strong>
            <p className="small">{tr('The server administrator must set OPENAI_API_KEY (OpenAI GPT Image API). Until then no images can be created and no operations are counted.', 'يجب على مسؤول الخادم إعداد OPENAI_API_KEY (واجهة OpenAI GPT Image). حتى ذلك الحين لا يمكن إنشاء صور ولن تُحتسب أي عمليات.')}</p>
          </div>
        </div>
      )}

      <div className="studio-grid">
        <aside className="studio-panel">
          <div className="seg studio-mode" role="tablist">
            <button role="tab" aria-selected={mode === 'create'} className={mode === 'create' ? 'active' : ''} onClick={() => setMode('create')}><Sparkles size={15} /> {tr('Create', 'إنشاء')}</button>
            <button role="tab" aria-selected={mode === 'edit'} className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}><Pencil size={15} /> {tr('Edit / reference', 'تعديل / صورة مرجعية')}</button>
          </div>

          {mode === 'create' ? (
            <div className="studio-section">
              <label className="field-label" htmlFor="img-prompt">{tr('Describe your image', 'صف الصورة التي تريدها')}</label>
              <div className="prompt-box">
                <textarea
                  id="img-prompt"
                  dir="auto"
                  rows={5}
                  maxLength={4000}
                  value={prompt}
                  placeholder={tr('e.g. A realistic lion resting on a rock at sunset, cinematic light…', 'مثال: أسد واقعي يستريح على صخرة وقت الغروب بإضاءة سينمائية…')}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void generate();
                  }}
                />
                <span className="prompt-count">{prompt.length}/4000</span>
              </div>
              <div className="chip-row">
                <Lightbulb size={14} className="muted" />
                {EXAMPLES.slice(0, 3).map((ex) => (
                  <button key={ex[0]} type="button" className="chip" onClick={() => setPrompt(lang === 'ar' ? ex[1] : ex[0])}>
                    {(lang === 'ar' ? ex[1] : ex[0]).slice(0, 34)}…
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="studio-section">
              <span className="field-label">{tr('Image to edit', 'الصورة المراد تعديلها')}</span>
              {editItem ? (
                <div className="edit-source">
                  <MaskPainter src={editItem.file.url} ref={mask} onChange={setMasked} />
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setEditItem(null); setParams((p) => { p.delete('edit'); return p; }, { replace: true }); }}>
                    <X size={14} /> {tr('Choose another image', 'اختيار صورة أخرى')}
                  </button>
                </div>
              ) : refs.length ? (
                <div className="edit-source">
                  {refs.length === 1 ? (
                    <MaskPainter src={refs[0].url} ref={mask} onChange={setMasked} />
                  ) : (
                    <div className="ref-grid">
                      {refs.map((r) => (
                        <div key={r.id} className="ref-thumb">
                          <img src={r.url} alt={r.name} />
                          <button type="button" className="icon-btn" aria-label={tr('Remove', 'إزالة')} onClick={() => setRefs((x) => x.filter((y) => y.id !== r.id))}><X size={14} /></button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="row gap-s wrap">
                    {refs.length < 4 && (
                      <label className="btn btn-ghost btn-sm">
                        <ImagePlus size={14} /> {tr('Add reference', 'إضافة مرجع')}
                        <input type="file" accept="image/png,image/jpeg,image/webp" hidden multiple onChange={(e) => e.target.files && void addRefs(Array.from(e.target.files))} />
                      </label>
                    )}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRefs([])}><X size={14} /> {tr('Clear', 'مسح')}</button>
                  </div>
                  {refs.length > 1 && <p className="muted xsmall">{tr('Several references: the AI combines them into one new image (e.g. a product + a scene).', 'عدة صور مرجعية: يدمجها الذكاء الاصطناعي في صورة جديدة (مثل منتج + خلفية).')}</p>}
                </div>
              ) : (
                <label className={`dropzone ${uploading ? 'busy' : ''}`}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); void addRefs(Array.from(e.dataTransfer.files)); }}>
                  <Upload size={26} />
                  <strong>{uploading ? tr('Uploading…', 'جارٍ الرفع…') : tr('Upload a reference image', 'ارفع صورة مرجعية')}</strong>
                  <span className="muted small">{tr('PNG, JPEG or WebP — up to 4 images. Or pick one from your creations below.', 'PNG أو JPEG أو WebP — حتى 4 صور. أو اختر من أعمالك بالأسفل.')}</span>
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden multiple onChange={(e) => e.target.files && void addRefs(Array.from(e.target.files))} />
                </label>
              )}
              <label className="field-label" htmlFor="img-edit">{tr('What should change?', 'ما التعديل المطلوب؟')}</label>
              <div className="prompt-box">
                <textarea id="img-edit" dir="auto" rows={3} maxLength={4000} value={editPrompt} onChange={(e) => setEditPrompt(e.target.value)}
                  placeholder={tr('e.g. Change the background to a snowy mountain, keep the person the same', 'مثال: غيّر الخلفية إلى جبل مغطى بالثلج مع إبقاء الشخص كما هو')} />
              </div>
            </div>
          )}

          <div className="studio-section">
            <span className="field-label">{tr('Style', 'النمط')}</span>
            <div className="style-grid">
              {(opts?.styles ?? Object.keys(IMAGE_STYLE_LABELS)).map((s) => (
                <button key={s} type="button" className={`style-card ${style === s ? 'active' : ''}`} onClick={() => setStyle(s)} aria-pressed={style === s} style={{ ['--sg' as string]: STYLE_GRADS[s] }}>
                  <span className="style-swatch">{STYLE_ICONS[s]}</span>
                  <span>{lang === 'ar' ? IMAGE_STYLE_LABELS[s]?.[1] : IMAGE_STYLE_LABELS[s]?.[0]}</span>
                </button>
              ))}
            </div>
          </div>

          {mode === 'create' && (
            <div className="studio-section">
              <span className="field-label">{tr('Dimensions', 'الأبعاد')}</span>
              <div className="aspect-grid">
                {MAIN_ASPECTS.map((a) => {
                  const r = ratioNum(a);
                  return (
                    <button key={a} type="button" className={`aspect-card ${aspect === a || aspect === `${a}-hd` ? 'active' : ''}`} onClick={() => setAspect(aspect.endsWith('-hd') && `${a}-hd` in ASPECT_LABELS ? `${a}-hd` : a)} aria-pressed={aspect === a}>
                      <span className="aspect-shape" style={{ width: r >= 1 ? 26 : 26 * r, height: r >= 1 ? 26 / r : 26 }} />
                      <span className="xsmall">{a}</span>
                    </button>
                  );
                })}
              </div>
              {['1:1', '16:9', '9:16'].includes(aspect.replace('-hd', '')) && (
                <Switch
                  checked={aspect.endsWith('-hd')}
                  onChange={(v) => setAspect(v ? `${aspect.replace('-hd', '')}-hd` : aspect.replace('-hd', ''))}
                  label={tr('High resolution (HD, slower)', 'دقة عالية HD (أبطأ)')}
                />
              )}
              <p className="muted xsmall ltr-num">{opts?.aspects.find((x) => x.id === aspect)?.size ?? ''} px</p>
            </div>
          )}

          <div className="studio-section two">
            <div>
              <span className="field-label">{tr('Number of images', 'عدد الصور')}</span>
              <Segmented options={[{ id: '1', label: '1' }, { id: '2', label: '2' }, { id: '4', label: '4' }]} value={n} onChange={setN} label={tr('Number of images', 'عدد الصور')} />
            </div>
            <div>
              <span className="field-label">{tr('Quality', 'الجودة')}</span>
              <Segmented
                options={[{ id: 'low', label: tr('Fast', 'سريع') }, { id: 'medium', label: tr('Balanced', 'متوازن') }, { id: 'high', label: tr('Best', 'الأفضل') }]}
                value={quality}
                onChange={setQuality}
                label={tr('Quality', 'الجودة')}
              />
            </div>
          </div>

          <button type="button" className="btn btn-ghost btn-sm advanced-toggle" onClick={() => setShowAdvanced((v) => !v)} aria-expanded={showAdvanced}>
            <Settings2 size={14} /> {tr('Advanced options', 'خيارات متقدمة')}
          </button>
          {showAdvanced && (
            <div className="studio-section advanced">
              <div>
                <span className="field-label">{tr('File format', 'صيغة الملف')}</span>
                <Segmented options={[{ id: 'png', label: 'PNG' }, { id: 'jpeg', label: 'JPG' }, { id: 'webp', label: 'WebP' }]} value={format} onChange={setFormat} />
              </div>
              {mode === 'create' && <Switch checked={transparent} onChange={setTransparent} label={tr('Transparent background (PNG/WebP)', 'خلفية شفافة (PNG/WebP)')} />}
              <Switch
                checked={smart && Boolean(opts?.smartPrompt)}
                onChange={(v) => setSmart(v)}
                label={opts?.smartPrompt ? tr('Smart prompt: AI expands my description (no extra cost)', 'الوصف الذكي: يوسّع الذكاء الاصطناعي وصفي (بدون تكلفة إضافية)') : tr('Smart prompt (needs the text AI to be configured)', 'الوصف الذكي (يتطلب إعداد ذكاء النصوص)')}
              />
            </div>
          )}

          <div className="studio-cta">
            {job.running ? (
              <Button variant="secondary" size="lg" className="full" onClick={job.cancel}>
                <CircleStop size={18} /> {tr('Stop', 'إيقاف')}
              </Button>
            ) : (
              <Button size="lg" className="full glow-btn" disabled={!enabled} onClick={() => void (mode === 'create' ? generate() : applyEdit())}>
                {mode === 'create' ? <Sparkles size={18} /> : <Wand2 size={18} />}
                {mode === 'create'
                  ? n === '1' ? tr('Generate image', 'إنشاء الصورة') : n === '2' ? tr('Generate 2 images', 'إنشاء صورتين') : tr(`Generate ${n} images`, `إنشاء ${n} صور`)
                  : tr('Apply edit', 'تطبيق التعديل')}
              </Button>
            )}
            <p className="muted xsmall center">
              <Zap size={12} /> {tr('Uses 1 AI operation', 'تستهلك عملية ذكاء اصطناعي واحدة')}
              {remaining !== null && ` · ${tr(`${remaining} left`, `متبقٍ ${remaining}`)}`}
              {' · '}<kbd className="kbd">Ctrl</kbd>+<kbd className="kbd">Enter</kbd>
            </p>
          </div>
        </aside>

        <section className="studio-results" ref={resultsRef} aria-live="polite">
          {job.stage !== 'idle' && (
            <div className={`job-bar ${job.stage}`}>
              <div className="job-steps">
                {stageSteps.map((s, i) => (
                  <span key={s.id} className={`job-step ${i < stageIdx || job.stage === 'done' ? 'done' : i === stageIdx ? 'active' : ''}`}>
                    <i />{s.label}
                  </span>
                ))}
              </div>
              <span className="mono small">{formatElapsed(job.elapsed)}</span>
            </div>
          )}
          {job.running && <div className="progress-line indeterminate" />}
          {job.improvedPrompt && (
            <details className="improved-prompt">
              <summary><Sparkles size={14} /> {tr('Prompt used by the AI', 'الوصف الذي استخدمه الذكاء الاصطناعي')}</summary>
              <p dir="ltr">{job.improvedPrompt}</p>
            </details>
          )}
          {job.slots.length > 0 ? (
            <ImageGrid slots={job.slots} ratio={pendingRatio} onAction={(a, it) => void onAction(a, it)} busy={job.running} actions={['download', 'edit', 'enhance', 'regenerate', 'favorite', 'copy', 'delete']} />
          ) : (
            <div className="studio-empty">
              <div className="studio-hero-art" aria-hidden>
                <span className="sa sa1" /><span className="sa sa2" /><span className="sa sa3" />
                <Sparkles size={44} />
              </div>
              <h3>{tr('Your images will appear here', 'ستظهر صورك هنا')}</h3>
              <p className="muted">{tr('Describe anything — the AI paints it in seconds. Every image is saved to your gallery automatically.', 'صف أي شيء — يرسمه الذكاء الاصطناعي في ثوانٍ. تُحفظ كل صورة في معرضك تلقائيًا.')}</p>
            </div>
          )}

          <div className="recent-head">
            <h3>{tr('Recent creations', 'أحدث أعمالك')}</h3>
            <Link to="/gallery" className="small">{tr('Open gallery', 'فتح المعرض')}</Link>
          </div>
          {recent.length ? (
            <ImageGrid items={recent} thumbs className="compact" onAction={(a, it) => void onAction(a, it, recent)} busy={job.running} actions={['download', 'edit', 'enhance', 'regenerate', 'favorite', 'delete']} />
          ) : (
            <Empty icon={<Images size={28} />} title={tr('No images yet', 'لا توجد صور بعد')} text={tr('Generated images are kept here and in your gallery.', 'تُحفظ الصور المُنشأة هنا وفي معرضك.')} />
          )}
        </section>
      </div>

      <Lightbox
        items={lightbox?.list ?? []}
        index={lightbox?.index ?? null}
        onClose={() => setLightbox(null)}
        onIndex={(i) => setLightbox((l) => (l ? { ...l, index: i } : l))}
        onAction={(a, it) => void onAction(a, it)}
        busy={job.running}
      />
    </div>
  );
}
