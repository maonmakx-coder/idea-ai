import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../validate.js';
import { badRequest, HttpError, NotConfiguredError } from '../errors.js';
import { config } from '../config.js';
import { runAiOperation } from '../services/quota.js';
import { getUserFile } from '../services/files.js';
import { saveProject, toProject } from './projects.js';
import { db } from '../db.js';
import {
  activeJobFor, CAMERAS, cancelVideoJob, capabilities, createVideoProject, defaultSettings, deleteFiles, estimateSeconds, getJob,
  latestJobForProject, loadVideoProject, newSceneId, orphanedAssets, pendingWork, planVideo, projectHasActiveJob, recoverInterruptedJobs,
  sceneAssets, scenesFromPlan, startVideoJob, TRANSITIONS, VIDEO_ASPECTS, VIDEO_STYLES, VOICES,
  type Engine, type VideoProjectData, type VideoSettings, type VScene,
} from '../services/videogen.js';
import { videoModelInfo } from '../ai/replicate.js';

export const videogenRouter = Router();

// Jobs cannot survive a restart mid-way: mark them failed (finished scenes stay saved) and free their reservations.
recoverInterruptedJobs();

const settingsFields = {
  aspect: z.enum(VIDEO_ASPECTS),
  resolution: z.union([z.literal(720), z.literal(1080)]),
  engine: z.enum(['motion', 'clips']),
  style: z.enum(VIDEO_STYLES),
  lang: z.enum(['ar', 'en']),
  voice: z.object({ enabled: z.boolean(), voice: z.enum(VOICES).optional() }),
  subtitles: z.object({ enabled: z.boolean(), burn: z.boolean().default(true) }),
  music: z.object({ fileId: z.string().uuid(), volume: z.number().min(0).max(1).default(0.25) }).nullable(),
  keyframes: z.boolean(),
};
/** A new video's settings: anything left out gets its default. */
const settingsSchema = z
  .object({
    ...settingsFields,
    aspect: settingsFields.aspect.default('16:9'),
    resolution: settingsFields.resolution.default(720),
    engine: settingsFields.engine.optional(),
    style: settingsFields.style.default('cinematic'),
    lang: settingsFields.lang.default('ar'),
    voice: settingsFields.voice.prefault({ enabled: true }),
    subtitles: settingsFields.subtitles.prefault({ enabled: true }),
    music: settingsFields.music.default(null),
    keyframes: settingsFields.keyframes.default(true),
  })
  .prefault({});
/** An edit: only the fields that are sent change (no defaults, so nothing else is overwritten). */
const settingsPatch = z.object(settingsFields).partial();
type SettingsInput = z.infer<typeof settingsSchema>;

const briefSchema = z.object({
  prompt: z.string().trim().min(3).max(4000),
  seconds: z.number().int().min(5).max(1800).default(30),
  imageFileIds: z.array(z.string().uuid()).max(60).default([]),
  title: z.string().trim().max(120).optional(),
  settings: settingsSchema,
});

const defaultEngine = (): Engine => {
  const clips = Boolean(config.replicate.token && config.replicate.videoModel);
  if (config.video.defaultEngine === 'motion') return 'motion';
  if (config.video.defaultEngine === 'clips' && clips) return 'clips';
  return clips ? 'clips' : 'motion';
};

function toSettings(s: SettingsInput, seconds: number): VideoSettings {
  return defaultSettings({
    aspect: s.aspect,
    resolution: s.resolution,
    engine: s.engine ?? defaultEngine(),
    style: s.style,
    lang: s.lang,
    voice: { enabled: s.voice.enabled, voice: s.voice.voice ?? (s.lang === 'ar' ? 'onyx' : 'marin') },
    subtitles: s.subtitles,
    music: s.music,
    targetSeconds: seconds,
    keyframes: s.keyframes,
  });
}

function checkFiles(userId: string, ids: string[], kind: 'image' | 'audio') {
  for (const id of ids) {
    const f = getUserFile(userId, id);
    if (kind === 'image' && !/^image\/(png|jpe?g|webp)$/.test(f.mime)) throw badRequest(`${f.original_name} is not a PNG, JPEG or WebP image`);
    if (kind === 'audio' && f.kind !== 'audio' && f.kind !== 'video') throw badRequest(`${f.original_name} is not an audio file`);
  }
}

const emptyData = (prompt: string, title: string, settings: VideoSettings): VideoProjectData => ({
  kind: 'ai-video',
  version: 1,
  prompt,
  title,
  logline: '',
  styleNote: '',
  settings,
  scenes: [],
  output: null,
  lastJobId: null,
});

const view = (userId: string, id: string) => {
  const { row, data } = loadVideoProject(userId, id);
  return { project: toProject(row), estimate: estimateSeconds(data), work: pendingWork(userId, data), job: latestJobForProject(userId, id) };
};

