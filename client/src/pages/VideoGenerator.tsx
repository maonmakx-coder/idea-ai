import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowDown, ArrowUp, BookOpen, Box, Camera, Captions, Check, Circle, CircleStop, Clapperboard, Clock, Copy, Crown,
  Download, Droplets, Film, GraduationCap, ImagePlus, Images, Lightbulb, Loader2, Lock, Megaphone, Mic, Music, Palette, PenLine, Plus,
  RefreshCw, Rocket, Save, Settings2, Smile, Sparkles, Star, Trash2, Upload, Wand2, X, Zap,
} from 'lucide-react';
import { api, emitUsageChanged, uploadFiles, type ApiError, type Project, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDialogs } from '../lib/dialogs';
import { useUsage } from '../lib/usage';
import { celebrate } from '../lib/fx';
import { TOOL_BY_ID } from '../lib/tools';
import {
  CAMERA_LABELS, ENGINE_LABELS, TRANSITION_LABELS, VIDEO_STYLE_LABELS, VOICE_LABELS, countText, formatDuration, isActive, jobErrorText, newSceneId,
  reasonText, speechSeconds, stageText, useVideoJob, videoApi,
  type BriefInput, type SceneAsset, type SettingsInput, type VideoAspect, type VideoCaps, type VideoEngine, type VideoJob, type VideoScene,
  type VideoSettings, type VideoView,
} from '../lib/videogen';
import { Badge, Button, Empty, PageHeader, Progress, Segmented, Skeleton, Switch } from '../components/ui';

type Settings = Omit<VideoSettings, 'targetSeconds'>;
type Tr = (en: string, ar: string) => string;
type Lang = 'ar' | 'en';

const pick = (lang: string, pair?: [string, string]) => (pair ? (lang === 'ar' ? pair[1] : pair[0]) : '');
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const STYLE_ICONS: Record<string, ReactNode> = {
  cinematic: <Clapperboard size={18} />, realistic: <Camera size={18} />, '3d': <Box size={18} />, anime: <Star size={18} />,
  cartoon: <Smile size={18} />, 'digital-art': <Palette size={18} />, watercolor: <Droplets size={18} />, minimal: <Circle size={18} />,
};
const STYLE_GRADS: Record<string, string> = {
  cinematic: 'linear-gradient(135deg,#0f172a,#ef4444)', realistic: 'linear-gradient(135deg,#78716c,#f59e0b)', '3d': 'linear-gradient(135deg,#6366f1,#ec4899)',
  anime: 'linear-gradient(135deg,#f472b6,#a78bfa)', cartoon: 'linear-gradient(135deg,#facc15,#f97316)', 'digital-art': 'linear-gradient(135deg,#06b6d4,#8b5cf6)',
  watercolor: 'linear-gradient(135deg,#93c5fd,#f9a8d4)', minimal: 'linear-gradient(135deg,#94a3b8,#e2e8f0)',
};
const ASPECTS: { id: VideoAspect; r: number; label: [string, string] }[] = [
  { id: '16:9', r: 16 / 9, label: ['YouTube', 'يوتيوب'] },
  { id: '9:16', r: 9 / 16, label: ['Reels · TikTok', 'ريلز · تيك توك'] },
  { id: '1:1', r: 1, label: ['Square post', 'منشور مربع'] },
];
const DURATIONS = [15, 30, 60, 120, 300, 600];
const CAMERAS = Object.keys(CAMERA_LABELS);
const TRANSITIONS = Object.keys(TRANSITION_LABELS);

const EXAMPLES: { icon: ReactNode; label: [string, string]; text: [string, string]; seconds: number; style: string }[] = [
  {
    icon: <Megaphone size={14} />, label: ['Ad', 'إعلان'], seconds: 30, style: 'cinematic',
    text: ['A 30-second ad for a specialty coffee shop: the morning rush, latte art, cozy corners, ending on the shop name "Bean & Co".', 'إعلان مدته 30 ثانية لمقهى قهوة مختصة: زحمة الصباح، فن اللاتيه، الزوايا الدافئة، وينتهي باسم المقهى «بن وشركاه».'],
  },
  {
    icon: <GraduationCap size={14} />, label: ['Lesson', 'درس تعليمي'], seconds: 120, style: '3d',
    text: ['An educational video for kids explaining the water cycle: evaporation, clouds, rain, rivers and back to the sea.', 'فيديو تعليمي للأطفال يشرح دورة الماء: التبخر، السحب، المطر، الأنهار ثم العودة إلى البحر.'],
  },
  {
    icon: <Rocket size={14} />, label: ['Short film', 'فيلم قصير'], seconds: 60, style: 'cinematic',
    text: ['A cinematic short film about a lone astronaut who discovers an ancient city hidden under the sand of Mars.', 'فيلم قصير سينمائي عن رائد فضاء وحيد يكتشف مدينة قديمة مدفونة تحت رمال المريخ.'],
  },
  {
    icon: <Camera size={14} />, label: ['Documentary', 'وثائقي'], seconds: 300, style: 'realistic',
    text: ['A nature documentary about a day in the life of a lion pride in the African savanna, from dawn to night.', 'فيلم وثائقي عن يوم في حياة قطيع من الأسود في السافانا الأفريقية من الفجر حتى الليل.'],
  },
  {
    icon: <BookOpen size={14} />, label: ['Story', 'قصة'], seconds: 90, style: 'cartoon',
    text: ['A warm bedtime story about a little camel who dreams of seeing the sea for the first time.', 'قصة دافئة قبل النوم عن جمل صغير يحلم برؤية البحر لأول مرة.'],
  },
];

const defaultVoice = (lang: Lang) => (lang === 'ar' ? 'onyx' : 'marin');
const initialSettings = (lang: Lang, caps: VideoCaps | null): Settings => ({
  aspect: '16:9',
  resolution: 720,
  engine: caps?.defaultEngine ?? 'motion',
  style: 'cinematic',
  lang,
  voice: { enabled: caps?.voice ?? true, voice: defaultVoice(lang) },
  subtitles: { enabled: true, burn: true },
  music: null,
  keyframes: true,
});
const settingsInput = (s: Settings): SettingsInput => ({
  aspect: s.aspect, resolution: s.resolution, engine: s.engine, style: s.style, lang: s.lang,
  voice: s.voice, subtitles: s.subtitles, music: s.music, keyframes: s.keyframes,
});

/** Planned length, as the server estimates it: a scene lasts at least as long as its voice-over. */
function estimateLength(scenes: VideoScene[], s: Settings) {
  let total = 0;
  scenes.forEach((sc, i) => {
    const speech = s.voice.enabled ? speechSeconds(sc.narration, s.lang) : 0;
    const t = i < scenes.length - 1 ? (sc.transition === 'none' ? 1 / 25 : 0.6) : 0;
    total += Math.max(Number.isFinite(sc.seconds) ? clamp(sc.seconds, 2, 30) : 6, speech + t) - t;
  });
  return total;
}

/** Roughly how many scenes the planner writes for a length (it decides the exact number). */
const approxScenes = (seconds: number, images: number, max: number) =>
  images || clamp(Math.round(seconds / (seconds <= 20 ? 4 : seconds <= 60 ? 6 : 8)), 1, max);

/** A clock that ticks while `on` (for elapsed times). */
function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export default function VideoGenerator() {
  const { tr, lang } = useI18n();
  const [params, setParams] = useSearchParams();
  const tool = TOOL_BY_ID['video-ai'];
  const projectId = params.get('project');
  const [caps, setCaps] = useState<VideoCaps | null>(null);
  const [capsFailed, setCapsFailed] = useState(false);
  const [opened, setOpened] = useState<VideoView | null>(null);

  useEffect(() => {
    let off = false;
    videoApi.caps().then((c) => !off && setCaps(c)).catch(() => !off && setCapsFailed(true));
    return () => {
      off = true;
    };
  }, []);

  const open = (v: VideoView) => {
    setOpened(v);
    setParams({ project: v.project.id });
  };
  const resume = (id: string) => {
    setOpened(null);
    setParams({ project: id });
  };
  const startNew = () => {
    setOpened(null);
    setParams({});
  };

  return (
    <div className="page wide video-gen" style={{ ['--tool' as string]: tool.color, ['--tool-grad' as string]: tool.grad }}>
      <PageHeader
        icon={tool.icon(24)}
        color={tool.color}
        grad={tool.grad}
        title={lang === 'ar' ? tool.name[1] : tool.name[0]}
        subtitle={lang === 'ar' ? tool.tagline[1] : tool.tagline[0]}
        actions={
          <>
            <Link to="/projects" className="btn btn-ghost"><Film size={16} /> {tr('My videos', 'فيديوهاتي')}</Link>
            <Link to="/gallery" className="btn btn-secondary"><Images size={16} /> {tr('Gallery', 'المعرض')}</Link>
          </>
        }
      />
      {caps && <ServiceNotice caps={caps} tr={tr} />}
      {capsFailed && (
        <div className="notice notice-error" role="alert">{tr('Could not reach the video service. Check your connection and reload the page.', 'تعذر الوصول إلى خدمة الفيديو. تحقق من الاتصال وأعد تحميل الصفحة.')}</div>
      )}
      {projectId ? (
        <Editor key={projectId} id={projectId} caps={caps} initial={opened?.project.id === projectId ? opened : null} onNew={startNew} />
      ) : (
        <Brief caps={caps} onOpen={open} onResume={resume} />
      )}
    </div>
  );
}

