import { useEffect, useRef, useState } from 'react';
import { api, emitUsageChanged, type Project } from './api';

/** AI Video Generator types — mirror server/src/services/videogen.ts. */

export type VideoEngine = 'motion' | 'clips';
export type VideoAspect = '16:9' | '9:16' | '1:1';
export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface VideoScene {
  id: string;
  narration: string;
  visual: string;
  camera: string;
  transition: string;
  caption: string;
  seconds: number;
  image?: { fileId: string; source: 'ai' | 'upload'; key?: string } | null;
  clip?: { fileId: string; key: string; seconds: number; requested: number } | null;
  voice?: { fileId: string; key: string; seconds: number } | null;
  fallback?: string | null;
}

export interface VideoSettings {
  aspect: VideoAspect;
  resolution: 720 | 1080;
  engine: VideoEngine;
  style: string;
  lang: 'ar' | 'en';
  voice: { enabled: boolean; voice: string };
  subtitles: { enabled: boolean; burn: boolean };
  music: { fileId: string; volume: number } | null;
  targetSeconds: number;
  keyframes: boolean;
}

export interface VideoOutput {
  fileId: string;
  mediaId?: string;
  seconds: number;
  width: number;
  height: number;
  srtFileId?: string;
  vttFileId?: string;
  engine: VideoEngine;
  scenes: number;
  fallbacks: number;
  renderedAt: number;
}

export interface VideoProjectData {
  kind: 'ai-video';
  version: 1;
  prompt: string;
  title: string;
  logline: string;
  styleNote: string;
  settings: VideoSettings;
  scenes: VideoScene[];
  output: VideoOutput | null;
  lastJobId: string | null;
}

export interface JobDetail {
  images: [number, number];
  voice: [number, number];
  clips: [number, number];
  render: [number, number];
  scenes: number;
  fallbacks: number;
}

export interface VideoJob {
  id: string;
  projectId: string;
  status: JobStatus;
  stage: string | null;
  progress: number;
  detail: JobDetail;
  error: { code: string; message: string } | null;
  result: VideoOutput | null;
  queuePosition: number | null;
  charged: boolean;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  finishedAt: number | null;
}

export interface SceneAsset {
  id: string;
  image: string | null;
  clip: string | null;
  voice: boolean;
  fallback: string | null;
}

export interface VideoCaps {
  ffmpeg: boolean;
  planner: boolean;
  images: boolean;
  voice: boolean;
  engines: {
    motion: { available: boolean; reason?: string };
    clips: { available: boolean; reason?: string; model?: string; clipSeconds?: number[]; clipRange?: [number, number]; imageToVideo?: boolean; aspects?: string[] };
  };
  defaultEngine: VideoEngine;
  maxSeconds: number;
  maxScenes: number;
  voices: string[];
  styles: string[];
  premium: boolean;
}

/** Scenes whose picture / voice-over / clip the next render would create (all empty = free re-render). */
export interface PendingWork {
  images: string[];
  voices: string[];
  clips: string[];
}

export interface VideoView {
  project: Project<VideoProjectData>;
  estimate: number;
  work: PendingWork;
  job: VideoJob | null;
  scenes?: SceneAsset[];
}

export interface SettingsInput {
  aspect?: VideoAspect;
  resolution?: 720 | 1080;
  engine?: VideoEngine;
  style?: string;
  lang?: 'ar' | 'en';
  voice?: { enabled: boolean; voice?: string };
  subtitles?: { enabled: boolean; burn?: boolean };
  music?: { fileId: string; volume: number } | null;
  keyframes?: boolean;
}

export interface BriefInput {
  prompt: string;
  seconds: number;
  imageFileIds?: string[];
  title?: string;
  settings: SettingsInput;
}

export type SceneInput = Pick<VideoScene, 'narration' | 'visual' | 'camera' | 'transition' | 'caption' | 'seconds'> & { id?: string; imageFileId?: string | null };