videogenRouter.get('/capabilities', async (req, res) => {
  res.json(await capabilities(req.user!.id));
});

/** Storyboard only (one AI operation); the user reviews and edits scenes before rendering. */
videogenRouter.post('/plan', async (req, res) => {
  const b = parse(briefSchema, req.body);
  const uid = req.user!.id;
  checkFiles(uid, b.imageFileIds, 'image');
  if (b.settings.music) checkFiles(uid, [b.settings.music.fileId], 'audio');
  if (b.seconds > config.video.maxSeconds) throw badRequest(`Videos on this server can be up to ${config.video.maxSeconds} seconds long.`);
  const settings = toSettings(b.settings, b.seconds);
  if (!config.anthropic.enabled) {
    throw new NotConfiguredError('AI video planning', 'set ANTHROPIC_API_KEY on the server (the scene planner uses Claude) — or create the scenes yourself');
  }
  // Reads the clip model's limits (and fails clearly when Replicate is not configured) before any quota is used.
  const clipInfo = settings.engine === 'clips' ? await videoModelInfo(config.replicate.videoModel) : null;
  const plan = await runAiOperation(req, res, { tool: 'video-ai', action: 'plan' }, (signal) =>
    planVideo(uid, { prompt: b.prompt, lang: settings.lang, seconds: b.seconds, aspect: settings.aspect, style: settings.style, engine: settings.engine, imageFileIds: b.imageFileIds }, { voice: settings.voice.enabled, clipInfo, signal }),
  );
  const data: VideoProjectData = {
    ...emptyData(b.prompt, b.title || plan.title, settings),
    logline: plan.logline,
    styleNote: plan.styleNote,
    scenes: scenesFromPlan(plan.scenes, b.imageFileIds),
  };
  const project = createVideoProject(uid, data);
  res.json(view(uid, project.id));
});

/** Plan and render in one go (one AI operation, charged only when the video is finished). */
videogenRouter.post('/create', async (req, res) => {
  const b = parse(briefSchema, req.body);
  const uid = req.user!.id;
  checkFiles(uid, b.imageFileIds, 'image');
  if (b.settings.music) checkFiles(uid, [b.settings.music.fileId], 'audio');
  const settings = toSettings(b.settings, b.seconds);
  const busy = activeJobFor(uid);
  if (busy) throw new HttpError(409, 'VIDEO_BUSY', 'You already have a video being generated. Wait for it to finish or cancel it first.', { jobId: busy.id, projectId: busy.projectId });
  const project = createVideoProject(uid, emptyData(b.prompt, b.title || b.prompt.slice(0, 60), settings));
  try {
    const job = startVideoJob(uid, project.id, {
      plan: { prompt: b.prompt, lang: settings.lang, seconds: b.seconds, aspect: settings.aspect, style: settings.style, engine: settings.engine, imageFileIds: b.imageFileIds },
    });
    res.status(202).json({ ...view(uid, project.id), job });
  } catch (e) {
    // Nothing was generated: do not leave an empty project behind.
    deleteProjectRow(uid, project.id);
    throw e;
  }
});

function deleteProjectRow(userId: string, id: string) {
  db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(id, userId);
}

/** A storyboard without AI: the user's images become scenes (or one empty scene to fill in). */
videogenRouter.post('/manual', async (req, res) => {
  const b = parse(
    z.object({ title: z.string().trim().max(120).default(''), seconds: z.number().int().min(5).max(1800).default(30), imageFileIds: z.array(z.string().uuid()).max(120).default([]), settings: settingsSchema }),
    req.body,
  );
  const uid = req.user!.id;
  checkFiles(uid, b.imageFileIds, 'image');
  const settings = toSettings(b.settings, b.seconds);
  const per = b.imageFileIds.length ? Math.max(3, Math.min(12, Math.round(b.seconds / b.imageFileIds.length))) : 6;
  const cams = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'] as const;
  const scenes: VScene[] = (b.imageFileIds.length ? b.imageFileIds : [null]).map((fid, i) => ({
    id: newSceneId(),
    narration: '',
    visual: '',
    camera: cams[i % cams.length],
    transition: 'fade',
    caption: '',
    seconds: per,
    image: fid ? { fileId: fid, source: 'upload' } : null,
    clip: null,
    voice: null,
    fallback: null,
  }));
  const project = createVideoProject(uid, { ...emptyData('', b.title || (settings.lang === 'ar' ? 'فيديو جديد' : 'New video'), settings), scenes });
  res.json(view(uid, project.id));
});

videogenRouter.get('/projects/:id', (req, res) => {
  const uid = req.user!.id;
  res.json({ ...view(uid, req.params.id), scenes: sceneAssets(uid, req.params.id) });
});