/** What is missing on the server, in plain words (no fake results: the buttons stay honest about it). */
function ServiceNotice({ caps, tr }: { caps: VideoCaps; tr: Tr }) {
  if (!caps.ffmpeg) {
    return (
      <div className="notice notice-warn service-notice" role="status">
        <Settings2 size={20} />
        <div>
          <strong>{tr('Video rendering is not available on this server', 'إنشاء الفيديو غير متاح على هذا الخادم')}</strong>
          <p className="small">{tr('ffmpeg is not installed on the server, so no video can be made. No operations are counted.', 'برنامج ffmpeg غير مثبت على الخادم، لذلك لا يمكن إنشاء أي فيديو. لن تُحتسب أي عمليات.')}</p>
        </div>
      </div>
    );
  }
  if (!caps.engines.motion.available && !caps.engines.clips.available) {
    return (
      <div className="notice notice-warn service-notice" role="status">
        <Settings2 size={20} />
        <div>
          <strong>{tr('AI video generation is not connected yet', 'توليد الفيديو بالذكاء الاصطناعي غير متصل بعد')}</strong>
          <p className="small">
            {tr(
              'The server administrator must set OPENAI_API_KEY (AI pictures and voice-over), and optionally REPLICATE_API_TOKEN + REPLICATE_VIDEO_MODEL for generated video clips. You can still turn your own images into a video without voice-over.',
              'يجب على مسؤول الخادم إعداد OPENAI_API_KEY (صور الذكاء الاصطناعي والتعليق الصوتي)، واختياريًا REPLICATE_API_TOKEN و REPLICATE_VIDEO_MODEL لمقاطع الفيديو المولّدة. لا يزال بإمكانك تحويل صورك إلى فيديو بدون تعليق صوتي.',
            )}
          </p>
        </div>
      </div>
    );
  }
  return null;
}

// ---------------------------------------------------------------- brief (new video)