export const videoApi = {
  caps: () => api<VideoCaps>('/videogen/capabilities', { silent: true }),
  plan: (b: BriefInput) => api<VideoView>('/videogen/plan', { method: 'POST', body: b, ai: true }),
  create: (b: BriefInput) => api<VideoView & { job: VideoJob }>('/videogen/create', { method: 'POST', body: b, ai: true }),
  manual: (b: { title?: string; seconds: number; imageFileIds: string[]; settings: SettingsInput }) => api<VideoView>('/videogen/manual', { method: 'POST', body: b }),
  get: (id: string) => api<VideoView>(`/videogen/projects/${id}`, { silent: true }),
  save: (id: string, b: { title?: string; prompt?: string; settings?: SettingsInput; scenes?: SceneInput[] }) =>
    api<VideoView>(`/videogen/projects/${id}`, { method: 'PUT', body: b }),
  render: (id: string, force?: { images?: string[]; voices?: string[]; clips?: string[] }) =>
    api<{ job: VideoJob }>(`/videogen/projects/${id}/render`, { method: 'POST', body: force ? { force } : {} }),
  job: (id: string) => api<{ job: VideoJob; scenes: SceneAsset[] }>(`/videogen/jobs/${id}`, { silent: true }),
  cancel: (id: string) => api<{ job: VideoJob }>(`/videogen/jobs/${id}/cancel`, { method: 'POST' }),
  active: () => api<{ job: VideoJob | null }>('/videogen/jobs/active', { silent: true }),
};

export const isActive = (j?: VideoJob | null) => Boolean(j && (j.status === 'queued' || j.status === 'running'));

/**
 * Follows a video job until it ends: polls about every 1.2 s (slower in a hidden tab), so a long render can be
 * watched without hitting the API rate limit. Refreshes the usage counter when the job ends.
 */