const sceneInput = z.object({
  /** An existing scene's id keeps its pictures and voice; a new scene may bring its own id (letters, digits, - and _). */
  id: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/).optional(),
  narration: z.string().max(1200).default(''),
  visual: z.string().max(2000).default(''),
  camera: z.enum(CAMERAS).default('zoom-in'),
  transition: z.enum(TRANSITIONS).default('fade'),
  caption: z.string().max(120).default(''),
  seconds: z.number().min(2).max(30).default(6),
  /** The user's own image for this scene (upload); null removes it so the AI makes one. */
  imageFileId: z.string().uuid().nullable().optional(),
});

/** Saves the storyboard and settings (blocked while that project is rendering). */
videogenRouter.put('/projects/:id', (req, res) => {
  const uid = req.user!.id;
  const b = parse(
    z.object({
      title: z.string().trim().min(1).max(120).optional(),
      prompt: z.string().max(4000).optional(),
      settings: settingsPatch.optional(),
      scenes: z.array(sceneInput).max(config.video.maxScenes).optional(),
    }),
    req.body,
  );
  const { row, data } = loadVideoProject(uid, req.params.id);
  if (projectHasActiveJob(row.id)) throw new HttpError(409, 'VIDEO_BUSY', 'This video is being generated. Wait for it to finish or cancel it before editing.');
  const next: VideoProjectData = { ...data };
  if (b.title) next.title = b.title;
  if (b.prompt !== undefined) next.prompt = b.prompt;
  if (b.settings) {
    const s = b.settings;
    if (s.music) checkFiles(uid, [s.music.fileId], 'audio');
    next.settings = {
      ...data.settings,
      ...(s.aspect ? { aspect: s.aspect } : {}),
      ...(s.resolution ? { resolution: s.resolution } : {}),
      ...(s.engine ? { engine: s.engine } : {}),
      ...(s.style ? { style: s.style } : {}),
      ...(s.lang ? { lang: s.lang } : {}),
      ...(s.voice ? { voice: { enabled: s.voice.enabled, voice: s.voice.voice ?? data.settings.voice.voice } } : {}),
      ...(s.subtitles ? { subtitles: s.subtitles } : {}),
      ...(s.music !== undefined ? { music: s.music } : {}),
      ...(s.keyframes !== undefined ? { keyframes: s.keyframes } : {}),
    };
  }
  if (b.scenes) {
    const byId = new Map(data.scenes.map((s) => [s.id, s]));
    const own = b.scenes.map((s) => s.imageFileId).filter((x): x is string => Boolean(x));
    checkFiles(uid, own, 'image');
    const seen = new Set<string>();
    next.scenes = b.scenes.map((s) => {
      // A repeated id is a new scene: two scenes never share one picture or voice file.
      const fresh = !s.id || seen.has(s.id);
      const prev = fresh ? undefined : byId.get(s.id!);
      const id = prev?.id ?? (fresh ? newSceneId() : s.id!);
      seen.add(id);
      let image = prev?.image ?? null;
      if (s.imageFileId === null && image?.source === 'upload') image = null;
      if (s.imageFileId && s.imageFileId !== image?.fileId) image = { fileId: s.imageFileId, source: 'upload' };
      return {
        id,
        narration: s.narration,
        visual: s.visual,
        camera: s.camera,
        transition: s.transition,
        caption: s.caption,
        seconds: s.seconds,
        image,
        clip: prev?.clip ?? null,
        voice: prev?.voice ?? null,
        fallback: prev?.fallback ?? null,
      };
    });
  }
  saveProject(uid, 'video', next.title || 'AI video', next, row.id);
  if (b.scenes) deleteFiles(uid, orphanedAssets(data.scenes, next.scenes));
  res.json(view(uid, row.id));
});

videogenRouter.post('/projects/:id/render', (req, res) => {
  const uid = req.user!.id;
  const b = parse(
    z.object({
      force: z
        .object({ images: z.array(z.string().max(40)).max(200).optional(), voices: z.array(z.string().max(40)).max(200).optional(), clips: z.array(z.string().max(40)).max(200).optional() })
        .optional(),
    }),
    req.body ?? {},
  );
  const job = startVideoJob(uid, req.params.id, { force: b.force });
  res.status(202).json({ job });
});

videogenRouter.get('/jobs/active', (req, res) => {
  res.json({ job: activeJobFor(req.user!.id) });
});

videogenRouter.get('/jobs/:id', (req, res) => {
  const uid = req.user!.id;
  const job = getJob(uid, req.params.id);
  let scenes: ReturnType<typeof sceneAssets> = [];
  try {
    scenes = sceneAssets(uid, job.projectId);
  } catch {
    /* project deleted */
  }
  res.json({ job, scenes });
});

videogenRouter.post('/jobs/:id/cancel', (req, res) => {
  res.json({ job: cancelVideoJob(req.user!.id, req.params.id) });
});