function Brief({ caps, onOpen, onResume }: { caps: VideoCaps | null; onOpen: (v: VideoView) => void; onResume: (projectId: string) => void }) {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const { usage } = useUsage();
  const [source, setSource] = useState<'text' | 'images'>('text');
  const [prompt, setPrompt] = useState('');
  const [images, setImages] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [seconds, setSeconds] = useState(30);
  const [settings, setSettings] = useState<Settings>(() => initialSettings(lang, caps));
  const engineChosen = useRef(false);
  const [busy, setBusy] = useState<null | 'create' | 'plan' | 'manual'>(null);
  const [active, setActive] = useState<VideoJob | null>(null);
  const [recent, setRecent] = useState<Project[] | null>(null);

  useEffect(() => {
    if (!caps) return;
    setSettings((s) => ({
      ...s,
      engine: engineChosen.current ? s.engine : caps.defaultEngine,
      voice: caps.voice ? s.voice : { ...s.voice, enabled: false },
    }));
  }, [caps]);

  useEffect(() => {
    let off = false;
    videoApi.active().then((r) => !off && setActive(r.job)).catch(() => {});
    api<{ projects: Project[] }>('/projects?type=video&limit=24', { silent: true })
      .then((r) => !off && setRecent(r.projects.filter((p) => p.subtype === 'ai-video')))
      .catch(() => !off && setRecent([]));
    return () => {
      off = true;
    };
  }, []);

  const max = caps?.maxSeconds ?? 600;
  const secs = clamp(seconds, 5, max);
  const planner = caps?.planner ?? true;
  const withText = prompt.trim().length >= 3;
  const scenesGuess = approxScenes(secs, source === 'images' ? images.length : 0, caps?.maxScenes ?? 120);
  const remaining = usage?.remaining ?? null;

  const patch = (p: Partial<Settings>) => {
    if (p.engine) engineChosen.current = true;
    setSettings((s) => ({ ...s, ...p }));
  };

  const addImages = async (files: File[]) => {
    const ok = files.filter((f) => /^image\/(png|jpe?g|webp)$/.test(f.type));
    if (ok.length < files.length) toast('error', tr('Only PNG, JPEG or WebP images can be used.', 'يمكن استخدام صور PNG أو JPEG أو WebP فقط.'));
    const room = 60 - images.length;
    if (!ok.length) return;
    if (room <= 0) return toast('error', tr('A video can use up to 60 images.', 'يمكن أن يستخدم الفيديو 60 صورة كحد أقصى.'));
    setUploading(true);
    try {
      const up = await uploadFiles(ok.slice(0, room));
      setImages((x) => [...x, ...up]);
    } catch {
      /* the global notice explains */
    } finally {
      setUploading(false);
    }
  };

  const brief = (): BriefInput => ({
    prompt: prompt.trim(),
    seconds: secs,
    imageFileIds: source === 'images' ? images.map((f) => f.id) : [],
    settings: settingsInput(settings),
  });

  const run = async (kind: 'create' | 'plan' | 'manual') => {
    if (busy) return;
    if (source === 'images' && !images.length) return toast('error', tr('Upload at least one image first.', 'ارفع صورة واحدة على الأقل أولاً.'));
    if (kind !== 'manual' && !withText) return toast('error', tr('Describe your video first (a sentence or two is enough).', 'اكتب وصف الفيديو أولاً (جملة أو جملتان تكفي).'));
    setBusy(kind);
    try {
      const v =
        kind === 'create'
          ? await videoApi.create(brief())
          : kind === 'plan'
            ? await videoApi.plan(brief())
            : await videoApi.manual({ title: prompt.trim().slice(0, 80) || undefined, seconds: secs, imageFileIds: (source === 'images' ? images : []).map((f) => f.id), settings: settingsInput(settings) });
      if (kind === 'create') emitUsageChanged();
      onOpen(v);
    } catch {
      /* the global notice (quota, not configured, busy…) explains */
    } finally {
      setBusy(null);
    }
  };

  const canAi = planner && withText;

  return (
    <div className="studio-grid">
      <aside className="studio-panel">
        <div className="seg studio-mode" role="tablist">
          <button role="tab" aria-selected={source === 'text'} className={source === 'text' ? 'active' : ''} onClick={() => setSource('text')}><Sparkles size={15} /> {tr('From text', 'من نص')}</button>
          <button role="tab" aria-selected={source === 'images'} className={source === 'images' ? 'active' : ''} onClick={() => setSource('images')}><Images size={15} /> {tr('From my images', 'من صوري')}</button>
        </div>

        {source === 'images' && (
          <div className="studio-section">
            <span className="field-label">{tr('Your images (each one becomes a scene)', 'صورك (كل صورة تصبح مشهدًا)')}</span>
            {images.length > 0 && (
              <div className="vg-thumbs">
                {images.map((f, i) => (
                  <div key={f.id} className="vg-thumb">
                    <img src={f.url} alt={f.name} />
                    <span className="vg-thumb-n">{i + 1}</span>
                    <button type="button" className="icon-btn" aria-label={tr('Remove', 'إزالة')} onClick={() => setImages((x) => x.filter((y) => y.id !== f.id))}><X size={13} /></button>
                  </div>
                ))}
              </div>
            )}
            <label
              className={`dropzone ${uploading ? 'busy' : ''}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void addImages(Array.from(e.dataTransfer.files));
              }}
            >
              {uploading ? <Loader2 className="spin" size={24} /> : <Upload size={24} />}
              <strong>{uploading ? tr('Uploading…', 'جارٍ الرفع…') : images.length ? tr('Add more images', 'إضافة صور أخرى') : tr('Upload images', 'ارفع الصور')}</strong>
              <span className="muted small">{tr('PNG, JPEG or WebP — up to 60, in the order of the video.', 'PNG أو JPEG أو WebP — حتى 60 صورة، بترتيب الفيديو.')}</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden multiple onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                void addImages(files);
              }} />
            </label>
          </div>
        )}

        <div className="studio-section">
          <label className="field-label" htmlFor="vg-prompt">
            {source === 'text' ? tr('Describe your video', 'صف الفيديو الذي تريده') : tr('What should the video say? (optional)', 'ماذا يقول الفيديو؟ (اختياري)')}
          </label>
          <div className="prompt-box">
            <textarea
              id="vg-prompt"
              dir="auto"
              rows={source === 'text' ? 5 : 3}
              maxLength={4000}
              value={prompt}
              placeholder={
                source === 'text'
                  ? tr('e.g. A 1-minute ad for an electric car driving through the desert at sunset, with an inspiring voice-over…', 'مثال: إعلان مدته دقيقة لسيارة كهربائية تقطع الصحراء وقت الغروب مع تعليق صوتي ملهم…')
                  : tr('e.g. Introduce our restaurant: the dishes, the chef and the atmosphere. The AI writes a voice-over for your images.', 'مثال: عرّف بمطعمنا: الأطباق والطاهي والأجواء. يكتب الذكاء الاصطناعي تعليقًا صوتيًا لصورك.')
              }
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void run(source === 'images' && !withText ? 'manual' : 'create');
              }}
            />
            <span className="prompt-count">{prompt.length}/4000</span>
          </div>
          {source === 'text' && (
            <div className="chip-row">
              <Lightbulb size={14} className="muted" />
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label[0]}
                  type="button"
                  className="chip"
                  onClick={() => {
                    setPrompt(pick(lang, ex.text));
                    setSeconds(Math.min(ex.seconds, max));
                    patch({ style: ex.style });
                  }}
                >
                  {ex.icon} {pick(lang, ex.label)}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="studio-section">
          <div className="row between">
            <span className="field-label">{tr('Length', 'المدة')}</span>
            <strong className="vg-length ltr-num">{formatDuration(secs)}</strong>
          </div>
          <div className="chip-row">
            {DURATIONS.filter((d) => d <= max).map((d) => (
              <button key={d} type="button" className={`chip ${secs === d ? 'active' : ''}`} aria-pressed={secs === d} onClick={() => setSeconds(d)}>
                {d < 60 ? tr(`${d} s`, `${d} ث`) : tr(`${d / 60} min`, d === 60 ? 'دقيقة' : d === 120 ? 'دقيقتان' : `${d / 60} دقائق`)}
              </button>
            ))}
          </div>
          <input type="range" className="vg-range" min={5} max={max} step={5} value={secs} onChange={(e) => setSeconds(Number(e.target.value))} aria-label={tr('Video length in seconds', 'مدة الفيديو بالثواني')} />
          <p className="muted xsmall">
            {source === 'images' && images.length
              ? tr(`${countText(images.length, 'scene', 'en')} — about ${Math.max(3, Math.round(secs / images.length))} s each.`, `${countText(images.length, 'scene', 'ar')} — حوالي ${Math.max(3, Math.round(secs / images.length))} ث لكل مشهد.`)
              : tr(`About ${countText(scenesGuess, 'scene', 'en')}. Up to ${formatDuration(max)} per video on this server.`, `حوالي ${countText(scenesGuess, 'scene', 'ar')}. الحد الأقصى ${formatDuration(max)} لكل فيديو على هذا الخادم.`)}
            {secs > 120 && ` ${tr('Long videos are made scene by scene and joined automatically — this takes a while.', 'الفيديوهات الطويلة تُنشأ مشهدًا بمشهد ثم تُدمج تلقائيًا — يستغرق ذلك بعض الوقت.')}`}
          </p>
        </div>

        <SettingsForm value={settings} onChange={patch} caps={caps} />

        <div className="studio-cta">
          {source === 'images' && !withText ? (
            <>
              <Button size="lg" className="full glow-btn" loading={busy === 'manual'} disabled={Boolean(busy) || !images.length} onClick={() => void run('manual')} icon={<Clapperboard size={18} />}>
                {tr('Build scenes from my images', 'إنشاء المشاهد من صوري')}
              </Button>
              <p className="muted xsmall center">
                {tr('Free. You can add text, voice-over and music to each scene next.', 'مجاني. يمكنك بعد ذلك إضافة نص وتعليق صوتي وموسيقى لكل مشهد.')}
              </p>
            </>
          ) : (
            <>
              <Button size="lg" className="full glow-btn" loading={busy === 'create'} disabled={Boolean(busy) || !canAi} onClick={() => void run('create')} icon={<Sparkles size={18} />}>
                {tr('Create video now', 'أنشئ الفيديو الآن')}
              </Button>
              <Button variant="secondary" className="full" loading={busy === 'plan'} disabled={Boolean(busy) || !canAi} onClick={() => void run('plan')} icon={<Wand2 size={16} />}>
                {tr('Write the scenes first, then edit', 'اكتب المشاهد أولاً ثم عدّلها')}
              </Button>
              {!planner ? (
                <p className="xsmall center text-warn">
                  {tr('The AI script writer is not connected on this server (ANTHROPIC_API_KEY). You can still write the scenes yourself, or build them from your images.', 'كاتب السيناريو بالذكاء الاصطناعي غير متصل على هذا الخادم (ANTHROPIC_API_KEY). ما زال بإمكانك كتابة المشاهد بنفسك، أو إنشاؤها من صورك.')}
                </p>
              ) : (
                <p className="muted xsmall center">
                  <Zap size={12} /> {tr('Create now: 1 AI operation, counted only when the video is finished. Scenes first: 1 for the script + 1 for the video.', 'الإنشاء الآن: عملية واحدة تُحتسب فقط عند اكتمال الفيديو. المشاهد أولاً: عملية للسيناريو + عملية للفيديو.')}
                  {remaining !== null && ` · ${tr(`${remaining} left`, `متبقٍ ${remaining}`)}`}
                </p>
              )}
              <Button variant="ghost" size="sm" className="full" loading={busy === 'manual'} disabled={Boolean(busy)} onClick={() => void run('manual')} icon={<PenLine size={15} />}>
                {tr('Or write the scenes yourself (free)', 'أو اكتب المشاهد بنفسك (مجانًا)')}
              </Button>
            </>
          )}
        </div>
      </aside>

      <section className="studio-results">
        {active && (
          <div className="notice notice-info vg-active" role="status">
            <Loader2 className="spin" size={18} />
            <div>
              <strong>{tr('A video is being made', 'يتم إنشاء فيديو الآن')}</strong>
              <div className="small muted">{stageText(active, tr)} · {Math.round(active.progress * 100)}%</div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => onResume(active.projectId)}>{tr('View progress', 'عرض التقدم')}</Button>
          </div>
        )}

        <div className="vg-how">
          {[
            { icon: <Wand2 size={20} />, t: tr('Script & scenes', 'السيناريو والمشاهد'), d: tr('The AI writes the story and splits it into scenes you can edit.', 'يكتب الذكاء الاصطناعي القصة ويقسمها إلى مشاهد قابلة للتعديل.') },
            { icon: <ImagePlus size={20} />, t: tr('Pictures or clips', 'صور أو مقاطع'), d: tr('Each scene gets an AI picture (or a generated video clip) — or your own image.', 'يحصل كل مشهد على صورة بالذكاء الاصطناعي (أو مقطع فيديو مولّد) — أو صورتك.') },
            { icon: <Mic size={20} />, t: tr('Voice, subtitles, music', 'صوت وترجمة وموسيقى'), d: tr('Arabic or English voice-over, timed subtitles and your background music.', 'تعليق صوتي عربي أو إنجليزي، ترجمة متزامنة وموسيقاك الخلفية.') },
            { icon: <Film size={20} />, t: tr('One MP4', 'ملف MP4 واحد'), d: tr('Camera motion and transitions join everything into one video you can preview and download.', 'حركة الكاميرا والانتقالات تجمع كل شيء في فيديو واحد تعاينه وتنزّله.') },
          ].map((s, i) => (
            <div key={s.t} className="vg-how-step" style={{ animationDelay: `${i * 70}ms` }}>
              <span className="vg-how-icon">{s.icon}</span>
              <span className="vg-how-n">{i + 1}</span>
              <strong>{s.t}</strong>
              <p className="muted small">{s.d}</p>
            </div>
          ))}
        </div>

        {caps && <EngineFacts caps={caps} />}

        <div className="recent-head">
          <h3>{tr('Your AI videos', 'فيديوهاتك بالذكاء الاصطناعي')}</h3>
          <Link to="/projects" className="small">{tr('All projects', 'كل المشاريع')}</Link>
        </div>
        {recent === null ? (
          <div className="vg-recent">{[0, 1, 2].map((i) => <Skeleton key={i} h={150} r={14} />)}</div>
        ) : recent.length ? (
          <div className="vg-recent">
            {recent.map((p) => (
              <button key={p.id} type="button" className="vg-recent-card" onClick={() => onResume(p.id)}>
                <span className="vg-recent-media">{p.thumbnail ? <img src={p.thumbnail} alt="" loading="lazy" /> : <Film size={26} />}</span>
                <span className="vg-recent-title" dir="auto">{p.title}</span>
                <span className="muted xsmall">{new Date(p.updatedAt).toLocaleDateString(lang === 'ar' ? 'ar' : 'en', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
              </button>
            ))}
          </div>
        ) : (
          <Empty icon={<Film size={28} />} title={tr('No AI videos yet', 'لا توجد فيديوهات بعد')} text={tr('Your videos and their scenes are saved here, so you can edit and re-create them later.', 'تُحفظ فيديوهاتك ومشاهدها هنا لتعدّلها وتعيد إنشاءها لاحقًا.')} />
        )}
      </section>
    </div>
  );
}

/** What this server can really do (engines, clip lengths, maximum length). */
function EngineFacts({ caps }: { caps: VideoCaps }) {
  const { tr, lang } = useI18n();
  const clips = caps.engines.clips;
  return (
    <div className="vg-facts">
      <div className={`vg-fact ${caps.engines.motion.available ? 'on' : 'off'}`}>
        {caps.engines.motion.available ? <Check size={16} /> : <X size={16} />}
        <div>
          <strong>{pick(lang, ENGINE_LABELS.motion)}</strong>
          <p className="muted xsmall">
            {caps.engines.motion.available
              ? tr('Every scene is an AI picture brought to life with smooth camera moves. Works for any length.', 'كل مشهد صورة بالذكاء الاصطناعي تتحرك بحركات كاميرا سلسة. يعمل لأي مدة.')
              : reasonText(caps.engines.motion.reason, tr)}
          </p>
        </div>
      </div>
      <div className={`vg-fact ${clips.available ? 'on' : 'off'}`}>
        {clips.available ? <Check size={16} /> : <X size={16} />}
        <div>
          <strong>{pick(lang, ENGINE_LABELS.clips)}</strong>
          <p className="muted xsmall">
            {clips.available ? (
              <>
                {tr('Real motion from', 'حركة حقيقية من')} <bdi className="vg-model" dir="ltr">{clips.model}</bdi>{' '}
                {tr('— clips of', '— مقاطع مدتها')} <bdi className="ltr-num" dir="ltr">{(clips.clipSeconds ?? []).join(' / ') || `${clips.clipRange?.[0]}–${clips.clipRange?.[1]}`}</bdi>{' '}
                {tr('s, joined into one video.', 'ث تُدمج في فيديو واحد.')}
              </>
            ) : (
              reasonText(clips.reason, tr)
            )}
          </p>
        </div>
      </div>
      <div className="vg-fact on">
        <Clock size={16} />
        <div>
          <strong>{tr(`Up to ${formatDuration(caps.maxSeconds)} per video`, `حتى ${formatDuration(caps.maxSeconds)} لكل فيديو`)}</strong>
          <p className="muted xsmall">{tr(`Long videos are split into up to ${countText(caps.maxScenes, 'scene', 'en')}, made one by one and joined.`, `تُقسّم الفيديوهات الطويلة إلى ${countText(caps.maxScenes, 'scene', 'ar')} كحد أقصى، تُنشأ واحدًا تلو الآخر ثم تُدمج.`)}</p>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- settings

function SettingsForm({ value, onChange, caps, locked }: { value: Settings; onChange: (p: Partial<Settings>) => void; caps: VideoCaps | null; locked?: boolean }) {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [uploading, setUploading] = useState(false);
  const [musicName, setMusicName] = useState<string | null>(null);
  const premium = caps?.premium ?? false;
  const voices = caps?.voices ?? Object.keys(VOICE_LABELS);
  const styles = caps?.styles ?? Object.keys(VIDEO_STYLE_LABELS);
  const voiceOk = caps?.voice ?? true;

  const addMusic = async (f: File) => {
    if (!/^audio\//.test(f.type)) return toast('error', tr('Choose an audio file (MP3, WAV, M4A or OGG).', 'اختر ملفًا صوتيًا (MP3 أو WAV أو M4A أو OGG).'));
    setUploading(true);
    try {
      const [up] = await uploadFiles([f]);
      setMusicName(up.name);
      onChange({ music: { fileId: up.id, volume: value.music?.volume ?? 0.25 } });
    } catch {
      /* explained by the global notice */
    } finally {
      setUploading(false);
    }
  };

  const engineCard = (id: VideoEngine) => {
    const e = caps?.engines[id];
    const off = Boolean(caps) && !e?.available;
    return (
      <button
        key={id}
        type="button"
        className={`vg-engine ${value.engine === id ? 'active' : ''}`}
        aria-pressed={value.engine === id}
        disabled={off && value.engine !== id}
        title={off ? reasonText(e?.reason, tr) : undefined}
        onClick={() => onChange({ engine: id })}
      >
        <span className="vg-engine-icon">{id === 'motion' ? <Camera size={17} /> : <Film size={17} />}</span>
        <span>
          <strong>{pick(lang, ENGINE_LABELS[id])}</strong>
          <span className="xsmall muted">
            {off
              ? tr('Not connected on this server', 'غير متصل على هذا الخادم')
              : id === 'motion'
                ? tr('Fast and reliable, any length', 'سريع وموثوق لأي مدة')
                : tr('Real movement, slower', 'حركة حقيقية، أبطأ')}
          </span>
        </span>
      </button>
    );
  };

  return (
    <fieldset className="vg-settings" disabled={locked}>
      <div className="studio-section">
        <span className="field-label">{tr('Format', 'المقاس')}</span>
        <div className="vg-aspects">
          {ASPECTS.map((a) => (
            <button key={a.id} type="button" className={`aspect-card ${value.aspect === a.id ? 'active' : ''}`} aria-pressed={value.aspect === a.id} onClick={() => onChange({ aspect: a.id })}>
              <span className="aspect-shape" style={{ width: a.r >= 1 ? 30 : 30 * a.r, height: a.r >= 1 ? 30 / a.r : 30 }} />
              <span className="xsmall"><strong className="ltr-num">{a.id}</strong> · {pick(lang, a.label)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="studio-section">
        <span className="field-label">{tr('Visual style', 'النمط البصري')}</span>
        <div className="style-grid vg-styles">
          {styles.map((s) => (
            <button key={s} type="button" className={`style-card ${value.style === s ? 'active' : ''}`} onClick={() => onChange({ style: s })} aria-pressed={value.style === s} style={{ ['--sg' as string]: STYLE_GRADS[s] }}>
              <span className="style-swatch">{STYLE_ICONS[s] ?? <Sparkles size={18} />}</span>
              <span>{pick(lang, VIDEO_STYLE_LABELS[s]) || s}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="studio-section two">
        <div>
          <span className="field-label">{tr('Video language', 'لغة الفيديو')}</span>
          <Segmented options={[{ id: 'ar', label: 'العربية' }, { id: 'en', label: 'English' }]} value={value.lang} onChange={(l) => onChange({ lang: l })} label={tr('Video language', 'لغة الفيديو')} />
        </div>
        <div>
          <span className="field-label">{tr('Quality', 'الجودة')}</span>
          <div className="seg" role="radiogroup" aria-label={tr('Quality', 'الجودة')}>
            <button type="button" role="radio" aria-checked={value.resolution === 720} className={value.resolution === 720 ? 'active' : ''} onClick={() => onChange({ resolution: 720 })}>720p</button>
            <button
              type="button"
              role="radio"
              aria-checked={value.resolution === 1080}
              className={value.resolution === 1080 ? 'active' : ''}
              disabled={!premium && value.resolution !== 1080}
              title={premium ? undefined : tr('Full HD is for subscribers', 'الدقة الكاملة للمشتركين')}
              onClick={() => onChange({ resolution: 1080 })}
            >
              1080p <Crown size={12} className="text-gold" />
            </button>
          </div>
        </div>
      </div>
      {!premium && (
        <p className="muted xsmall vg-tight">
          <Crown size={12} className="text-gold" /> {tr('Full HD 1080p is included with a subscription.', 'دقة 1080p الكاملة متاحة مع الاشتراك.')} <Link to="/pricing">{tr('See plans', 'عرض الخطط')}</Link>
        </p>
      )}

      <div className="studio-section">
        <span className="field-label">{tr('Sound & text', 'الصوت والنص')}</span>
        <Switch
          checked={value.voice.enabled && voiceOk}
          onChange={(v) => onChange({ voice: { ...value.voice, enabled: v && voiceOk } })}
          label={voiceOk ? tr('AI voice-over', 'تعليق صوتي بالذكاء الاصطناعي') : tr('AI voice-over (needs OPENAI_API_KEY on the server)', 'تعليق صوتي (يتطلب OPENAI_API_KEY على الخادم)')}
        />
        {value.voice.enabled && voiceOk && (
          <select className="vg-select" value={value.voice.voice} onChange={(e) => onChange({ voice: { enabled: true, voice: e.target.value } })} aria-label={tr('Voice', 'الصوت')}>
            {voices.map((v) => (
              <option key={v} value={v}>{pick(lang, VOICE_LABELS[v]) || v}</option>
            ))}
          </select>
        )}
        <Switch checked={value.subtitles.enabled} onChange={(v) => onChange({ subtitles: { enabled: v, burn: value.subtitles.burn } })} label={tr('Automatic subtitles', 'ترجمة نصية تلقائية')} />
        {value.subtitles.enabled && (
          <Segmented
            options={[{ id: 'burn', label: tr('Shown on the video', 'ظاهرة على الفيديو') }, { id: 'file', label: tr('Separate file (SRT)', 'ملف منفصل (SRT)') }]}
            value={value.subtitles.burn ? 'burn' : 'file'}
            onChange={(v) => onChange({ subtitles: { enabled: true, burn: v === 'burn' } })}
            label={tr('Subtitles', 'الترجمة')}
          />
        )}
      </div>

      <div className="studio-section">
        <span className="field-label"><Music size={14} /> {tr('Background music (optional)', 'موسيقى خلفية (اختياري)')}</span>
        {value.music ? (
          <div className="vg-music">
            <audio controls preload="none" src={`/api/files/${value.music.fileId}`} />
            {musicName && <span className="xsmall muted" dir="auto">{musicName}</span>}
            <label className="vg-volume">
              <span className="xsmall">{tr('Volume', 'مستوى الصوت')} {Math.round(value.music.volume * 100)}%</span>
              <input type="range" min={0} max={1} step={0.05} value={value.music.volume} onChange={(e) => onChange({ music: { ...value.music!, volume: Number(e.target.value) } })} />
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setMusicName(null); onChange({ music: null }); }}><X size={14} /> {tr('Remove music', 'إزالة الموسيقى')}</button>
          </div>
        ) : (
          <label className={`btn btn-ghost btn-sm vg-upload ${uploading ? 'is-loading' : ''}`}>
            {uploading ? <Loader2 className="spin" size={14} /> : <Upload size={14} />} {tr('Upload music (MP3, WAV, M4A)', 'رفع موسيقى (MP3 أو WAV أو M4A)')}
            <input type="file" accept="audio/*" hidden disabled={uploading || locked} onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void addMusic(f);
            }} />
          </label>
        )}
        {value.music && value.voice.enabled && <p className="muted xsmall">{tr('The music is lowered automatically while the voice-over speaks.', 'تنخفض الموسيقى تلقائيًا أثناء التعليق الصوتي.')}</p>}
      </div>

      <div className="studio-section">
        <span className="field-label">{tr('Video engine', 'محرك الفيديو')}</span>
        <div className="vg-engines">{(['motion', 'clips'] as VideoEngine[]).map(engineCard)}</div>
        {value.engine === 'clips' && caps && !caps.engines.clips.available && (
          <p className="xsmall text-warn">{tr('Generated clips are not connected on this server — choose the other engine.', 'المقاطع المولّدة غير متصلة على هذا الخادم — اختر المحرك الآخر.')}</p>
        )}
        {value.engine === 'clips' && (
          <Switch
            checked={value.keyframes}
            onChange={(v) => onChange({ keyframes: v })}
            label={tr('Start each clip from an AI picture (more consistent look)', 'ابدأ كل مقطع من صورة بالذكاء الاصطناعي (مظهر أكثر اتساقًا)')}
          />
        )}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------- editor (one project)

interface Draft {
  title: string;
  settings: Settings;
  scenes: VideoScene[];
}
interface Force {
  images: Set<string>;
  voices: Set<string>;
  clips: Set<string>;
}
const noForce = (): Force => ({ images: new Set(), voices: new Set(), clips: new Set() });

const draftOf = (v: VideoView): Draft => {
  const { targetSeconds: _target, ...settings } = v.project.data.settings;
  return { title: v.project.title || v.project.data.title, settings, scenes: v.project.data.scenes };
};

const payload = (d: Draft) => ({
  title: d.title.trim().slice(0, 120) || undefined,
  settings: settingsInput(d.settings),
  scenes: d.scenes.map((s) => ({
    id: s.id,
    narration: s.narration.slice(0, 1200),
    visual: s.visual.slice(0, 2000),
    camera: s.camera,
    transition: s.transition,
    caption: s.caption.slice(0, 120),
    seconds: clamp(Math.round((Number.isFinite(s.seconds) ? s.seconds : 6) * 10) / 10, 2, 30),
    imageFileId: s.image?.source === 'upload' ? s.image.fileId : null,
  })),
});

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

function Editor({ id, caps, initial, onNew }: { id: string; caps: VideoCaps | null; initial: VideoView | null; onNew: () => void }) {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const dialogs = useDialogs();
  const { usage } = useUsage();
  const [view, setView] = useState<VideoView | null>(initial);
  const [draft, setDraft] = useState<Draft | null>(initial ? draftOf(initial) : null);
  const [missing, setMissing] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [force, setForce] = useState<Force>(noForce);
  const [starting, setStarting] = useState(false);
  const [uploadingScene, setUploadingScene] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(initial?.job && isActive(initial.job) ? initial.job.id : null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const rev = useRef(0);
  const savedRev = useRef(0);
  const inflight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const boardRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(async () => {
    try {
      const v = await videoApi.get(id);
      setView(v);
      if (rev.current === savedRev.current) setDraft(draftOf(v));
      return v;
    } catch (e) {
      if ((e as ApiError).status === 404) setMissing(true);
      else toast('error', (e as Error).message);
      return null;
    }
  }, [id, toast]);

  useEffect(() => {
    void reload().then((v) => {
      if (v?.job && isActive(v.job)) setJobId(v.job.id);
    });
  }, [reload]);

  const { job, scenes: live, setJob } = useVideoJob(jobId, {
    initial: initial?.job ?? null,
    onEnd: (j) => {
      void reload();
      if (j.status === 'done' && j.result) {
        celebrate();
        toast('success', tr(`Your video is ready — ${formatDuration(j.result.seconds)}`, `الفيديو جاهز — ${formatDuration(j.result.seconds)}`));
      } else if (j.status === 'error') toast('error', jobErrorText(j, tr));
      else if (j.status === 'cancelled') toast('info', tr('Video stopped — no operation was counted.', 'تم إيقاف الفيديو — لم تُحتسب أي عملية.'));
    },
  });

  const current = job && job.id === jobId ? job : (view?.job ?? null);
  const running = isActive(current);
  const locked = running || starting;

  const save = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (inflight.current) await inflight.current;
    const d = draftRef.current;
    if (!d || rev.current === savedRev.current) return true;
    const r = rev.current;
    setSaveState('saving');
    const p = (async () => {
      try {
        const v = await videoApi.save(id, payload(d));
        savedRev.current = r;
        setView(v);
        if (rev.current === r) {
          // Adopt the server's copy (new ids, pictures) but keep the title as typed (the server trims it).
          setDraft((cur) => ({ ...draftOf(v), title: cur && cur.title.trim() === v.project.title ? cur.title : v.project.title }));
          setSaveState('saved');
        } else setSaveState('dirty');
        return true;
      } catch {
        setSaveState('error');
        return false;
      }
    })();
    inflight.current = p;
    const ok = await p;
    inflight.current = null;
    if (ok && rev.current !== savedRev.current) timer.current = setTimeout(() => void save(), 1200);
    return ok;
  }, [id]);

  const edit = useCallback(
    (fn: (d: Draft) => Draft) => {
      setDraft((d) => (d ? fn(d) : d));
      rev.current++;
      setSaveState('dirty');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), 1200);
    },
    [save],
  );

  // Unsaved edits are saved when leaving the page in the app, and the browser warns before closing the tab.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      if (rev.current !== savedRev.current) void save();
    },
    [save],
  );
  useEffect(() => {
    if (saveState === 'saved') return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [saveState]);

  const liveMap = useMemo(() => new Map<string, SceneAsset>(live.map((a) => [a.id, a])), [live]);

  if (missing) {
    return (
      <Empty
        icon={<Film size={28} />}
        title={tr('This video project was not found', 'لم يتم العثور على مشروع الفيديو هذا')}
        text={tr('It may have been deleted.', 'ربما تم حذفه.')}
        action={<Button onClick={onNew} icon={<Plus size={16} />}>{tr('New video', 'فيديو جديد')}</Button>}
      />
    );
  }
  if (!view || !draft) {
    return (
      <div className="studio-grid">
        <aside className="studio-panel"><Skeleton h={32} /><Skeleton h={180} /><Skeleton h={120} /></aside>
        <section className="studio-results"><Skeleton h={320} r={16} /><Skeleton h={140} r={16} /><Skeleton h={140} r={16} /></section>
      </div>
    );
  }

  const settings = draft.settings;
  const output = view.project.data.output;
  const work = view.work;
  const usesPictures = (s: VideoScene) => settings.engine === 'motion' || settings.keyframes || s.fallback === 'motion';
  const nImages = new Set([...work.images, ...[...force.images].filter((sid) => draft.scenes.some((s) => s.id === sid && usesPictures(s)))]).size;
  const nVoices = settings.voice.enabled ? new Set([...work.voices, ...force.voices]).size : 0;
  const nClips = settings.engine === 'clips' ? new Set([...work.clips, ...force.clips]).size : 0;
  const aiWork = nImages + nVoices + nClips > 0;
  const length = estimateLength(draft.scenes, settings);
  const stale = Boolean(output) && (saveState !== 'saved' || view.project.updatedAt > (output?.renderedAt ?? 0) + 1500 || force.images.size + force.voices.size + force.clips.size > 0);
  const failed = !running && current && (current.status === 'error') ? current : null;
  const remaining = usage?.remaining ?? null;
  const ffmpegMissing = caps ? !caps.ffmpeg : false;

  const setScene = (sid: string, p: Partial<VideoScene>) => edit((d) => ({ ...d, scenes: d.scenes.map((s) => (s.id === sid ? { ...s, ...p } : s)) }));
  const move = (sid: string, dir: -1 | 1) =>
    edit((d) => {
      const a = [...d.scenes];
      const i = a.findIndex((s) => s.id === sid);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= a.length) return d;
      [a[i], a[j]] = [a[j], a[i]];
      return { ...d, scenes: a };
    });
  const duplicate = (sid: string) =>
    edit((d) => {
      const i = d.scenes.findIndex((s) => s.id === sid);
      if (i < 0) return d;
      const s = d.scenes[i];
      const copy: VideoScene = { ...s, id: newSceneId(), image: s.image?.source === 'upload' ? s.image : null, clip: null, voice: null, fallback: null };
      const a = [...d.scenes];
      a.splice(i + 1, 0, copy);
      return { ...d, scenes: a };
    });
  const remove = async (sid: string, n: number) => {
    const ok = await dialogs.confirm({
      title: tr(`Delete scene ${n}?`, `حذف المشهد ${n}؟`),
      message: tr('Its picture and voice-over are removed too.', 'ستُحذف صورته وتعليقه الصوتي أيضًا.'),
      confirmLabel: tr('Delete', 'حذف'),
      danger: true,
    });
    if (ok) edit((d) => ({ ...d, scenes: d.scenes.filter((s) => s.id !== sid) }));
  };
  const add = () => {
    edit((d) => ({
      ...d,
      scenes: [...d.scenes, { id: newSceneId(), narration: '', visual: '', camera: 'zoom-in', transition: 'fade', caption: '', seconds: 6, image: null, clip: null, voice: null, fallback: null }],
    }));
    requestAnimationFrame(() => boardRef.current?.querySelector('.vg-scene:last-of-type textarea')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };
  const uploadFor = async (sid: string, file: File) => {
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return toast('error', tr('Choose a PNG, JPEG or WebP image.', 'اختر صورة PNG أو JPEG أو WebP.'));
    setUploadingScene(sid);
    try {
      const [f] = await uploadFiles([file]);
      setScene(sid, { image: { fileId: f.id, source: 'upload' } });
    } catch {
      /* explained by the global notice */
    } finally {
      setUploadingScene(null);
    }
  };
  const toggleForce = (kind: keyof Force, sid: string) =>
    setForce((f) => {
      const s = new Set(f[kind]);
      if (s.has(sid)) s.delete(sid);
      else s.add(sid);
      return { ...f, [kind]: s };
    });

  const generate = async () => {
    if (locked) return;
    if (!draft.scenes.length) return toast('error', tr('Add at least one scene first.', 'أضف مشهدًا واحدًا على الأقل أولاً.'));
    // The AI needs something to draw: a voice-over text, a picture description or the user's own image.
    const blank = draft.scenes.findIndex((s) => !s.narration.trim() && !s.visual.trim() && s.image?.source !== 'upload');
    if (blank >= 0) {
      const box = document.querySelector<HTMLTextAreaElement>(`[data-narration="${draft.scenes[blank].id}"]`);
      box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      box?.focus({ preventScroll: true });
      return toast('error', tr(`Scene ${blank + 1} is empty: write its voice-over or describe its picture, or use your own image.`, `المشهد ${blank + 1} فارغ: اكتب تعليقه الصوتي أو صف صورته، أو استخدم صورتك.`));
    }
    if (!(await save())) return toast('error', tr('Your changes could not be saved, so the video was not started.', 'تعذر حفظ التعديلات، لذلك لم يبدأ إنشاء الفيديو.'));
    const f = {
      ...(force.images.size ? { images: [...force.images] } : {}),
      ...(force.voices.size ? { voices: [...force.voices] } : {}),
      ...(force.clips.size ? { clips: [...force.clips] } : {}),
    };
    setStarting(true);
    try {
      const r = await videoApi.render(id, Object.keys(f).length ? f : undefined);
      setForce(noForce());
      setJob(r.job);
      setJobId(r.job.id);
      emitUsageChanged();
    } catch {
      /* explained by the global notice */
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    if (!current) return;
    const ok = await dialogs.confirm({
      title: tr('Stop this video?', 'إيقاف هذا الفيديو؟'),
      message: tr('Scenes that are already finished stay saved, and no operation is counted.', 'المشاهد المنتهية تبقى محفوظة، ولن تُحتسب أي عملية.'),
      confirmLabel: tr('Stop', 'إيقاف'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await videoApi.cancel(current.id);
      setJob(r.job);
    } catch {
      /* explained by the global notice */
    }
  };

  const costParts = [
    nImages ? countText(nImages, 'picture', lang) : '',
    nVoices ? countText(nVoices, 'voice', lang) : '',
    nClips ? countText(nClips, 'clip', lang) : '',
  ].filter(Boolean);

  return (
    <div className="studio-grid">
      <aside className="studio-panel">
        <div className="vg-project-head">
          <Button variant="ghost" size="sm" onClick={onNew} icon={<Plus size={15} />}>{tr('New video', 'فيديو جديد')}</Button>
          <SaveIndicator state={saveState} tr={tr} onRetry={() => void save()} />
        </div>
        <div className="studio-section">
          <label className="field-label" htmlFor="vg-title">{tr('Title', 'العنوان')}</label>
          <input id="vg-title" dir="auto" maxLength={120} value={draft.title} disabled={locked} onChange={(e) => edit((d) => ({ ...d, title: e.target.value }))} />
          {view.project.data.prompt && (
            <details className="vg-brief">
              <summary>{tr('Original idea', 'الفكرة الأصلية')}</summary>
              <p dir="auto" className="small">{view.project.data.prompt}</p>
            </details>
          )}
        </div>
        <div className="vg-stats">
          <div><strong className="ltr-num">{draft.scenes.length}</strong><span>{tr('scenes', 'مشاهد')}</span></div>
          <div><strong className="ltr-num">{formatDuration(length)}</strong><span>{tr('planned length', 'المدة المخططة')}</span></div>
          <div><strong className="ltr-num">{output ? formatDuration(output.seconds) : '—'}</strong><span>{tr('last video', 'آخر فيديو')}</span></div>
        </div>

        <SettingsForm value={settings} onChange={(p) => edit((d) => ({ ...d, settings: { ...d.settings, ...p } }))} caps={caps} locked={locked} />

        <div className="studio-cta">
          {running ? (
            <Button variant="secondary" size="lg" className="full" onClick={() => void cancel()} icon={<CircleStop size={18} />}>{tr('Stop', 'إيقاف')}</Button>
          ) : (
            <Button size="lg" className="full glow-btn" loading={starting} disabled={ffmpegMissing || !draft.scenes.length} onClick={() => void generate()} icon={output ? <RefreshCw size={18} /> : <Sparkles size={18} />}>
              {output ? tr('Re-create the video', 'أعد إنشاء الفيديو') : tr('Create the video', 'أنشئ الفيديو')}
            </Button>
          )}
          <p className="muted xsmall center">
            {running
              ? tr('Stopping keeps the finished scenes and counts no operation.', 'الإيقاف يحتفظ بالمشاهد المنتهية ولا يحتسب أي عملية.')
              : saveState === 'dirty' || saveState === 'saving'
              ? tr('Saving your changes…', 'جارٍ حفظ التعديلات…')
              : aiWork
                ? <><Zap size={12} /> {tr(`1 AI operation, counted when the video is finished — creates ${costParts.join(', ')}`, `عملية واحدة تُحتسب عند اكتمال الفيديو — تُنشئ ${costParts.join('، ')}`)}{remaining !== null && ` · ${tr(`${remaining} left`, `متبقٍ ${remaining}`)}`}</>
                : <><Check size={12} /> {tr('Free: every picture and voice-over is ready, nothing new to generate.', 'مجاني: كل الصور والتعليقات جاهزة ولا يوجد شيء جديد لتوليده.')}</>}
          </p>
          <Button variant="ghost" size="sm" className="full" disabled={saveState === 'saved' || saveState === 'saving'} onClick={() => void save()} icon={<Save size={15} />}>
            {saveState === 'saved' ? tr('All changes saved', 'كل التعديلات محفوظة') : tr('Save now', 'احفظ الآن')}
          </Button>
        </div>
      </aside>

      <section className="studio-results" aria-live="polite">
        {running && current && <JobProgress job={current} onCancel={() => void cancel()} />}
        {failed && (
          <div className="notice notice-error vg-failed" role="alert">
            <AlertTriangle size={18} />
            <div>
              <strong>{tr('The video could not be finished', 'تعذر إكمال الفيديو')}</strong>
              <p className="small">{jobErrorText(failed, tr)}</p>
              <p className="xsmall muted">{tr('Finished scenes were kept and no operation was counted. Fix the problem and press "Create the video" to continue.', 'تم الاحتفاظ بالمشاهد المنتهية ولم تُحتسب أي عملية. أصلح المشكلة ثم اضغط «أنشئ الفيديو» للمتابعة.')}</p>
            </div>
          </div>
        )}
        {output && !running && <VideoResult view={view} settings={settings} stale={stale} />}
        {!output && !running && !failed && (
          <div className="notice notice-info small">
            <Clapperboard size={16} /> {tr('Review and edit the scenes below, then press "Create the video". Changes are saved automatically.', 'راجع المشاهد بالأسفل وعدّلها، ثم اضغط «أنشئ الفيديو». تُحفظ التعديلات تلقائيًا.')}
          </div>
        )}

        <div className="vg-board" ref={boardRef}>
          <div className="vg-board-head">
            <h3>{tr('Scenes', 'المشاهد')}</h3>
            <span className="muted small ltr-num">{draft.scenes.length} · ≈ {formatDuration(length)}</span>
            {locked && <Badge tone="warn"><Lock size={12} /> {tr('Locked while the video is being made', 'مقفل أثناء إنشاء الفيديو')}</Badge>}
          </div>
          {draft.scenes.length === 0 && (
            <Empty icon={<Clapperboard size={26} />} title={tr('No scenes yet', 'لا توجد مشاهد بعد')} text={tr('Add a scene and write what it shows and says.', 'أضف مشهدًا واكتب ما يعرضه وما يقوله.')} />
          )}
          {draft.scenes.map((s, i) => (
            <SceneCard
              key={s.id}
              scene={s}
              index={i}
              total={draft.scenes.length}
              settings={settings}
              asset={liveMap.get(s.id)}
              pending={{
                image: usesPictures(s) && (work.images.includes(s.id) || force.images.has(s.id) || !s.image),
                voice: settings.voice.enabled && Boolean(s.narration.trim()) && (work.voices.includes(s.id) || force.voices.has(s.id) || !s.voice),
                clip: settings.engine === 'clips' && (work.clips.includes(s.id) || force.clips.has(s.id) || !s.clip),
              }}
              forced={{ image: force.images.has(s.id), voice: force.voices.has(s.id), clip: force.clips.has(s.id) }}
              locked={locked}
              uploading={uploadingScene === s.id}
              tr={tr}
              lang={lang}
              onChange={(p) => setScene(s.id, p)}
              onMove={(dir) => move(s.id, dir)}
              onDuplicate={() => duplicate(s.id)}
              onDelete={() => void remove(s.id, i + 1)}
              onUpload={(f) => void uploadFor(s.id, f)}
              onToggle={(k) => toggleForce(k, s.id)}
            />
          ))}
          <button type="button" className="vg-add" onClick={add} disabled={locked || draft.scenes.length >= (caps?.maxScenes ?? 120)}>
            <Plus size={18} /> {tr('Add a scene', 'إضافة مشهد')}
          </button>
        </div>
      </section>
    </div>
  );
}

function SaveIndicator({ state, tr, onRetry }: { state: SaveState; tr: Tr; onRetry: () => void }) {
  if (state === 'error') {
    return (
      <button type="button" className="vg-save error" onClick={onRetry}>
        <AlertTriangle size={13} /> {tr('Not saved — retry', 'لم يُحفظ — أعد المحاولة')}
      </button>
    );
  }
  return (
    <span className={`vg-save ${state}`} role="status">
      {state === 'saving' ? <Loader2 className="spin" size={13} /> : state === 'saved' ? <Check size={13} /> : <Circle size={9} />}
      {state === 'saving' ? tr('Saving…', 'جارٍ الحفظ…') : state === 'saved' ? tr('Saved', 'محفوظ') : tr('Unsaved changes', 'تعديلات غير محفوظة')}
    </span>
  );
}

const STEPS: { id: string; label: [string, string] }[] = [
  { id: 'planning', label: ['Script', 'السيناريو'] },
  { id: 'assets', label: ['Scenes', 'المشاهد'] },
  { id: 'render', label: ['Animation', 'التحريك'] },
  { id: 'final', label: ['Sound & subtitles', 'الصوت والترجمة'] },
  { id: 'saving', label: ['MP4', 'MP4'] },
];

/** Honest progress: the real stage, real counts and the real elapsed time from the server's job. */
function JobProgress({ job, onCancel }: { job: VideoJob; onCancel: () => void }) {
  const { tr, lang } = useI18n();
  const now = useNow(true);
  const started = job.startedAt ?? job.createdAt;
  const elapsed = Math.max(0, (now - started) / 1000);
  const pct = Math.round(job.progress * 100);
  const idx = job.status === 'queued' ? -1 : Math.max(0, STEPS.findIndex((s) => s.id === job.stage));
  const left = job.startedAt && job.progress >= 0.08 && job.progress < 0.995 ? (elapsed * (1 - job.progress)) / job.progress : null;
  return (
    <div className="vg-progress">
      <div className="vg-progress-head">
        <span className="vg-progress-orb"><Loader2 className="spin" size={18} /></span>
        <div>
          <strong>{stageText(job, tr)}</strong>
          <div className="muted xsmall ltr-num">
            {tr('Elapsed', 'المنقضي')} {formatDuration(elapsed)}
            {left !== null && ` · ${tr('about', 'حوالي')} ${formatDuration(left)} ${tr('left', 'متبقية')}`}
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel} icon={<CircleStop size={15} />}>{tr('Stop', 'إيقاف')}</Button>
      </div>
      <Progress value={pct} />
      <div className="job-steps">
        {STEPS.map((s, i) => (
          <span key={s.id} className={`job-step ${i < idx ? 'done' : i === idx ? 'active' : ''}`}>
            <i />{pick(lang, s.label)}
          </span>
        ))}
      </div>
      <p className="muted xsmall">
        {tr('You can leave this page — the video keeps being made on the server and appears in your projects and gallery when it is ready.', 'يمكنك مغادرة هذه الصفحة — يستمر إنشاء الفيديو على الخادم ويظهر في مشاريعك ومعرضك عند اكتماله.')}
      </p>
    </div>
  );
}

function VideoResult({ view, settings, stale }: { view: VideoView; settings: Settings; stale: boolean }) {
  const { tr, lang } = useI18n();
  const out = view.project.data.output!;
  const src = `/api/files/${out.fileId}`;
  const ratio = out.width / out.height;
  return (
    <div className="vg-result">
      <div className="vg-player" style={{ aspectRatio: `${out.width} / ${out.height}`, maxWidth: ratio < 1 ? 420 : ratio === 1 ? 560 : undefined }}>
        <video key={out.fileId} controls playsInline preload="metadata" poster={view.project.thumbnail ?? undefined} src={src}>
          {settings.subtitles.enabled && !settings.subtitles.burn && out.vttFileId && (
            <track kind="subtitles" src={`/api/files/${out.vttFileId}`} srcLang={settings.lang} label={settings.lang === 'ar' ? 'العربية' : 'English'} default />
          )}
        </video>
      </div>
      <div className="vg-result-meta">
        <div>
          <h3 dir="auto">{view.project.title}</h3>
          <p className="muted small ltr-num">
            {formatDuration(out.seconds)} · {out.width}×{out.height} · {countText(out.scenes, 'scene', lang)} · MP4 · {pick(lang, ENGINE_LABELS[out.engine])}
          </p>
        </div>
        <div className="row gap-s wrap">
          <a className="btn btn-primary" href={`${src}?download=1`} download><Download size={16} /> {tr('Download MP4', 'تنزيل MP4')}</a>
          {out.srtFileId && (
            <a className="btn btn-secondary" href={`/api/files/${out.srtFileId}?download=1`} download><Captions size={16} /> {tr('Subtitles (SRT)', 'الترجمة (SRT)')}</a>
          )}
          <Link className="btn btn-ghost" to="/gallery"><Images size={16} /> {tr('Gallery', 'المعرض')}</Link>
        </div>
      </div>
      {out.fallbacks > 0 && (
        <p className="notice notice-warn small">
          {tr(
            `${out.fallbacks} scene(s) used an animated AI picture because the clip generator failed for them.`,
            `استخدم ${out.fallbacks} مشهد صورة متحركة بالذكاء الاصطناعي لأن مولّد المقاطع فشل في إنشائها.`,
          )}
        </p>
      )}
      {stale && (
        <p className="notice notice-info small">
          <RefreshCw size={14} /> {tr('You changed the video since this version was made — press "Re-create the video" to update it.', 'عدّلت الفيديو بعد إنشاء هذه النسخة — اضغط «أعد إنشاء الفيديو» لتحديثها.')}
        </p>
      )}
    </div>
  );
}

interface SceneCardProps {
  scene: VideoScene;
  index: number;
  total: number;
  settings: Settings;
  asset?: SceneAsset;
  pending: { image: boolean; voice: boolean; clip: boolean };
  forced: { image: boolean; voice: boolean; clip: boolean };
  locked: boolean;
  uploading: boolean;
  tr: Tr;
  lang: string;
  onChange: (p: Partial<VideoScene>) => void;
  onMove: (dir: -1 | 1) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onUpload: (f: File) => void;
  onToggle: (k: keyof Force) => void;
}

function SceneCard({ scene, index, total, settings, asset, pending, forced, locked, uploading, tr, lang, onChange, onMove, onDuplicate, onDelete, onUpload, onToggle }: SceneCardProps) {
  const img = asset?.image ?? (scene.image ? `/api/files/${scene.image.fileId}` : null);
  const clip = asset?.clip ?? (scene.clip ? `/api/files/${scene.clip.fileId}` : null);
  const speech = settings.voice.enabled ? speechSeconds(scene.narration, settings.lang) : 0;
  const longer = speech > scene.seconds + 0.3;
  const usesPictures = settings.engine === 'motion' || settings.keyframes || scene.fallback === 'motion';
  const canRegenImage = usesPictures && scene.image?.source === 'ai' && !(pending.image && !forced.image);
  const canRegenVoice = settings.voice.enabled && Boolean(scene.voice) && Boolean(scene.narration.trim()) && !(pending.voice && !forced.voice);
  const canRegenClip = settings.engine === 'clips' && Boolean(scene.clip) && !(pending.clip && !forced.clip);
  const ready = !pending.image && !pending.voice && !pending.clip;
  const n = index + 1;

  return (
    <article className={`vg-scene ${locked ? 'locked' : ''}`} aria-label={tr(`Scene ${n}`, `المشهد ${n}`)}>
      <div className={`vg-scene-media ar-${settings.aspect.replace(':', 'x')}`}>
        {settings.engine === 'clips' && clip ? (
          <video src={clip} muted loop playsInline preload="metadata" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />
        ) : img ? (
          <img src={img} alt="" loading="lazy" />
        ) : (
          <div className="vg-scene-ph">
            <Sparkles size={20} />
            <span className="xsmall">{usesPictures ? tr('The AI creates this picture', 'سينشئ الذكاء الاصطناعي هذه الصورة') : tr('The AI creates this clip', 'سينشئ الذكاء الاصطناعي هذا المقطع')}</span>
          </div>
        )}
        <span className="vg-scene-num ltr-num">{n}</span>
        {(uploading || (locked && pending.image && !img)) && <span className="vg-scene-busy"><Loader2 className="spin" size={18} /></span>}
        {!locked && (
          <div className="vg-scene-media-actions">
            <label className="vg-media-btn" title={tr('Use my own image for this scene', 'استخدم صورتي لهذا المشهد')}>
              <ImagePlus size={13} /> {scene.image?.source === 'upload' ? tr('Replace', 'استبدال') : tr('My image', 'صورتي')}
              <input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) onUpload(f);
              }} />
            </label>
            {scene.image?.source === 'upload' && (
              <button type="button" className="vg-media-btn" onClick={() => onChange({ image: null })} title={tr('Let the AI create the picture instead', 'دع الذكاء الاصطناعي ينشئ الصورة بدلاً منها')}>
                <Wand2 size={13} /> {tr('Use AI', 'بالذكاء الاصطناعي')}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="vg-scene-body">
        <div className="vg-scene-head">
          <strong>{tr(`Scene ${n}`, `المشهد ${n}`)}</strong>
          <div className="vg-scene-badges">
            {ready && <Badge tone="success"><Check size={11} /> {tr('Ready', 'جاهز')}</Badge>}
            {pending.image && <Badge tone="brand">{tr('New picture', 'صورة جديدة')}</Badge>}
            {pending.voice && <Badge tone="brand">{tr('New voice-over', 'تعليق جديد')}</Badge>}
            {pending.clip && <Badge tone="brand">{tr('New clip', 'مقطع جديد')}</Badge>}
            {scene.fallback === 'motion' && <Badge tone="warn">{tr('Animated picture (clip failed)', 'صورة متحركة (فشل المقطع)')}</Badge>}
          </div>
          <div className="vg-scene-tools">
            <button type="button" className="icon-btn" aria-label={tr('Move up', 'تحريك لأعلى')} title={tr('Move up', 'تحريك لأعلى')} disabled={locked || index === 0} onClick={() => onMove(-1)}><ArrowUp size={15} /></button>
            <button type="button" className="icon-btn" aria-label={tr('Move down', 'تحريك لأسفل')} title={tr('Move down', 'تحريك لأسفل')} disabled={locked || index === total - 1} onClick={() => onMove(1)}><ArrowDown size={15} /></button>
            <button type="button" className="icon-btn" aria-label={tr('Duplicate', 'تكرار')} title={tr('Duplicate', 'تكرار')} disabled={locked} onClick={onDuplicate}><Copy size={15} /></button>
            <button type="button" className="icon-btn" aria-label={tr('Delete scene', 'حذف المشهد')} title={tr('Delete scene', 'حذف المشهد')} disabled={locked || total <= 1} onClick={onDelete}><Trash2 size={15} /></button>
          </div>
        </div>

        <label className="vg-field">
          <span>{settings.voice.enabled ? tr('Voice-over (spoken, and shown as subtitles)', 'التعليق الصوتي (يُقرأ ويظهر كترجمة)') : tr('Subtitle text', 'نص الترجمة')}</span>
          <textarea
            dir="auto"
            rows={2}
            maxLength={1200}
            data-narration={scene.id}
            value={scene.narration}
            disabled={locked}
            onChange={(e) => onChange({ narration: e.target.value })}
            placeholder={tr('What is said in this scene…', 'ما يُقال في هذا المشهد…')}
          />
        </label>

        <div className="vg-scene-row">
          <label className="vg-mini" title={tr('Scene length in seconds', 'مدة المشهد بالثواني')}>
            <Clock size={13} />
            <input
              type="number"
              min={2}
              max={30}
              step={0.5}
              value={Number.isFinite(scene.seconds) ? scene.seconds : ''}
              disabled={locked}
              onChange={(e) => onChange({ seconds: e.target.value === '' ? Number.NaN : Math.min(30, Math.max(0, e.target.valueAsNumber)) })}
              onBlur={() => onChange({ seconds: clamp(Number.isFinite(scene.seconds) ? scene.seconds : 6, 2, 30) })}
              aria-label={tr('Seconds', 'ثوانٍ')}
            />
            <span className="xsmall muted">{tr('s', 'ث')}</span>
          </label>
          <label className="vg-mini" title={tr('Camera motion', 'حركة الكاميرا')}>
            <Camera size={13} />
            <select value={scene.camera} disabled={locked} onChange={(e) => onChange({ camera: e.target.value })} aria-label={tr('Camera motion', 'حركة الكاميرا')}>
              {CAMERAS.map((c) => <option key={c} value={c}>{pick(lang, CAMERA_LABELS[c])}</option>)}
            </select>
          </label>
          {index < total - 1 && (
            <label className="vg-mini" title={tr('Transition to the next scene', 'الانتقال إلى المشهد التالي')}>
              <Film size={13} />
              <select value={TRANSITIONS.includes(scene.transition) ? scene.transition : 'fade'} disabled={locked} onChange={(e) => onChange({ transition: e.target.value })} aria-label={tr('Transition to the next scene', 'الانتقال إلى المشهد التالي')}>
                {TRANSITIONS.map((t) => <option key={t} value={t}>{pick(lang, TRANSITION_LABELS[t])}</option>)}
              </select>
            </label>
          )}
        </div>
        {longer && (
          <p className="xsmall vg-hint"><Mic size={12} /> {tr(`The voice-over needs about ${speech.toFixed(1)} s, so this scene will last that long.`, `يحتاج التعليق الصوتي إلى حوالي ${speech.toFixed(1)} ث، لذلك سيستمر المشهد هذه المدة.`)}</p>
        )}

        <details className="vg-more">
          <summary>{tr('Picture description & on-screen title', 'وصف الصورة والعنوان على الشاشة')}</summary>
          <label className="vg-field">
            <span>{tr('What the AI shows (English works best)', 'ما يعرضه الذكاء الاصطناعي (الإنجليزية أفضل)')}</span>
            <textarea dir="auto" rows={3} maxLength={2000} value={scene.visual} disabled={locked} onChange={(e) => onChange({ visual: e.target.value })} placeholder={tr('e.g. Wide shot of a lion on a rock at sunset, golden light', 'مثال: لقطة واسعة لأسد على صخرة وقت الغروب بإضاءة ذهبية')} />
            {!scene.visual.trim() && scene.narration.trim() && scene.image?.source !== 'upload' && (
              <small className="muted xsmall">{tr('Empty: the AI draws what the voice-over says.', 'فارغ: سيرسم الذكاء الاصطناعي ما يقوله التعليق الصوتي.')}</small>
            )}
          </label>
          <label className="vg-field">
            <span>{tr('On-screen title (optional)', 'عنوان على الشاشة (اختياري)')}</span>
            <input dir="auto" maxLength={120} value={scene.caption} disabled={locked} onChange={(e) => onChange({ caption: e.target.value })} />
          </label>
        </details>

        {(canRegenImage || canRegenVoice || canRegenClip) && !locked && (
          <div className="vg-regen">
            <span className="xsmall muted"><RefreshCw size={12} /> {tr('Make again next time:', 'أعد إنشاءها في المرة القادمة:')}</span>
            {canRegenImage && <button type="button" className={`chip ${forced.image ? 'active' : ''}`} aria-pressed={forced.image} onClick={() => onToggle('images')}>{tr('picture', 'الصورة')}</button>}
            {canRegenVoice && <button type="button" className={`chip ${forced.voice ? 'active' : ''}`} aria-pressed={forced.voice} onClick={() => onToggle('voices')}>{tr('voice-over', 'التعليق')}</button>}
            {canRegenClip && <button type="button" className={`chip ${forced.clip ? 'active' : ''}`} aria-pressed={forced.clip} onClick={() => onToggle('clips')}>{tr('clip', 'المقطع')}</button>}
          </div>
        )}
      </div>
    </article>
  );
}
