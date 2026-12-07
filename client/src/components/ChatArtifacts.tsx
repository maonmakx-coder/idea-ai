import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, Captions, Check, CircleStop, Clapperboard, Download, ExternalLink, FileArchive, FileSpreadsheet, FileText, Film, Gem, Globe,
  Heart, Images, Presentation, Sparkles, Wand2,
} from 'lucide-react';
import { api, type Project, type ProjectFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { downloadBlob, downloadZip } from '../lib/download';
import { buildPreview } from '../lib/preview';
import { IMAGE_STYLE_LABELS, mediaDownloadUrl, type MediaItem } from '../lib/media';
import { formatElapsed } from '../lib/useImageJob';
import { aspectRatio, IMAGE_TOOLS, type ChatArtifact, type ToolRun } from '../lib/chat';
import { countText, formatDuration, isActive, jobErrorText, stageText, useVideoJob, videoApi, VIDEO_STYLE_LABELS, type VideoView } from '../lib/videogen';
import { ImageGrid, type ImageAction } from './ImageGrid';
import { PreviewFrame } from './PreviewFrame';
import { Badge, formatBytes, Progress, Skeleton } from './ui';

type Tr = (en: string, ar: string) => string;

const TOOL_LOOK: Record<string, { color: string; grad: string; icon: ReactNode }> = {
  generate_image: { color: '#ec4899', grad: 'linear-gradient(135deg,#f472b6,#8b5cf6)', icon: <Sparkles size={15} /> },
  edit_image: { color: '#a855f7', grad: 'linear-gradient(135deg,#a855f7,#6366f1)', icon: <Wand2 size={15} /> },
  create_video: { color: '#a855f7', grad: 'linear-gradient(135deg,#ef4444,#a855f7)', icon: <Film size={15} /> },
  create_website: { color: '#8b5cf6', grad: 'linear-gradient(135deg,#8b5cf6,#06b6d4)', icon: <Globe size={15} /> },
  create_document: { color: '#10b981', grad: 'linear-gradient(135deg,#10b981,#06b6d4)', icon: <FileText size={15} /> },
  create_logo: { color: '#f59e0b', grad: 'linear-gradient(135deg,#f59e0b,#ef4444)', icon: <Gem size={15} /> },
};

const DOC_LOOK = {
  docx: { name: 'Word', color: '#2563eb', icon: <FileText size={22} /> },
  xlsx: { name: 'Excel', color: '#16a34a', icon: <FileSpreadsheet size={22} /> },
  pptx: { name: 'PowerPoint', color: '#ea580c', icon: <Presentation size={22} /> },
} as const;

function runLabel(run: ToolRun, tr: Tr) {
  const doc = run.input?.type as keyof typeof DOC_LOOK | undefined;
  switch (run.name) {
    case 'generate_image':
      return tr('Image generation', 'توليد الصور');
    case 'edit_image':
      return run.input?.mode === 'enhance' ? tr('Image enhancement', 'تحسين الصورة') : tr('Image editing', 'تعديل الصورة');
    case 'create_video':
      return tr('AI video', 'فيديو بالذكاء الاصطناعي');
    case 'create_website':
      return tr('Website builder', 'منشئ المواقع');
    case 'create_document':
      return doc ? `${DOC_LOOK[doc].name}` : tr('Office document', 'مستند أوفيس');
    case 'create_logo':
      return tr('Logo design', 'تصميم الشعارات');
  }
}

function stageLabel(run: ToolRun, tr: Tr) {
  switch (run.stage) {
    case 'preparing':
      return tr('Preparing the request…', 'تجهيز الطلب…');
    case 'prompt':
      return tr('Writing a detailed prompt…', 'كتابة وصف تفصيلي…');
    case 'render':
      return tr('Rendering — previews appear as the image develops', 'جارٍ الرسم — تظهر المعاينة أثناء التكوّن');
    case 'saving':
      return tr('Saving to your gallery…', 'الحفظ في معرضك…');
    default:
      break;
  }
  switch (run.name) {
    case 'create_video':
      return tr('Setting up the video project…', 'تجهيز مشروع الفيديو…');
    case 'create_website':
      return tr('Designing pages and writing the code…', 'تصميم الصفحات وكتابة الأكواد…');
    case 'create_document':
      return tr('Writing the content and building the file…', 'كتابة المحتوى وبناء الملف…');
    case 'create_logo':
      return tr('Sketching logo concepts and a palette…', 'رسم أفكار الشعار ولوحة الألوان…');
    default:
      return tr('Starting…', 'جارٍ البدء…');
  }
}

/** Live "mm:ss" counter while a tool runs. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  return <span className="art-timer ltr">{formatElapsed(now - since)}</span>;
}

function Head({ run, title, extra, right }: { run: ToolRun; title: ReactNode; extra?: ReactNode; right?: ReactNode }) {
  const look = TOOL_LOOK[run.name] ?? TOOL_LOOK.generate_image;
  return (
    <div className="artifact-head">
      <span className="tool-dot" style={{ background: look.grad }}>{look.icon}</span>
      <strong className="ellipsis">{title}</strong>
      {extra}
      <span className="grow" />
      {right}
    </div>
  );
}

export interface ArtifactHandlers {
  onImageAction: (a: ImageAction, item: MediaItem, items: MediaItem[]) => void;
  busy: boolean;
}

/** One tool call of an assistant message: progress while running, then the real result. */
export function ToolRunView({ run, live, handlers }: { run: ToolRun; live: boolean; handlers: ArtifactHandlers }) {
  const a = run.artifact;
  if (a?.type === 'error') return <ErrorCard a={a} />;
  if (IMAGE_TOOLS.includes(run.name)) return <ImagesCard run={run} live={live} handlers={handlers} />;
  if (a?.type === 'video') return <VideoCard run={run} a={a} />;
  if (a?.type === 'website') return <WebsiteCard run={run} a={a} />;
  if (a?.type === 'document') return <DocumentCard run={run} a={a} />;
  if (a?.type === 'logos') return <LogosCard run={run} a={a} handlers={handlers} />;
  return <RunningCard run={run} live={live} />;
}

function RunningCard({ run, live }: { run: ToolRun; live: boolean }) {
  const { tr } = useI18n();
  const prompt = (run.input?.prompt ?? run.input?.name) as string | undefined;
  return (
    <div className="artifact art-running" aria-live="polite">
      <Head run={run} title={runLabel(run, tr)} right={live && run.startedAt ? <Elapsed since={run.startedAt} /> : null} />
      <div className="artifact-progress">
        {live ? <Progress value={null} label={stageLabel(run, tr)} /> : <p className="muted small">{tr('This step was interrupted.', 'توقفت هذه الخطوة.')}</p>}
        {prompt && <p className="muted small clamp-3" dir="auto">{prompt}</p>}
        {run.name === 'create_website' && live && (
          <div className="site-skeleton" aria-hidden>
            <div className="site-skel-bar"><i /><i /><i /></div>
            <Skeleton h={18} w="45%" />
            <Skeleton h={90} />
            <div className="row gap-s"><Skeleton h={60} /><Skeleton h={60} /><Skeleton h={60} /></div>
          </div>
        )}
      </div>
    </div>
  );
}

function ImagesCard({ run, live, handlers }: { run: ToolRun; live: boolean; handlers: ArtifactHandlers }) {
  const { tr, lang } = useI18n();
  const a = run.artifact?.type === 'images' ? run.artifact : null;
  const style = String(a?.style ?? run.input?.style ?? 'auto');
  const aspect = String(a?.aspect ?? run.input?.aspect ?? '1:1');
  const prompt = String(a?.prompt ?? run.input?.prompt ?? '');
  const running = live && !a;
  const slots = run.slots;
  const items = a?.items ?? [];
  const done = slots?.filter((s) => s.status === 'done').length ?? items.length;
  const total = slots?.length || a?.requested || items.length || 1;
  const styleName = IMAGE_STYLE_LABELS[style] ? IMAGE_STYLE_LABELS[style][lang === 'ar' ? 1 : 0] : style;
  const pct = running ? Math.max(6, Math.min(96, (done / total) * 100 + (run.stage === 'render' ? 100 / total / 2 : 0))) : 100;
  const allItems = (slots?.map((s) => s.item).filter(Boolean) as MediaItem[] | undefined) ?? items;
  const enhanced = (a?.action ?? run.input?.mode) === 'enhance';
  const title = enhanced ? tr('Enhanced image', 'صورة محسّنة') : run.name === 'edit_image' ? tr('Edited image', 'صورة معدّلة') : tr('Generated images', 'صور مُنشأة');
  const removedAll = a && a.items.length === 0 && (a.removed ?? 0) > 0;

  return (
    <div className="artifact art-images">
      <Head
        run={run}
        title={running ? runLabel(run, tr) : title}
        extra={
          <span className="row gap-xs wrap">
            {style !== 'auto' && <Badge tone="brand">{styleName}</Badge>}
            <Badge>{aspect}</Badge>
          </span>
        }
        right={running && run.startedAt ? <Elapsed since={run.startedAt} /> : <span className="muted xsmall">{tr(`${done} of ${total}`, `${done} من ${total}`)}</span>}
      />
      <div className="artifact-body">
        {running && <Progress value={pct} label={stageLabel(run, tr)} detail={`${done}/${total}`} />}
        {removedAll ? (
          <p className="muted small">{tr('These images were deleted from your gallery.', 'حُذفت هذه الصور من معرضك.')}</p>
        ) : (
          <ImageGrid
            slots={slots && slots.length ? slots : undefined}
            items={slots && slots.length ? undefined : items}
            ratio={aspectRatio(aspect)}
            className="in-chat"
            busy={handlers.busy}
            actions={['download', 'edit', 'enhance', 'regenerate', 'favorite', 'copy']}
            onAction={(act, item) => handlers.onImageAction(act, item, allItems)}
          />
        )}
        {(run.improvedPrompt || prompt) && (
          <details className="art-prompt">
            <summary>{tr('Prompt used', 'الوصف المستخدم')}</summary>
            <p dir="auto">{run.improvedPrompt ?? prompt}</p>
          </details>
        )}
      </div>
      {!running && allItems.length > 0 && (
        <div className="artifact-actions">
          <Link to="/gallery" className="btn btn-ghost btn-sm"><Images size={15} /> {tr('Saved in your gallery', 'محفوظة في معرضك')}</Link>
          <Link to={`/image?edit=${allItems[0].id}`} className="btn btn-ghost btn-sm"><ExternalLink size={15} /> {tr('Open in Image Studio', 'فتح في استوديو الصور')}</Link>
        </div>
      )}
    </div>
  );
}

function useVisible<T extends Element>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && setVisible(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  return [ref, visible] as const;
}

/**
 * A video started from the chat: follows the real render job (stage, counts, percent), then plays the finished MP4.
 * It always shows the project's latest version, so a video re-made in the editor appears here too.
 */
function VideoCard({ run, a }: { run: ToolRun; a: Extract<ChatArtifact, { type: 'video' }> }) {
  const { tr, lang } = useI18n();
  const [ref, visible] = useVisible<HTMLDivElement>();
  const [view, setView] = useState<VideoView | null>(null);
  const [missing, setMissing] = useState(false);
  const load = async () => {
    try {
      setView(await videoApi.get(a.projectId));
    } catch (e) {
      if ((e as { status?: number }).status === 404) setMissing(true);
    }
  };
  useEffect(() => {
    if (visible && !view && !missing) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const activeId = view?.job && isActive(view.job) ? view.job.id : null;
  const { job, scenes } = useVideoJob(visible ? activeId : null, { initial: view?.job ?? null, onEnd: () => void load() });
  const current = job && job.id === activeId ? job : (view?.job ?? null);
  const running = isActive(current);
  const out = view?.project.data.output ?? null;
  const failed = !running && current?.status === 'error' ? current : null;
  const cancelled = !running && current?.status === 'cancelled' && !out;
  const thumbs = scenes.filter((s) => s.image).slice(-8);
  const styleName = VIDEO_STYLE_LABELS[a.style]?.[lang === 'ar' ? 1 : 0] ?? a.style;
  const pct = current ? Math.round(current.progress * 100) : 0;

  return (
    <div className="artifact art-video" ref={ref}>
      <Head
        run={run}
        title={view?.project.title || a.title}
        extra={
          <span className="row gap-xs wrap">
            <Badge tone="brand">{styleName}</Badge>
            <Badge>{a.aspect}</Badge>
          </span>
        }
        right={
          out && !running ? (
            <span className="muted xsmall ltr-num">{formatDuration(out.seconds)}</span>
          ) : running && current ? (
            <Elapsed since={current.startedAt ?? current.createdAt} />
          ) : (
            <span className="muted xsmall ltr-num">{formatDuration(a.seconds)}</span>
          )
        }
      />
      <div className="artifact-body">
        {a.limited && (
          <p className="notice notice-info xsmall">
            {tr(`Videos on this server can be up to ${formatDuration(a.maxSeconds)}, so this one is ${formatDuration(a.seconds)} long.`, `الحد الأقصى للفيديو على هذا الخادم ${formatDuration(a.maxSeconds)}، لذلك مدة هذا الفيديو ${formatDuration(a.seconds)}.`)}
          </p>
        )}
        {missing ? (
          <p className="muted small">{tr('This video project was deleted.', 'تم حذف مشروع الفيديو هذا.')}</p>
        ) : !view ? (
          <Skeleton h={220} r={12} />
        ) : running && current ? (
          <div className="video-progress">
            <Progress value={pct} label={stageText(current, tr)} detail={`${pct}%`} />
            {thumbs.length > 0 && (
              <div className="video-thumbs" aria-hidden>
                {thumbs.map((t) => <img key={t.id} src={t.image!} alt="" />)}
              </div>
            )}
            <p className="muted xsmall">
              {view.project.data.scenes.length ? `${countText(view.project.data.scenes.length, 'scene', lang)} · ` : ''}
              {tr(
                `${formatDuration(a.seconds)} planned. You can keep chatting or leave — the video keeps being made and is saved to your projects.`,
                `${formatDuration(a.seconds)} مخططة. يمكنك متابعة المحادثة أو المغادرة — يستمر إنشاء الفيديو ويُحفظ في مشاريعك.`,
              )}
            </p>
          </div>
        ) : out ? (
          <div className="video-player" style={{ aspectRatio: `${out.width} / ${out.height}`, maxWidth: out.width < out.height ? 340 : undefined }}>
            <video key={out.fileId} controls playsInline preload="metadata" poster={view.project.thumbnail ?? undefined} src={`/api/files/${out.fileId}`}>
              {view.project.data.settings.subtitles.enabled && !view.project.data.settings.subtitles.burn && out.vttFileId && (
                <track kind="subtitles" src={`/api/files/${out.vttFileId}`} srcLang={view.project.data.settings.lang} label={view.project.data.settings.lang === 'ar' ? 'العربية' : 'English'} default />
              )}
            </video>
          </div>
        ) : failed ? (
          <div className="notice notice-error small" role="alert">
            <strong>{tr('The video could not be finished', 'تعذر إكمال الفيديو')}</strong>
            <div dir="auto">{jobErrorText(failed, tr)}</div>
            <div className="muted xsmall">{tr('No operation was counted. Finished scenes are saved — open the editor to continue.', 'لم تُحتسب أي عملية. المشاهد المنتهية محفوظة — افتح المحرر للمتابعة.')}</div>
          </div>
        ) : cancelled ? (
          <p className="muted small">{tr('This video was stopped before it was finished. No operation was counted.', 'تم إيقاف هذا الفيديو قبل اكتماله. لم تُحتسب أي عملية.')}</p>
        ) : (
          <p className="muted small">{tr('The scenes are ready — open the editor to create the video.', 'المشاهد جاهزة — افتح المحرر لإنشاء الفيديو.')}</p>
        )}
        {out && !running && (
          <p className="muted xsmall ltr-num">
            {formatDuration(out.seconds)} · {out.width}×{out.height} · {countText(out.scenes, 'scene', lang)} · MP4
            {a.voice ? ` · ${tr('voice-over', 'تعليق صوتي')}` : ''}
          </p>
        )}
      </div>
      {!missing && view && (
        <div className="artifact-actions">
          {out && !running && (
            <a className="btn btn-primary btn-sm" href={`/api/files/${out.fileId}?download=1`} download><Download size={15} /> {tr('Download MP4', 'تنزيل MP4')}</a>
          )}
          {out && !running && out.srtFileId && (
            <a className="btn btn-ghost btn-sm" href={`/api/files/${out.srtFileId}?download=1`} download><Captions size={15} /> SRT</a>
          )}
          <Link to={`/video-generator?project=${a.projectId}`} className={`btn btn-sm ${out && !running ? 'btn-secondary' : 'btn-primary'}`}>
            <Clapperboard size={15} /> {running ? tr('Watch the scenes', 'متابعة المشاهد') : tr('Edit the scenes', 'تعديل المشاهد')}
          </Link>
          {running && current && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void videoApi.cancel(current.id).then(() => load()).catch(() => {})}>
              <CircleStop size={15} /> {tr('Stop', 'إيقاف')}
            </button>
          )}
          {out && !running && <Link to="/gallery" className="btn btn-ghost btn-sm"><Images size={15} /> {tr('Saved in your gallery', 'محفوظ في معرضك')}</Link>}
        </div>
      )}
    </div>
  );
}

function WebsiteCard({ run, a }: { run: ToolRun; a: Extract<ChatArtifact, { type: 'website' }> }) {
  const { tr } = useI18n();
  const [ref, visible] = useVisible<HTMLDivElement>();
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [page, setPage] = useState('index.html');
  const load = async () => {
    const r = await api<{ project: Project<{ files: ProjectFile[] }> }>(`/projects/${a.projectId}`, { silent: true });
    setFiles(r.project.data.files);
    return r.project.data.files;
  };
  useEffect(() => {
    if (visible && !files && !missing) load().catch(() => setMissing(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const preview = useMemo(() => (files?.length ? buildPreview(files, page, 'run') : null), [files, page]);
  const htmlPages = a.pages.filter((p) => p.endsWith('.html'));

  return (
    <div className="artifact art-website" ref={ref}>
      <Head
        run={run}
        title={a.title}
        extra={<Badge tone="brand">{a.framework === 'react' ? 'React' : 'HTML/CSS/JS'}</Badge>}
        right={<span className="muted xsmall">{tr(`${a.fileCount} files`, `${a.fileCount} ملفات`)}</span>}
      />
      <div className="artifact-body">
        {a.summary && <p className="small muted" dir="auto">{a.summary}</p>}
        {missing ? (
          <p className="muted small">{tr('This project was deleted.', 'تم حذف هذا المشروع.')}</p>
        ) : (
          <div className="site-preview">
            {preview ? <PreviewFrame html={preview.html} showConsole={false} toolbar={<span className="muted xsmall mono">{page}</span>} /> : <Skeleton h={300} r={12} />}
          </div>
        )}
        {htmlPages.length > 1 && (
          <div className="chips">
            {htmlPages.map((p) => (
              <button key={p} type="button" className={`chip ${p === page ? 'chip-on' : ''}`} onClick={() => setPage(p)}>{p}</button>
            ))}
          </div>
        )}
      </div>
      {!missing && (
        <div className="artifact-actions">
          <Link to={`/website?project=${a.projectId}`} className="btn btn-primary btn-sm"><ExternalLink size={15} /> {tr('Open in Website Builder', 'فتح في منشئ المواقع')}</Link>
          <button type="button" className="btn btn-secondary btn-sm" onClick={async () => void downloadZip(files ?? (await load()), a.title || 'website')}>
            <FileArchive size={15} /> {tr('Download ZIP', 'تنزيل ZIP')}
          </button>
          <Link to="/projects" className="btn btn-ghost btn-sm"><Check size={15} /> {tr('Saved in My projects', 'محفوظ في مشاريعي')}</Link>
        </div>
      )}
    </div>
  );
}

function DocumentCard({ run, a }: { run: ToolRun; a: Extract<ChatArtifact, { type: 'document' }> }) {
  const { tr } = useI18n();
  const look = DOC_LOOK[a.docType];
  const unit = a.docType === 'pptx' ? tr('slides', 'شرائح') : a.docType === 'xlsx' ? tr('sheets', 'أوراق') : tr('blocks', 'فقرات');
  return (
    <div className="artifact art-document" style={{ ['--doc' as string]: look.color } as CSSProperties}>
      <Head run={run} title={`${look.name} · ${a.title}`} right={<span className="muted xsmall">{a.count} {unit}</span>} />
      <div className="artifact-body doc-body">
        <div className="doc-file">
          <span className="doc-icon">{look.icon}</span>
          <div className="grow" style={{ minWidth: 0 }}>
            <strong className="ellipsis" dir="auto">{a.file.name}</strong>
            <span className="muted xsmall">.{a.docType} · {formatBytes(a.file.size)}</span>
          </div>
        </div>
        {a.outline.length > 0 && (
          <ol className="doc-outline">
            {a.outline.map((o, i) => <li key={i} dir="auto">{o}</li>)}
          </ol>
        )}
      </div>
      <div className="artifact-actions">
        <a className="btn btn-primary btn-sm" href={`${a.file.url}?download=1`} download={a.file.name}><Download size={15} /> {tr(`Download .${a.docType}`, `تنزيل .${a.docType}`)}</a>
        <Link to={`/office?project=${a.projectId}`} className="btn btn-secondary btn-sm"><ExternalLink size={15} /> {tr('Open & edit in Office', 'فتح وتعديل في الأوفيس')}</Link>
      </div>
    </div>
  );
}

/** Renders an SVG logo to a PNG of the given size (same-origin file, so the canvas is not tainted). */
async function svgToPng(item: MediaItem, size = 1024) {
  const svg = await (await fetch(item.file.url, { credentials: 'same-origin' })).text();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not render the logo'));
      img.src = url;
    });
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    c.getContext('2d')!.drawImage(img, 0, 0, size, size);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Could not render the logo');
    downloadBlob(blob, item.file.name.replace(/\.svg$/i, '') + '.png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function LogosCard({ run, a, handlers }: { run: ToolRun; a: Extract<ChatArtifact, { type: 'logos' }>; handlers: ArtifactHandlers }) {
  const { tr } = useI18n();
  const toast = useToast();
  return (
    <div className="artifact art-logos">
      <Head run={run} title={a.brandName} extra={a.tagline ? <span className="muted small ellipsis" dir="auto">— {a.tagline}</span> : null} right={<span className="muted xsmall">{a.items.length} {tr('concepts', 'أفكار')}</span>} />
      <div className="artifact-body">
        {a.items.length === 0 ? (
          <p className="muted small">{tr('These logos were deleted from your gallery.', 'حُذفت هذه الشعارات من معرضك.')}</p>
        ) : (
          <div className="logo-grid">
            {a.items.map((it, i) => (
              <figure key={it.id} className="logo-tile" style={{ animationDelay: `${i * 80}ms` }}>
                <button type="button" className="logo-stage" onClick={() => handlers.onImageAction('open', it, a.items)} aria-label={tr('View', 'عرض')}>
                  <img src={it.file.url} alt={String(it.meta.name ?? a.brandName)} loading="lazy" />
                </button>
                <figcaption>
                  <span className="ellipsis small" dir="auto">{String(it.meta.name ?? '')}</span>
                  <span className="row gap-xs">
                    <a className="icon-btn" href={mediaDownloadUrl(it)} download={it.file.name} title={tr('Download SVG', 'تنزيل SVG')} aria-label={tr('Download SVG', 'تنزيل SVG')}><Download size={14} /></a>
                    <button
                      type="button"
                      className="icon-btn"
                      title={tr('Download PNG (1024px)', 'تنزيل PNG (1024px)')}
                      aria-label={tr('Download PNG', 'تنزيل PNG')}
                      onClick={() => svgToPng(it).catch(() => toast('error', tr('Could not export PNG', 'تعذر تصدير PNG')))}
                    >
                      <span className="xsmall mono">PNG</span>
                    </button>
                    <button type="button" className={`icon-btn ${it.favorite ? 'text-danger' : ''}`} aria-pressed={it.favorite} aria-label={tr('Favourite', 'مفضلة')} onClick={() => handlers.onImageAction('favorite', it, a.items)}>
                      <Heart size={14} fill={it.favorite ? 'currentColor' : 'none'} />
                    </button>
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
        {a.palette.length > 0 && (
          <div className="palette-row">
            {a.palette.map((p) => (
              <button
                key={p.hex + p.name}
                type="button"
                className="pal-chip"
                style={{ ['--c' as string]: p.hex }}
                title={`${p.name} · ${p.usage} — ${tr('click to copy', 'انقر للنسخ')}`}
                onClick={() => {
                  void navigator.clipboard?.writeText(p.hex);
                  toast('success', `${p.hex} ${tr('copied', 'تم النسخ')}`);
                }}
              >
                <i aria-hidden />
                <span>{p.name}</span>
                <code dir="ltr">{p.hex}</code>
              </button>
            ))}
            {a.typography?.heading && <span className="muted xsmall">{tr('Fonts', 'الخطوط')}: {a.typography.heading} / {a.typography.body}</span>}
          </div>
        )}
      </div>
      <div className="artifact-actions">
        <Link to="/gallery" className="btn btn-ghost btn-sm"><Images size={15} /> {tr('Saved in your gallery', 'محفوظة في معرضك')}</Link>
      </div>
    </div>
  );
}

function ErrorCard({ a }: { a: Extract<ChatArtifact, { type: 'error' }> }) {
  const { tr } = useI18n();
  const title =
    a.code === 'NOT_CONFIGURED'
      ? tr('This service is not connected yet', 'هذه الخدمة غير متصلة بعد')
      : a.code === 'CONTENT_BLOCKED'
        ? tr('Blocked by the safety system', 'تم الحظر بواسطة نظام الأمان')
        : tr('This step failed', 'تعذر تنفيذ هذه الخطوة');
  return (
    <div className="artifact art-error" role="alert">
      <div className="artifact-head">
        <span className="tool-dot danger"><AlertTriangle size={15} /></span>
        <strong>{title}</strong>
      </div>
      <div className="artifact-body">
        <p className="small" dir="auto">{a.message}</p>
        {a.setup ? (
          <p className="muted xsmall">
            {tr('The server administrator must add the provider API key in the server environment. Nothing was charged.', 'يجب على مسؤول الخادم إضافة مفتاح API الخاص بالمزوّد في إعدادات الخادم. لم تُحتسب أي عملية.')}{' '}
            <Link to="/settings#services">{tr('Service status', 'حالة الخدمات')}</Link>
          </p>
        ) : (
          <p className="muted xsmall">{tr('Nothing was charged for a step that failed.', 'لا تُحتسب الخطوات التي تفشل.')}</p>
        )}
      </div>
    </div>
  );
}

/** Thumbnail of the image a user message refers to (edit / regenerate / enhance). */
export function RefChip({ a }: { a: Extract<ChatArtifact, { type: 'ref' }> }) {
  const { tr } = useI18n();
  const it = a.items[0];
  const label = a.action === 'edit' ? tr('Editing this image', 'تعديل هذه الصورة') : a.action === 'enhance' ? tr('Enhance', 'تحسين') : tr('Regenerate', 'إعادة توليد');
  return (
    <span className="ref-chip">
      {it ? <img src={it.thumbUrl ?? it.file.url} alt="" /> : <Images size={16} />}
      <span className="xsmall">{label}</span>
    </span>
  );
}