export function useVideoJob(jobId: string | null | undefined, opts: { onEnd?: (job: VideoJob) => void; initial?: VideoJob | null } = {}) {
  const [job, setJob] = useState<VideoJob | null>(opts.initial && opts.initial.id === jobId ? opts.initial : null);
  const [scenes, setScenes] = useState<SceneAsset[]>([]);
  const [error, setError] = useState<string | null>(null);
  const onEnd = useRef(opts.onEnd);
  onEnd.current = opts.onEnd;

  useEffect(() => {
    if (!jobId) {
      setJob(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let wasActive: boolean | null = null;
    const tick = async () => {
      try {
        const r = await videoApi.job(jobId);
        if (stopped) return;
        failures = 0;
        setError(null);
        setJob(r.job);
        setScenes(r.scenes);
        const active = isActive(r.job);
        if (!active) {
          if (wasActive !== false) {
            emitUsageChanged();
            if (wasActive) onEnd.current?.(r.job);
          }
          return;
        }
        wasActive = true;
      } catch (e) {
        if (stopped) return;
        failures++;
        if ((e as { status?: number }).status === 404) {
          setError('not-found');
          return;
        }
        if (failures > 3) setError((e as Error).message);
      }
      const delay = Math.min(10_000, (document.hidden ? 4000 : 1200) * 2 ** Math.min(failures, 3));
      timer = setTimeout(() => void tick(), delay);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobId]);

  return { job, scenes, error, setJob };
}

/** A scene id made in the browser (the server keeps it), so a new scene is the same scene before and after saving. */
export function newSceneId() {
  const c = globalThis.crypto;
  return c?.randomUUID ? c.randomUUID().slice(0, 12) : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Words per second of speech, as the server plans it (Arabic is spoken a little slower). */
export const SPEECH_WPS = { ar: 2.0, en: 2.4 } as const;

/** Seconds the voice-over of a scene needs (0 without narration). */
export const speechSeconds = (text: string, lang: 'ar' | 'en') => {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words ? words / SPEECH_WPS[lang] + 0.9 : 0;
};

const AR_NOUNS = {
  scene: ['مشهد واحد', 'مشهدان', 'مشاهد', 'مشهدًا', 'مشهد'],
  picture: ['صورة واحدة', 'صورتان', 'صور', 'صورة', 'صورة'],
  voice: ['تعليق صوتي واحد', 'تعليقان صوتيان', 'تعليقات صوتية', 'تعليقًا صوتيًا', 'تعليق صوتي'],
  clip: ['مقطع فيديو واحد', 'مقطعا فيديو', 'مقاطع فيديو', 'مقطع فيديو', 'مقطع فيديو'],
} as const;
const EN_NOUNS = {
  scene: ['scene', 'scenes'],
  picture: ['picture', 'pictures'],
  voice: ['voice clip', 'voice clips'],
  clip: ['video clip', 'video clips'],
} as const;
export type CountNoun = keyof typeof AR_NOUNS;

/** "4 scenes" / «4 مشاهد», with Arabic number agreement (1, 2, 3–10, 11+). */
export function countText(n: number, noun: CountNoun, lang: string) {
  if (lang !== 'ar') return `${n} ${EN_NOUNS[noun][n === 1 ? 0 : 1]}`;
  const f = AR_NOUNS[noun];
  if (n === 1) return f[0];
  if (n === 2) return f[1];
  const k = n % 100;
  if (k >= 3 && k <= 10) return `${n} ${f[2]}`;
  if (k >= 11) return `${n} ${f[3]}`;
  return `${n} ${f[4]}`;
}

/** The server's reason an engine is unavailable, in the user's language when it is a known one. */
export function reasonText(reason: string | undefined, tr: (en: string, ar: string) => string) {
  if (!reason) return '';
  if (/ffmpeg/i.test(reason)) return tr('ffmpeg is not installed on the server.', 'برنامج ffmpeg غير مثبت على الخادم.');
  if (/REPLICATE_API_TOKEN/.test(reason)) return tr('Not connected: the server needs REPLICATE_API_TOKEN and REPLICATE_VIDEO_MODEL.', 'غير متصل: يحتاج الخادم إلى REPLICATE_API_TOKEN و REPLICATE_VIDEO_MODEL.');
  if (/OPENAI_API_KEY/.test(reason)) return tr('Not connected: the server needs OPENAI_API_KEY (AI pictures).', 'غير متصل: يحتاج الخادم إلى OPENAI_API_KEY (صور الذكاء الاصطناعي).');
  return reason;
}

/** "m:ss" (or "h:mm:ss") for a length in seconds. */
export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

export const VIDEO_STYLE_LABELS: Record<string, [string, string]> = {
  cinematic: ['Cinematic', 'سينمائي'],
  realistic: ['Realistic', 'واقعي'],
  '3d': ['3D', 'ثلاثي الأبعاد'],
  anime: ['Anime', 'أنمي'],
  cartoon: ['Cartoon', 'كرتوني'],
  'digital-art': ['Digital art', 'فن رقمي'],
  watercolor: ['Watercolor', 'ألوان مائية'],
  minimal: ['Minimal', 'بسيط'],
};

export const CAMERA_LABELS: Record<string, [string, string]> = {
  'zoom-in': ['Slow zoom in', 'تقريب بطيء'],
  'zoom-out': ['Slow zoom out', 'إبعاد بطيء'],
  'pan-left': ['Pan left', 'تحريك لليسار'],
  'pan-right': ['Pan right', 'تحريك لليمين'],
  'pan-up': ['Tilt up', 'تحريك للأعلى'],
  'pan-down': ['Tilt down', 'تحريك للأسفل'],
  static: ['Still', 'ثابت'],
};

export const TRANSITION_LABELS: Record<string, [string, string]> = {
  fade: ['Fade', 'تلاشي'],
  dissolve: ['Dissolve', 'ذوبان'],
  fadeblack: ['Fade through black', 'تلاشي عبر الأسود'],
  wipeleft: ['Wipe', 'مسح'],
  slideleft: ['Slide', 'انزلاق'],
  circleopen: ['Circle open', 'فتح دائري'],
  none: ['Cut', 'قطع مباشر'],
};

/** OpenAI voices with a short description of each. */
export const VOICE_LABELS: Record<string, [string, string]> = {
  onyx: ['Onyx — deep, documentary', 'أونيكس — عميق، وثائقي'],
  marin: ['Marin — warm, natural', 'مارين — دافئ وطبيعي'],
  cedar: ['Cedar — calm, confident', 'سيدار — هادئ وواثق'],
  coral: ['Coral — bright, friendly', 'كورال — مشرق وودود'],
  alloy: ['Alloy — neutral, clear', 'ألوي — محايد وواضح'],
  ash: ['Ash — energetic', 'آش — حيوي'],
  ballad: ['Ballad — soft, storytelling', 'بالاد — ناعم، قصصي'],
  echo: ['Echo — crisp', 'إيكو — حاد وواضح'],
  fable: ['Fable — expressive', 'فيبل — معبّر'],
  nova: ['Nova — youthful', 'نوفا — شبابي'],
  sage: ['Sage — wise, measured', 'سيج — رصين'],
  shimmer: ['Shimmer — light, upbeat', 'شيمر — خفيف ومبهج'],
  verse: ['Verse — dramatic', 'فيرس — درامي'],
};

export const ENGINE_LABELS: Record<VideoEngine, [string, string]> = {
  motion: ['AI images + camera motion', 'صور ذكاء اصطناعي + حركة كاميرا'],
  clips: ['Generative video clips', 'مقاطع فيديو مولّدة'],
};

/** Human label for a job stage. */
export function stageText(job: Pick<VideoJob, 'status' | 'stage' | 'detail' | 'queuePosition'>, tr: (en: string, ar: string) => string) {
  if (job.status === 'queued') {
    return job.queuePosition && job.queuePosition > 1
      ? tr(`Waiting in line (#${job.queuePosition})…`, `في قائمة الانتظار (#${job.queuePosition})…`)
      : tr('Starting…', 'جارٍ البدء…');
  }
  const d = job.detail;
  switch (job.stage) {
    case 'planning':
      return tr('Writing the storyboard…', 'كتابة السيناريو وتقسيم المشاهد…');
    case 'assets': {
      const parts: string[] = [];
      if (d.images[1]) parts.push(tr(`pictures ${d.images[0]}/${d.images[1]}`, `الصور ${d.images[0]}/${d.images[1]}`));
      if (d.voice[1]) parts.push(tr(`voice-over ${d.voice[0]}/${d.voice[1]}`, `التعليق الصوتي ${d.voice[0]}/${d.voice[1]}`));
      if (d.clips[1]) parts.push(tr(`video clips ${d.clips[0]}/${d.clips[1]}`, `المقاطع ${d.clips[0]}/${d.clips[1]}`));
      return `${tr('Creating the scenes', 'إنشاء المشاهد')}${parts.length ? ` — ${parts.join(' · ')}` : '…'}`;
    }
    case 'render':
      return tr(`Animating and joining the scenes (part ${Math.min(d.render[0] + 1, d.render[1])}/${d.render[1]})…`, `تحريك المشاهد ودمجها (الجزء ${Math.min(d.render[0] + 1, d.render[1])}/${d.render[1]})…`);
    case 'final':
      return tr('Final mix: voice, music and subtitles…', 'المزج النهائي: الصوت والموسيقى والترجمة…');
    case 'saving':
      return tr('Saving the MP4…', 'حفظ ملف MP4…');
    default:
      return tr('Starting…', 'جارٍ البدء…');
  }
}

/** Translates the server's error codes into a short explanation. */
export function jobErrorText(job: VideoJob, tr: (en: string, ar: string) => string) {
  const e = job.error;
  if (!e) return '';
  if (e.code === 'CANCELLED') return tr('The video was cancelled.', 'تم إلغاء الفيديو.');
  if (e.code === 'SERVER_RESTARTED') return tr('The server restarted while this video was being made. Finished scenes are saved — press Generate to continue.', 'أُعيد تشغيل الخادم أثناء إنشاء هذا الفيديو. المشاهد المنتهية محفوظة — اضغط «إنشاء» للمتابعة.');
  return e.message;
}
