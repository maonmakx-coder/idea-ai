import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { HttpError, NotConfiguredError, badRequest, notFound } from '../errors.js';
import { generateJSON, S } from '../ai/claude.js';
import { generateImages, IMAGE_STYLES, type ImageStyle } from '../ai/images.js';
import { synthesizeSpeech, VOICES, type Voice } from '../ai/tts.js';
import { clipInput, clipLengthFor, downloadOutput, maxClipSeconds, runReplicate, videoModelInfo, type VideoModelInfo } from '../ai/replicate.js';
import { completeOperation, releaseOperation, reserveOperation, touchOperation } from './quota.js';
import { getUserFile, storeBuffer, storePath } from './files.js';
import { addMedia } from './gallery.js';
import { probe, requireFfmpeg, runFfmpeg } from './ffmpeg.js';
import { getOwnedProject, saveProject, toProject } from '../routes/projects.js';
import { isPremium } from './subscription.js';
import {
  buildNarration, CAMERAS, finalMix, FPS, outputSize, renderChunk, timeCues, toAss, toSrt, toVtt, transitionFrames, TRANSITIONS, VOICE_LEAD,
  type Camera, type ChunkFile, type Cue, type Segment, type Transition,
} from './videorender.js';

/**
 * AI video generator: a brief (or the user's own images) becomes a storyboard of scenes; each scene
 * gets a real asset (an AI image animated with a camera move, or a clip from a generative video
 * model) plus a voice-over; ffmpeg joins everything with transitions, subtitles and music.
 * Long videos (up to VIDEO_MAX_SECONDS, default 10 minutes) are produced scene by scene and merged.
 */

export const VIDEO_STYLES = ['cinematic', 'realistic', '3d', 'anime', 'cartoon', 'digital-art', 'watercolor', 'minimal'] as const;
export type VideoStyle = (typeof VIDEO_STYLES)[number];
export const VIDEO_ASPECTS = ['16:9', '9:16', '1:1'] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number];
export type Engine = 'motion' | 'clips';
export { CAMERAS, TRANSITIONS, VOICES };

export interface VScene {
  id: string;
  narration: string;
  visual: string;
  camera: Camera;
  transition: Transition;
  caption: string;
  seconds: number;
  image?: { fileId: string; source: 'ai' | 'upload'; key?: string } | null;
  clip?: { fileId: string; key: string; seconds: number; requested: number } | null;
  voice?: { fileId: string; key: string; seconds: number } | null;
  /** Set when a clip could not be generated and the scene used its image with a camera move instead. */
  fallback?: string | null;
}

export interface VideoSettings {
  aspect: VideoAspect;
  resolution: 720 | 1080;
  engine: Engine;
  style: VideoStyle;
  lang: 'ar' | 'en';
  voice: { enabled: boolean; voice: Voice };
  subtitles: { enabled: boolean; burn: boolean };
  music: { fileId: string; volume: number } | null;
  targetSeconds: number;
  /** Clips engine: create an AI keyframe first and animate it (image-to-video), for consistent scenes. */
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
  engine: Engine;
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
  scenes: VScene[];
  output: VideoOutput | null;
  lastJobId: string | null;
}

export const isVideoProject = (data: unknown): data is VideoProjectData => (data as { kind?: string } | null)?.kind === 'ai-video';

const WPS = { ar: 2.0, en: 2.4 } as const;
const hash = (...parts: unknown[]) => crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ---------------- capabilities ----------------

export interface Capabilities {
  ffmpeg: boolean;
  planner: boolean;
  images: boolean;
  voice: boolean;
  engines: {
    motion: { available: boolean; reason?: string };
    clips: { available: boolean; reason?: string; model?: string; clipSeconds?: number[]; clipRange?: [number, number]; imageToVideo?: boolean; aspects?: string[] };
  };
  defaultEngine: Engine;
  maxSeconds: number;
  maxScenes: number;
  voices: readonly string[];
  styles: readonly string[];
  premium: boolean;
}

export async function capabilities(userId: string, signal?: AbortSignal): Promise<Capabilities> {
  const motionReason = !config.tools.ffmpeg ? 'ffmpeg is not installed on the server' : !config.openai.enabled ? 'OPENAI_API_KEY is not set (AI images)' : undefined;
  let clips: Capabilities['engines']['clips'] = { available: false };
  if (!config.tools.ffmpeg) clips.reason = 'ffmpeg is not installed on the server';
  else if (!config.replicate.token || !config.replicate.videoModel) clips.reason = 'REPLICATE_API_TOKEN and REPLICATE_VIDEO_MODEL are not set';
  else {
    try {
      const info = await videoModelInfo(config.replicate.videoModel, signal);
      clips = { available: true, model: info.model, clipSeconds: info.durations, clipRange: info.durationRange, imageToVideo: Boolean(info.imageKey), aspects: info.aspects };
    } catch (e) {
      clips = { available: false, model: config.replicate.videoModel, reason: (e as Error).message };
    }
  }
  const engines = { motion: { available: !motionReason, reason: motionReason }, clips };
  const preferred = config.video.defaultEngine === 'motion' ? 'motion' : config.video.defaultEngine === 'clips' ? 'clips' : clips.available ? 'clips' : 'motion';
  return {
    ffmpeg: config.tools.ffmpeg,
    planner: config.anthropic.enabled,
    images: config.openai.enabled,
    voice: config.openai.enabled,
    engines,
    defaultEngine: engines[preferred].available ? preferred : clips.available ? 'clips' : 'motion',
    maxSeconds: config.video.maxSeconds,
    maxScenes: config.video.maxScenes,
    voices: VOICES,
    styles: VIDEO_STYLES,
    premium: isPremium(userId),
  };
}

// ---------------- planning (Claude) ----------------

const SCENE_SCHEMA = S.obj({
  narration: S.str('Voice-over spoken during this scene, in the video language'),
  visual: S.str('English prompt for the image / video generator'),
  camera: S.enm([...CAMERAS]),
  transition: S.enm([...TRANSITIONS]),
  caption: S.str('Short on-screen title in the video language, or an empty string'),
  seconds: S.num(),
});
const PLAN_SCHEMA = S.obj({
  title: S.str(),
  logline: S.str(),
  styleNote: S.str('One English paragraph that fixes the look of every scene and the appearance of recurring characters'),
  scenes: S.arr(SCENE_SCHEMA),
});
const OUTLINE_SCHEMA = S.obj({
  title: S.str(),
  logline: S.str(),
  styleNote: S.str('One English paragraph that fixes the look of every scene and the appearance of recurring characters'),
  acts: S.arr(S.obj({ title: S.str(), summary: S.str(), scenes: S.num() })),
});
const ACT_SCHEMA = S.obj({ scenes: S.arr(SCENE_SCHEMA) });

interface PlannedScene {
  narration: string;
  visual: string;
  camera: Camera;
  transition: Transition;
  caption: string;
  seconds: number;
}

export interface PlanInput {
  prompt: string;
  lang: 'ar' | 'en';
  seconds: number;
  aspect: VideoAspect;
  style: VideoStyle;
  engine: Engine;
  /** The user's own images, one scene each, in order. */
  imageFileIds?: string[];
}

const languageName = (lang: string) => (lang === 'ar' ? 'Modern Standard Arabic' : 'English');

function sceneRules(p: { lang: string; sceneSeconds: number; minS: number; maxS: number; style: VideoStyle; aspect: string; engine: Engine; voice: boolean }) {
  // Room for the voice-over: the scene minus the lead-in/out pauses and the overlap with the next scene.
  const words = Math.max(4, Math.floor((p.sceneSeconds - 1.5) * WPS[p.lang as 'ar' | 'en']));
  return [
    `- seconds: about ${p.sceneSeconds} (between ${p.minS} and ${p.maxS}).`,
    `- narration: ${languageName(p.lang)}, natural and engaging, at most ${words} words so it can be spoken within the scene.${p.voice ? '' : ' It is shown as subtitles.'} The scenes together tell a complete story: a strong hook, a clear middle and a satisfying ending or call to action.`,
    `- visual: an English prompt for an ${p.engine === 'clips' ? 'AI video model (describe the subject, the action/motion in the shot' : 'AI image model (describe the subject'}, setting, framing, lighting and mood). Repeat recurring characters' fixed appearance from the style note every time. Never ask for written text, letters, captions, logos or watermarks in the picture. The frame is ${p.aspect}.`,
    `- camera: a camera move that suits the shot; vary it from scene to scene.`,
    `- transition: the transition into the next scene — mostly "fade" or "dissolve", "none" for energetic cuts, "fadeblack" between chapters, "wipeleft"/"slideleft"/"circleopen" sparingly.`,
    `- caption: ${languageName(p.lang)} on-screen title of at most 6 words, only for key moments (opening title, chapter titles, final call to action); otherwise "".`,
    `- styleNote: ${p.style !== 'cinematic' && p.style !== 'realistic' ? 'the look is ' : ''}${IMAGE_STYLES[p.style as ImageStyle] || p.style}. Keep the palette, lighting and character designs consistent.`,
  ].join('\n');
}

function cleanScene(s: Partial<PlannedScene>, minS: number, maxS: number, fallbackSeconds: number): PlannedScene {
  return {
    narration: String(s.narration ?? '').trim().slice(0, 1200),
    visual: String(s.visual ?? '').trim().slice(0, 2000),
    camera: (CAMERAS as readonly string[]).includes(String(s.camera)) ? (s.camera as Camera) : 'zoom-in',
    transition: (TRANSITIONS as readonly string[]).includes(String(s.transition)) ? (s.transition as Transition) : 'fade',
    caption: String(s.caption ?? '').trim().slice(0, 80),
    seconds: clamp(Number(s.seconds) || fallbackSeconds, minS, maxS),
  };
}

async function imageBlocks(userId: string, ids: string[], signal?: AbortSignal) {
  const blocks: { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg'; data: string } }[] = [];
  for (const id of ids) {
    const f = getUserFile(userId, id);
    const out = path.join(os.tmpdir(), `idea-plan-${crypto.randomUUID()}.jpg`);
    try {
      await runFfmpeg(['-i', f.storage_path, '-vf', "scale='min(1024,iw)':-2", '-frames:v', '1', '-q:v', '4', out], { signal, timeoutMs: 30_000 });
      blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(out).toString('base64') } });
    } finally {
      fs.rmSync(out, { force: true });
    }
  }
  return blocks;
}

/**
 * Scales scene lengths so the planned video lasts about `target` seconds once transitions overlap
 * and voice-overs stretch scenes (a 10-minute request should not come out at 9 minutes).
 */
function fitToTarget(scenes: PlannedScene[], target: number, o: { lang: 'ar' | 'en'; voice: boolean; minS: number; maxS: number }) {
  const settings = { lang: o.lang, voice: { enabled: o.voice } } as VideoSettings;
  for (let round = 0; round < 4; round++) {
    const est = estimateSeconds({ scenes: scenes as VScene[], settings });
    if (!est || Math.abs(est - target) / target < 0.015) return;
    const k = target / est;
    for (const s of scenes) s.seconds = Math.round(clamp(s.seconds * k, o.minS, o.maxS) * 10) / 10;
  }
}

/** Writes the storyboard. Long videos are outlined in acts first, then each act is written in parallel. */
export async function planVideo(userId: string, p: PlanInput, o: { voice: boolean; clipInfo?: VideoModelInfo | null; signal?: AbortSignal }) {
  if (!config.anthropic.enabled) {
    throw new NotConfiguredError('AI video planning', 'set ANTHROPIC_API_KEY on the server (the scene planner uses Claude) — or create the scenes yourself');
  }
  const images = p.imageFileIds ?? [];
  const target = clamp(p.seconds, 5, config.video.maxSeconds);
  let sceneSeconds = p.engine === 'clips' && o.clipInfo ? clipLengthFor(o.clipInfo, target <= 20 ? 4 : 6) : target <= 20 ? 4 : target <= 60 ? 6 : 8;
  const n = images.length ? images.length : clamp(Math.round(target / sceneSeconds), 1, config.video.maxScenes);
  // Neighbouring scenes overlap by a 0.6 s transition, so each scene is planned a little longer.
  if (!images.length) sceneSeconds = Math.round(((target + (n - 1) * 0.6) / n) * 10) / 10;
  else sceneSeconds = clamp(Math.round((target / n) * 10) / 10, 3, 15);
  const maxS = p.engine === 'clips' && o.clipInfo ? Math.max(sceneSeconds, maxClipSeconds(o.clipInfo)) : clamp(sceneSeconds * 1.6, 4, 20);
  const minS = clamp(sceneSeconds * 0.6, 2, sceneSeconds);
  const rules = sceneRules({ lang: p.lang, sceneSeconds, minS, maxS, style: p.style, aspect: p.aspect, engine: p.engine, voice: o.voice });
  const director = `You are an award-winning film director and scriptwriter planning a video that will be produced entirely with AI, scene by scene.`;

  if (images.length || n <= 24) {
    const content: unknown[] = [];
    if (images.length) {
      const blocks = await imageBlocks(userId, images, o.signal);
      blocks.forEach((b, i) => content.push({ type: 'text', text: `Image ${i + 1}:` }, b));
    }
    content.push({ type: 'text', text: `Brief from the user:\n${p.prompt}` });
    const plan = await generateJSON<{ title: string; logline: string; styleNote: string; scenes: PlannedScene[] }>({
      system: `${director}
Write the production plan: a title, a one-sentence logline, a style note and exactly ${n} scenes${images.length ? ' — one per image, in the same order; describe what each image shows in "visual" (so a video model can animate it) and write narration that tells a story across the images' : ''}. The whole video lasts about ${Math.round(target)} seconds.
Scene rules:
${rules}
Title and logline in ${languageName(p.lang)}.`,
      messages: [{ role: 'user', content: content as never }],
      schema: PLAN_SCHEMA,
      signal: o.signal,
      effort: 'low',
      maxTokens: 32000,
    });
    const planned = plan.scenes ?? [];
    const scenes = images.length
      ? images.map((_, i) => cleanScene(planned[i] ?? { visual: 'Gentle cinematic motion over the photo', camera: 'zoom-in' }, minS, maxS, sceneSeconds))
      : planned.slice(0, config.video.maxScenes).map((s) => cleanScene(s, minS, maxS, sceneSeconds));
    if (!scenes.length) throw new HttpError(502, 'AI_INCOMPLETE', 'The planner returned no scenes. Please try again.');
    fitToTarget(scenes, target, { lang: p.lang, voice: o.voice, minS, maxS });
    return { title: plan.title?.trim() || p.prompt.slice(0, 60), logline: plan.logline?.trim() ?? '', styleNote: plan.styleNote?.trim() ?? '', scenes };
  }

  const acts = clamp(Math.ceil(n / 12), 2, 12);
  const outline = await generateJSON<{ title: string; logline: string; styleNote: string; acts: { title: string; summary: string; scenes: number }[] }>({
    system: `${director}
First outline the film: a title and logline in ${languageName(p.lang)}, an English style note (${IMAGE_STYLES[p.style as ImageStyle] || p.style}; fix the palette, lighting and the exact appearance of recurring characters), and ${acts} acts. Each act has a short title, a summary of what happens and a scene count; the counts must add up to exactly ${n} scenes (about ${sceneSeconds} seconds each, ${Math.round(target)} seconds in total).`,
    messages: [{ role: 'user', content: `Brief from the user:\n${p.prompt}` }],
    schema: OUTLINE_SCHEMA,
    signal: o.signal,
    effort: 'low',
    maxTokens: 16000,
  });
  const list = (outline.acts ?? []).filter((a) => a && a.summary);
  if (!list.length) throw new HttpError(502, 'AI_INCOMPLETE', 'The planner returned no outline. Please try again.');
  // Normalise the scene counts so they add up to n.
  const raw = list.map((a) => Math.max(1, Math.round(Number(a.scenes) || n / list.length)));
  const sum = raw.reduce((a, b) => a + b, 0);
  const counts = raw.map((c) => Math.max(1, Math.round((c * n) / sum)));
  counts[counts.length - 1] += n - counts.reduce((a, b) => a + b, 0);
  if (counts[counts.length - 1] < 1) counts[counts.length - 1] = 1;

  const results: PlannedScene[][] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      const act = list[i];
      const r = await generateJSON<{ scenes: PlannedScene[] }>({
        system: `${director}
Film: "${outline.title}" — ${outline.logline}
Style note: ${outline.styleNote}
Acts:
${list.map((a, k) => `${k + 1}. ${a.title}: ${a.summary}`).join('\n')}

Write exactly ${counts[i]} scenes for act ${i + 1} ("${act.title}") only. They must continue naturally from act ${i} and lead into act ${i + 2 <= list.length ? i + 2 : 'the end'}.${i === 0 ? ' Open with a strong hook and the opening title caption.' : ''}${i === list.length - 1 ? ' End the film with a satisfying conclusion or call to action.' : ''}
Scene rules:
${rules}`,
        messages: [{ role: 'user', content: `Brief from the user:\n${p.prompt}` }],
        schema: ACT_SCHEMA,
        signal: o.signal,
        effort: 'low',
        maxTokens: 24000,
      });
      results[i] = (r.scenes ?? []).map((s) => cleanScene(s, minS, maxS, sceneSeconds));
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
  const scenes = results.flat().slice(0, config.video.maxScenes);
  if (!scenes.length) throw new HttpError(502, 'AI_INCOMPLETE', 'The planner returned no scenes. Please try again.');
  fitToTarget(scenes, target, { lang: p.lang, voice: o.voice, minS, maxS });
  return { title: outline.title?.trim() || p.prompt.slice(0, 60), logline: outline.logline?.trim() ?? '', styleNote: outline.styleNote?.trim() ?? '', scenes };
}

// ---------------- projects ----------------

export function defaultSettings(o: Partial<VideoSettings> & { lang: 'ar' | 'en'; engine: Engine }): VideoSettings {
  return {
    aspect: o.aspect ?? '16:9',
    resolution: o.resolution ?? 720,
    engine: o.engine,
    style: o.style ?? 'cinematic',
    lang: o.lang,
    voice: o.voice ?? { enabled: true, voice: o.lang === 'ar' ? 'onyx' : 'marin' },
    subtitles: o.subtitles ?? { enabled: true, burn: true },
    music: o.music ?? null,
    targetSeconds: o.targetSeconds ?? 30,
    keyframes: o.keyframes ?? true,
  };
}

export const newSceneId = () => crypto.randomUUID().slice(0, 12);

export function scenesFromPlan(planned: PlannedScene[], images: string[] = []): VScene[] {
  return planned.map((s, i) => ({
    id: newSceneId(),
    ...s,
    image: images[i] ? { fileId: images[i], source: 'upload' as const } : null,
    clip: null,
    voice: null,
    fallback: null,
  }));
}

export function loadVideoProject(userId: string, id: string) {
  const row = getOwnedProject(userId, id);
  const data = JSON.parse(row.data) as VideoProjectData;
  if (!isVideoProject(data)) throw notFound('Video project not found');
  return { row, data };
}

export function createVideoProject(userId: string, data: VideoProjectData) {
  const row = saveProject(userId, 'video', data.title || 'AI video', data);
  return toProject(row);
}

/** Writes progress straight to the row (no history entry) so a long render does not flood the project history. */
function writeProject(projectId: string, data: VideoProjectData) {
  const firstImage = data.scenes.find((s) => s.image?.fileId)?.image?.fileId;
  db.prepare('UPDATE projects SET title = ?, data = ?, thumbnail = COALESCE(?, thumbnail), updated_at = ? WHERE id = ?').run(
    data.title || 'AI video',
    JSON.stringify(data),
    firstImage ? `/api/files/${firstImage}` : null,
    now(),
    projectId,
  );
}

/** Generated asset files of scenes that were removed or replaced (never the user's own uploads). */
export function orphanedAssets(before: VScene[], after: VScene[]) {
  const keep = new Set(after.flatMap((s) => [s.image?.fileId, s.clip?.fileId, s.voice?.fileId]).filter(Boolean));
  return before
    .flatMap((s) => [s.image?.source === 'ai' ? s.image.fileId : undefined, s.clip?.fileId, s.voice?.fileId])
    .filter((id): id is string => Boolean(id) && !keep.has(id!));
}

export function deleteFiles(userId: string, ids: string[]) {
  for (const id of ids) {
    const f = db.prepare('SELECT storage_path FROM files WHERE id = ? AND user_id = ?').get(id, userId) as { storage_path: string } | undefined;
    if (!f) continue;
    // Keep files that the gallery still shows.
    if (db.prepare('SELECT 1 FROM media WHERE file_id = ? LIMIT 1').get(id)) continue;
    db.prepare('DELETE FROM files WHERE id = ?').run(id);
    fs.rmSync(f.storage_path, { force: true });
  }
}

// ---------------- what a render needs ----------------

const fileExists = (userId: string, id?: string | null) => {
  if (!id) return false;
  const f = db.prepare('SELECT storage_path FROM files WHERE id = ? AND user_id = ?').get(id, userId) as { storage_path: string } | undefined;
  return Boolean(f && fs.existsSync(f.storage_path));
};

/** What a scene shows: its picture description, or its voice-over text when it has none (scenes the user writes). */
const visualOf = (s: VScene) => (s.visual.trim() ? s.visual : s.narration);
const imageKey = (s: VScene, d: VideoProjectData) => hash(visualOf(s), d.settings.style, d.styleNote, d.settings.aspect);
const voiceKey = (s: VScene, d: VideoProjectData) => hash(s.narration, d.settings.voice.voice, d.settings.lang);
/** The first frame used for image-to-video: the user's own image, or the AI keyframe when keyframes are on. */
const clipImageId = (s: VScene, d: VideoProjectData) => (s.image?.source === 'upload' || d.settings.keyframes ? s.image?.fileId : undefined);
const clipKey = (s: VScene, d: VideoProjectData) => hash(visualOf(s), d.settings.style, d.styleNote, d.settings.aspect, clipImageId(s, d) ?? '', d.settings.resolution);

export interface Force {
  images?: string[];
  voices?: string[];
  clips?: string[];
}

export function needsImage(userId: string, s: VScene, d: VideoProjectData, force: Force = {}) {
  const wanted = d.settings.engine === 'motion' || d.settings.keyframes || s.fallback === 'motion';
  if (!wanted) return false;
  if (s.image?.source === 'upload') return !fileExists(userId, s.image.fileId);
  if (force.images?.includes(s.id)) return true;
  return !s.image || !fileExists(userId, s.image.fileId) || s.image.key !== imageKey(s, d);
}

export function needsVoice(userId: string, s: VScene, d: VideoProjectData, force: Force = {}) {
  if (!d.settings.voice.enabled || !s.narration.trim()) return false;
  if (force.voices?.includes(s.id)) return true;
  return !s.voice || !fileExists(userId, s.voice.fileId) || s.voice.key !== voiceKey(s, d);
}

/** Clips are re-generated when their prompt or first frame changes (a longer voice-over extends the last frame instead). */
export function needsClip(userId: string, s: VScene, d: VideoProjectData, force: Force = {}) {
  if (d.settings.engine !== 'clips') return false;
  if (force.clips?.includes(s.id)) return true;
  return !s.clip || !fileExists(userId, s.clip.fileId) || s.clip.key !== clipKey(s, d);
}

/** The scenes whose picture, voice-over or video clip the next render would generate (all empty = a free re-render). */
export function pendingWork(userId: string, d: VideoProjectData) {
  return {
    images: d.scenes.filter((s) => needsImage(userId, s, d)).map((s) => s.id),
    voices: d.scenes.filter((s) => needsVoice(userId, s, d)).map((s) => s.id),
    clips: d.scenes.filter((s) => needsClip(userId, s, d)).map((s) => s.id),
  };
}

export function aiWorkNeeded(userId: string, d: VideoProjectData, force: Force = {}) {
  return d.scenes.some((s) => needsImage(userId, s, d, force) || needsVoice(userId, s, d, force) || needsClip(userId, s, d, force));
}

/** Planned length of the finished video (narration may make scenes longer). */
export function estimateSeconds(d: Pick<VideoProjectData, 'scenes' | 'settings'>) {
  const wps = WPS[d.settings.lang];
  let total = 0;
  d.scenes.forEach((s, i) => {
    const speech = d.settings.voice.enabled && s.narration ? s.narration.split(/\s+/).filter(Boolean).length / wps + 0.9 : 0;
    const t = i < d.scenes.length - 1 ? transitionFrames(s.transition) / FPS : 0;
    total += Math.max(s.seconds, speech + t) - t;
  });
  return Math.round(total * 10) / 10;
}

/** Engine / provider checks before any quota is reserved. */
export function checkRender(userId: string, d: VideoProjectData, force: Force = {}) {
  requireFfmpeg();
  if (!d.scenes.length) throw badRequest('Add at least one scene first.');
  if (d.scenes.length > config.video.maxScenes) throw badRequest(`A video can have at most ${config.video.maxScenes} scenes.`);
  if (d.settings.resolution > 720 && !isPremium(userId)) {
    throw new HttpError(402, 'PREMIUM_REQUIRED', '1080p videos require an active IDEA AI subscription.');
  }
  const est = estimateSeconds(d);
  if (est > config.video.maxSeconds + 30) {
    throw badRequest(`This storyboard lasts about ${Math.round(est)} seconds; the limit on this server is ${config.video.maxSeconds} seconds.`);
  }
  if (d.settings.engine === 'clips' && (!config.replicate.token || !config.replicate.videoModel)) {
    throw new NotConfiguredError('Generative video clips', 'set REPLICATE_API_TOKEN and REPLICATE_VIDEO_MODEL on the server — or switch the engine to "AI images + camera motion"');
  }
  // The AI would have nothing to draw: a scene needs a picture description, a voice-over text or the user's own image.
  const blank = d.scenes.findIndex((s) => !visualOf(s).trim() && (needsImage(userId, s, d, force) || (needsClip(userId, s, d, force) && !clipImageId(s, d))));
  if (blank >= 0) throw badRequest(`Scene ${blank + 1} is empty: write its voice-over or describe its picture, or use your own image.`);
  if (!config.openai.enabled) {
    if (d.scenes.some((s) => needsImage(userId, s, d, force))) throw new NotConfiguredError('AI images for video', 'set OPENAI_API_KEY on the server — or use your own image for every scene');
    if (d.scenes.some((s) => needsVoice(userId, s, d, force))) throw new NotConfiguredError('AI voice-over', 'set OPENAI_API_KEY on the server — or turn the voice-over off');
  }
  if (d.settings.music && !fileExists(userId, d.settings.music.fileId)) throw badRequest('The background music file was not found. Choose it again.');
}

/** Provider checks for a job that plans the storyboard first (there are no scenes yet). */
export function checkPlanProviders(userId: string, settings: VideoSettings, plan: PlanInput) {
  requireFfmpeg();
  if (!config.anthropic.enabled) {
    throw new NotConfiguredError('AI video planning', 'set ANTHROPIC_API_KEY on the server (the scene planner uses Claude) — or create the scenes yourself');
  }
  if (settings.resolution > 720 && !isPremium(userId)) throw new HttpError(402, 'PREMIUM_REQUIRED', '1080p videos require an active IDEA AI subscription.');
  if (plan.seconds > config.video.maxSeconds) throw badRequest(`Videos on this server can be up to ${config.video.maxSeconds} seconds long.`);
  if (settings.engine === 'clips' && (!config.replicate.token || !config.replicate.videoModel)) {
    throw new NotConfiguredError('Generative video clips', 'set REPLICATE_API_TOKEN and REPLICATE_VIDEO_MODEL on the server — or switch the engine to "AI images + camera motion"');
  }
  const ownImages = Boolean(plan.imageFileIds?.length);
  if (!config.openai.enabled && ((settings.engine === 'motion' && !ownImages) || (settings.engine === 'clips' && settings.keyframes && !ownImages))) {
    throw new NotConfiguredError('AI images for video', 'set OPENAI_API_KEY on the server — or use your own images');
  }
  if (!config.openai.enabled && settings.voice.enabled) throw new NotConfiguredError('AI voice-over', 'set OPENAI_API_KEY on the server — or turn the voice-over off');
}

// ---------------- jobs ----------------

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
export interface JobDetail {
  images: [number, number];
  voice: [number, number];
  clips: [number, number];
  render: [number, number];
  scenes: number;
  fallbacks: number;
  message?: string;
}
interface JobRow {
  id: string;
  user_id: string;
  project_id: string;
  op_id: string | null;
  status: JobStatus;
  stage: string | null;
  progress: number;
  detail: string | null;
  error: string | null;
  error_code: string | null;
  result: string | null;
  options: string | null;
  created_at: number;
  started_at: number | null;
  updated_at: number;
  finished_at: number | null;
}
export interface JobOptions {
  plan?: PlanInput;
  force?: Force;
}

interface Live {
  id: string;
  userId: string;
  projectId: string;
  controller: AbortController;
}
const live = new Map<string, Live>();
const queue: Live[] = [];
let runningCount = 0;

const emptyDetail = (): JobDetail => ({ images: [0, 0], voice: [0, 0], clips: [0, 0], render: [0, 0], scenes: 0, fallbacks: 0 });

export function publicJob(r: JobRow) {
  const position = r.status === 'queued' ? queue.findIndex((q) => q.id === r.id) + 1 : 0;
  return {
    id: r.id,
    projectId: r.project_id,
    status: r.status,
    stage: r.stage,
    progress: Math.round(r.progress * 1000) / 1000,
    detail: (r.detail ? JSON.parse(r.detail) : emptyDetail()) as JobDetail,
    error: r.error ? { code: r.error_code ?? 'VIDEO_FAILED', message: r.error } : null,
    result: r.result ? (JSON.parse(r.result) as VideoOutput) : null,
    queuePosition: position > 0 ? position : null,
    charged: r.op_id ? (db.prepare('SELECT status FROM ai_operations WHERE id = ?').get(r.op_id) as { status: string } | undefined)?.status === 'completed' : false,
    createdAt: r.created_at,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    finishedAt: r.finished_at,
  };
}
export type PublicJob = ReturnType<typeof publicJob>;

const getRow = (id: string) => db.prepare('SELECT * FROM video_jobs WHERE id = ?').get(id) as JobRow | undefined;

export function getJob(userId: string, id: string) {
  const r = getRow(id);
  if (!r || r.user_id !== userId) throw notFound('Video job not found');
  return publicJob(r);
}

export function activeJobFor(userId: string) {
  const r = db.prepare(`SELECT * FROM video_jobs WHERE user_id = ? AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1`).get(userId) as JobRow | undefined;
  return r ? publicJob(r) : null;
}

export function projectHasActiveJob(projectId: string) {
  return Boolean(db.prepare(`SELECT 1 FROM video_jobs WHERE project_id = ? AND status IN ('queued','running') LIMIT 1`).get(projectId));
}

export function latestJobForProject(userId: string, projectId: string) {
  const r = db.prepare('SELECT * FROM video_jobs WHERE project_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1').get(projectId, userId) as JobRow | undefined;
  return r ? publicJob(r) : null;
}

/**
 * Queues a render (optionally preceded by planning). One active video per user.
 * The AI operation is reserved here — or handed over by the chat turn — and charged only on success.
 */
export function startVideoJob(userId: string, projectId: string, opts: JobOptions, transferredOpId?: string | null) {
  const busy = activeJobFor(userId);
  if (busy) throw new HttpError(409, 'VIDEO_BUSY', 'You already have a video being generated. Wait for it to finish or cancel it first.', { jobId: busy.id, projectId: busy.projectId });
  const { data } = loadVideoProject(userId, projectId);
  if (opts.plan) checkPlanProviders(userId, data.settings, opts.plan);
  else checkRender(userId, data, opts.force);
  const ai = Boolean(opts.plan) || aiWorkNeeded(userId, data, opts.force);
  let opId = transferredOpId ?? null;
  if (ai && !opId) opId = reserveOperation(userId, 'video-ai', opts.plan ? 'create' : 'render');
  if (!ai && opId) {
    releaseOperation(opId, 'failed', 'Re-render without AI work is free');
    opId = null;
  }
  const id = crypto.randomUUID();
  const t = now();
  db.prepare(
    `INSERT INTO video_jobs (id, user_id, project_id, op_id, status, stage, progress, detail, options, created_at, updated_at)
     VALUES (?,?,?,?, 'queued', 'queued', 0, ?, ?, ?, ?)`,
  ).run(id, userId, projectId, opId, JSON.stringify(emptyDetail()), JSON.stringify(opts), t, t);
  data.lastJobId = id;
  writeProject(projectId, data);
  const job: Live = { id, userId, projectId, controller: new AbortController() };
  live.set(id, job);
  queue.push(job);
  pump();
  return getJob(userId, id);
}

export function cancelVideoJob(userId: string, id: string) {
  const r = getRow(id);
  if (!r || r.user_id !== userId) throw notFound('Video job not found');
  if (r.status !== 'queued' && r.status !== 'running') return publicJob(r);
  const j = live.get(id);
  const qi = queue.findIndex((q) => q.id === id);
  if (qi >= 0) queue.splice(qi, 1);
  if (j && r.status === 'running') {
    j.controller.abort();
  } else {
    live.delete(id);
    finish(id, 'cancelled', { error: 'Cancelled', code: 'CANCELLED' });
  }
  return getJob(userId, id);
}

function pump() {
  while (runningCount < config.video.parallelJobs && queue.length) {
    const j = queue.shift()!;
    runningCount++;
    void run(j).finally(() => {
      runningCount--;
      live.delete(j.id);
      pump();
    });
  }
}

function update(id: string, patch: { status?: JobStatus; stage?: string; progress?: number; detail?: JobDetail }) {
  const sets: string[] = ['updated_at = ?'];
  const args: unknown[] = [now()];
  if (patch.status) sets.push('status = ?'), args.push(patch.status);
  if (patch.stage) sets.push('stage = ?'), args.push(patch.stage);
  if (patch.progress !== undefined) sets.push('progress = ?'), args.push(clamp(patch.progress, 0, 1));
  if (patch.detail) sets.push('detail = ?'), args.push(JSON.stringify(patch.detail));
  args.push(id);
  db.prepare(`UPDATE video_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...args);
}

function finish(id: string, status: 'done' | 'error' | 'cancelled', o: { result?: VideoOutput; error?: string; code?: string; charge?: boolean } = {}) {
  const r = getRow(id);
  if (!r) return;
  if (r.op_id) {
    if (status === 'done' && o.charge !== false) completeOperation(r.op_id);
    else releaseOperation(r.op_id, status === 'cancelled' ? 'cancelled' : 'failed', o.error ?? (status === 'done' ? 'No AI work was needed' : 'Video failed'));
  }
  const t = now();
  db.prepare(
    `UPDATE video_jobs SET status = ?, stage = ?, progress = ?, result = ?, error = ?, error_code = ?, updated_at = ?, finished_at = ? WHERE id = ?`,
  ).run(status, status, status === 'done' ? 1 : r.progress, o.result ? JSON.stringify(o.result) : null, o.error ?? null, o.code ?? null, t, t, id);
}

/** Jobs that were running when the server stopped cannot resume mid-way: mark them failed and free their reservation. */
export function recoverInterruptedJobs() {
  const rows = db.prepare(`SELECT * FROM video_jobs WHERE status IN ('queued','running')`).all() as JobRow[];
  for (const r of rows) {
    finish(r.id, 'error', {
      code: 'SERVER_RESTARTED',
      error: 'The server restarted while this video was being made. Finished scenes are saved — press Generate to continue from where it stopped.',
    });
  }
  return rows.length;
}

/** Runs async work with a concurrency limit; the first failure stops new work and is rethrown. */
async function pool<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>, signal: AbortSignal) {
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (next < items.length && !failed && !signal.aborted) {
      const i = next++;
      try {
        await fn(items[i], i);
      } catch (e) {
        failed ??= e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failed) throw failed;
}

const ASPECT_IMAGE: Record<VideoAspect, string> = { '16:9': '16:9', '9:16': '9:16', '1:1': '1:1' };
const ASPECT_IMAGE_HD: Record<VideoAspect, string> = { '16:9': '16:9-hd', '9:16': '9:16-hd', '1:1': '1:1-hd' };

function scenePrompt(s: VScene, d: VideoProjectData) {
  return [visualOf(s), d.styleNote, IMAGE_STYLES[d.settings.style as ImageStyle] ?? '', 'No text, letters, captions, logos or watermarks in the image.']
    .filter(Boolean)
    .join('\n');
}

async function durationOf(file: string) {
  const p = await probe(file);
  return p.duration;
}

async function toJpegDataUri(file: string, signal: AbortSignal) {
  const out = path.join(os.tmpdir(), `idea-key-${crypto.randomUUID()}.jpg`);
  try {
    await runFfmpeg(['-i', file, '-vf', "scale='min(1280,iw)':-2", '-frames:v', '1', '-q:v', '4', out], { signal, timeoutMs: 30_000 });
    return `data:image/jpeg;base64,${fs.readFileSync(out).toString('base64')}`;
  } finally {
    fs.rmSync(out, { force: true });
  }
}

async function run(j: Live) {
  const { id, userId, projectId, controller } = j;
  const signal = controller.signal;
  const row = getRow(id);
  if (!row || row.status !== 'queued') return;
  const opts = (row.options ? JSON.parse(row.options) : {}) as JobOptions;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-video-'));
  const detail = emptyDetail();
  let stage = 'starting';
  let lastWrite = 0;
  const report = (progress: number, force = false) => {
    if (!force && Date.now() - lastWrite < 700) return;
    lastWrite = Date.now();
    update(id, { stage, progress, detail });
  };
  const heartbeat = setInterval(() => row.op_id && touchOperation(row.op_id), 60_000);
  db.prepare(`UPDATE video_jobs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ?`).run(now(), now(), id);
  if (row.op_id) touchOperation(row.op_id);
  let aiCalls = 0;

  try {
    let { data } = loadVideoProject(userId, projectId);
    const W8 = { plan: opts.plan ? 0.08 : 0, assets: 0.6, render: 0.22, final: 0.1 };
    const scale = 1 / (W8.plan + W8.assets + W8.render + W8.final);

    // 1) Planning
    if (opts.plan) {
      stage = 'planning';
      report(0.01, true);
      const clipInfo = data.settings.engine === 'clips' ? await videoModelInfo(config.replicate.videoModel, signal) : null;
      const plan = await planVideo(userId, opts.plan, { voice: data.settings.voice.enabled, clipInfo, signal });
      aiCalls++;
      data = { ...data, title: plan.title, logline: plan.logline, styleNote: plan.styleNote, scenes: scenesFromPlan(plan.scenes, opts.plan.imageFileIds) };
      writeProject(projectId, data);
      checkRender(userId, data, opts.force);
    }
    const force = opts.force ?? {};
    detail.scenes = data.scenes.length;

    // 2) Assets: images, voice-overs and clips, in parallel pools. One failure stops the others.
    stage = 'assets';
    const assetCtl = new AbortController();
    const stopAssets = () => assetCtl.abort();
    signal.addEventListener('abort', stopAssets);
    const aSignal = assetCtl.signal;
    const guard = <T>(p: Promise<T>) =>
      p.catch((e) => {
        assetCtl.abort();
        throw e;
      });
    const imgList = data.scenes.filter((s) => needsImage(userId, s, data, force));
    const voiceList = data.scenes.filter((s) => needsVoice(userId, s, data, force));
    const clipInfo = data.settings.engine === 'clips' ? await videoModelInfo(config.replicate.videoModel, signal) : null;
    detail.images = [0, imgList.length];
    detail.voice = [0, voiceList.length];
    const assetsTotal = () => detail.images[1] + detail.voice[1] + detail.clips[1] || 1;
    const assetsDone = () => detail.images[0] + detail.voice[0] + detail.clips[0];
    const assetProgress = () => (W8.plan + W8.assets * (assetsDone() / assetsTotal())) * scale;
    let dirty = false;
    let lastSave = 0;
    const save = (forceSave = false) => {
      dirty = true;
      if (!forceSave && Date.now() - lastSave < 1500) return;
      lastSave = Date.now();
      dirty = false;
      writeProject(projectId, data);
    };
    report(assetProgress(), true);

    const quality = data.scenes.length <= 16 ? 'high' : 'medium';
    const imageFor = async (s: VScene) => {
      const old = s.image?.source === 'ai' ? s.image.fileId : null;
      const [img] = await generateImages({
        prompt: scenePrompt(s, data),
        n: 1,
        aspect: data.settings.resolution >= 1080 ? ASPECT_IMAGE_HD[data.settings.aspect] : ASPECT_IMAGE[data.settings.aspect],
        quality,
        format: 'jpeg',
        userId,
        signal: aSignal,
      });
      aiCalls++;
      const f = storeBuffer(userId, img.buf, `scene-${s.id}.${img.ext === 'jpeg' ? 'jpg' : img.ext}`, img.mime, 'image');
      s.image = { fileId: f.id, source: 'ai', key: imageKey(s, data) };
      if (old && old !== f.id) deleteFiles(userId, [old]);
    };

    const voiceTask = guard(pool(
      voiceList,
      config.video.voiceConcurrency,
      async (s) => {
        const sp = await synthesizeSpeech(s.narration, data.settings.voice.voice, { lang: data.settings.lang, signal: aSignal });
        aiCalls++;
        const f = storeBuffer(userId, sp.buf, `voice-${s.id}.${sp.ext}`, sp.mime, 'audio');
        const old = s.voice?.fileId;
        s.voice = { fileId: f.id, key: voiceKey(s, data), seconds: await durationOf(f.storage_path) };
        if (old && old !== f.id) deleteFiles(userId, [old]);
        detail.voice[0]++;
        save();
        report(assetProgress());
      },
      aSignal,
    ));

    const imageTask = guard(pool(
      imgList,
      config.video.imageConcurrency,
      async (s) => {
        try {
          await imageFor(s);
        } catch (e) {
          if (aSignal.aborted) throw e;
          const err = e as HttpError;
          throw new HttpError(err.status ?? 502, err.code ?? 'VIDEO_SCENE_FAILED', `Scene ${data.scenes.indexOf(s) + 1}: ${err.message}`);
        }
        detail.images[0]++;
        save();
        report(assetProgress());
      },
      aSignal,
    ));

    // Clips need the scene length, which depends on the voice-over, so they start after the voices.
    await Promise.all([voiceTask, imageTask]);
    if (clipInfo) {
      const todo = data.scenes
        .filter((s) => needsClip(userId, s, data, force))
        .map((s) => {
          const i = data.scenes.indexOf(s);
          const t = i < data.scenes.length - 1 ? transitionFrames(s.transition) / FPS : 0;
          const speech = s.voice && data.settings.voice.enabled && s.narration.trim() ? s.voice.seconds + VOICE_LEAD + 0.35 + t : 0;
          return { s, secs: clipLengthFor(clipInfo, Math.max(s.seconds, speech)), key: clipKey(s, data) };
        });
      detail.clips = [0, todo.length];
      report(assetProgress(), true);
      await guard(pool(
        todo,
        config.video.clipConcurrency,
        async ({ s, secs, key }) => {
          try {
            const firstFrame = clipImageId(s, data);
            const imageFile = firstFrame && clipInfo.imageKey ? getUserFile(userId, firstFrame) : null;
            const input = clipInput(clipInfo, {
              // A scene with only the user's photo animates that photo.
              prompt: [visualOf(s), data.styleNote].filter(Boolean).join('\n') || 'Bring this image to life with natural, subtle motion and a slow cinematic camera move.',
              seconds: secs,
              aspect: data.settings.aspect,
              image: imageFile ? await toJpegDataUri(imageFile.storage_path, aSignal) : undefined,
              resolution: data.settings.resolution,
            });
            const urls = await runReplicate(clipInfo.model, input, aSignal);
            aiCalls++;
            const url = urls.find((u) => /^https?:\/\//.test(u));
            if (!url) throw new HttpError(502, 'REPLICATE_EMPTY', 'The video model returned no clip');
            const buf = await downloadOutput(url, aSignal);
            const f = storeBuffer(userId, buf, `clip-${s.id}.mp4`, 'video/mp4', 'video');
            const p = await probe(f.storage_path);
            if (!p.hasVideo) throw new HttpError(502, 'REPLICATE_EMPTY', 'The video model returned an invalid clip');
            const old = s.clip?.fileId;
            s.clip = { fileId: f.id, key, seconds: p.duration, requested: secs };
            s.fallback = null;
            if (old && old !== f.id) deleteFiles(userId, [old]);
          } catch (e) {
            if (aSignal.aborted) throw e;
            // Honest fallback: this scene uses its AI image with a camera move, and the result says so.
            s.fallback = 'motion';
            s.clip = null;
            if (!s.image || !fileExists(userId, s.image.fileId)) {
              if (!config.openai.enabled) throw new HttpError(502, 'VIDEO_SCENE_FAILED', `Scene ${data.scenes.indexOf(s) + 1}: ${(e as Error).message}`);
              await imageFor(s);
            }
          }
          detail.clips[0]++;
          save();
          report(assetProgress());
        },
        aSignal,
      ));
    }
    signal.removeEventListener('abort', stopAssets);
    if (dirty) save(true);
    writeProject(projectId, data);

    // 3) Timeline
    const { W, H } = outputSize(data.settings.aspect, data.settings.resolution);
    const segs: (Segment & { scene: VScene; start: number })[] = [];
    let startFrames = 0;
    data.scenes.forEach((s, i) => {
      const last = i === data.scenes.length - 1;
      const tf = last ? 0 : transitionFrames(s.transition);
      const voice = s.voice && data.settings.voice.enabled && s.narration.trim() ? s.voice.seconds : 0;
      const needFrames = voice ? Math.ceil((voice + VOICE_LEAD + (last ? 0.9 : 0.35)) * FPS) + tf : 0;
      const frames = Math.max(Math.round(s.seconds * FPS), needFrames, tf * 2 + FPS);
      const useClip = data.settings.engine === 'clips' && s.clip && fileExists(userId, s.clip.fileId);
      const src = useClip ? getUserFile(userId, s.clip!.fileId) : s.image ? getUserFile(userId, s.image.fileId) : null;
      if (!src) throw new HttpError(500, 'VIDEO_ASSET_MISSING', `Scene ${i + 1} has no picture.`);
      segs.push({ kind: useClip ? 'clip' : 'image', path: src.storage_path, frames, camera: s.camera, transition: s.transition, transFrames: tf, scene: s, start: startFrames / FPS });
      startFrames += frames - tf;
    });
    const totalFrames = startFrames + (segs.length ? segs[segs.length - 1].transFrames : 0);
    detail.fallbacks = data.scenes.filter((s) => s.fallback).length;

    // 4) Render chunks (two at a time).
    stage = 'render';
    const CHUNK = 10;
    const groups: (typeof segs)[] = [];
    for (let i = 0; i < segs.length; i += CHUNK) groups.push(segs.slice(i, i + CHUNK));
    detail.render = [0, groups.length];
    const chunkProgress = new Array(groups.length).fill(0);
    const renderBase = (W8.plan + W8.assets) * scale;
    report(renderBase, true);
    const chunks: ChunkFile[] = new Array(groups.length);
    await pool(
      groups.map((g, i) => ({ g, i })),
      2,
      async ({ g, i }) => {
        const out = path.join(tmp, `chunk-${i}.mp4`);
        const frames = await renderChunk(g, W, H, out, {
          signal,
          onProgress: (p) => {
            chunkProgress[i] = p;
            report(renderBase + W8.render * scale * (chunkProgress.reduce((a, b) => a + b, 0) / groups.length));
          },
        });
        const last = g[g.length - 1];
        chunks[i] = { path: out, frames, transition: last.transition, transFrames: last.transFrames };
        chunkProgress[i] = 1;
        detail.render[0]++;
        report(renderBase + W8.render * scale * (chunkProgress.reduce((a, b) => a + b, 0) / groups.length), true);
      },
      signal,
    );

    // 5) Narration, subtitles, music, final encode.
    stage = 'final';
    const finalBase = (W8.plan + W8.assets + W8.render) * scale;
    report(finalBase, true);
    let narration: string | undefined;
    if (data.settings.voice.enabled && data.scenes.some((s) => s.voice)) {
      narration = path.join(tmp, 'narration.wav');
      await buildNarration(
        segs.map((sg) => ({
          voicePath: sg.scene.voice && sg.scene.narration.trim() ? getUserFile(userId, sg.scene.voice.fileId).storage_path : undefined,
          seconds: (sg.frames - sg.transFrames) / FPS,
        })),
        narration,
        signal,
      );
    }
    const maxChars = data.settings.aspect === '9:16' ? 34 : data.settings.aspect === '1:1' ? 42 : 58;
    const cues: Cue[] = [];
    const titles: Cue[] = [];
    for (const sg of segs) {
      const s = sg.scene;
      const slot = (sg.frames - sg.transFrames) / FPS;
      if (s.narration.trim()) {
        const spoken = s.voice && data.settings.voice.enabled ? s.voice.seconds : Math.max(1, slot - 0.6);
        cues.push(...timeCues(s.narration, sg.start + VOICE_LEAD, Math.min(spoken, slot - VOICE_LEAD), maxChars));
      }
      if (s.caption.trim()) titles.push({ start: sg.start + 0.3, end: sg.start + Math.min(Math.max(2.5, slot * 0.6), slot), text: s.caption.trim() });
    }
    let assPath: string | undefined;
    if (data.settings.subtitles.enabled && data.settings.subtitles.burn && cues.length) {
      assPath = path.join(tmp, 'subs.ass');
      fs.writeFileSync(assPath, toAss({ W, H, cues, titles, lang: data.settings.lang }), 'utf8');
    } else if (titles.length) {
      assPath = path.join(tmp, 'titles.ass');
      fs.writeFileSync(assPath, toAss({ W, H, cues: [], titles, lang: data.settings.lang }), 'utf8');
    }
    const music = data.settings.music ? { path: getUserFile(userId, data.settings.music.fileId).storage_path, volume: data.settings.music.volume } : undefined;
    const out = path.join(tmp, 'final.mp4');
    await finalMix({
      chunks,
      totalFrames,
      narration,
      music,
      assPath,
      out,
      signal,
      onProgress: (p) => report(finalBase + W8.final * scale * p * 0.95),
    });

    // 6) Save the result.
    stage = 'saving';
    report(0.99, true);
    const real = await probe(out);
    const safeTitle = (data.title || 'video').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'video';
    const file = storePath(userId, out, `${safeTitle}.mp4`, 'video/mp4', 'video');
    let srtFileId: string | undefined;
    let vttFileId: string | undefined;
    if (data.settings.subtitles.enabled && cues.length) {
      srtFileId = storeBuffer(userId, Buffer.from(toSrt(cues), 'utf8'), `${safeTitle}.srt`, 'text/plain', 'document').id;
      vttFileId = storeBuffer(userId, Buffer.from(toVtt(cues), 'utf8'), `${safeTitle}.vtt`, 'text/vtt', 'document').id;
    }
    const media = await addMedia(userId, file, {
      kind: 'video',
      source: 'video-ai',
      prompt: data.prompt || data.title,
      meta: {
        duration: real.duration,
        width: real.width,
        height: real.height,
        aspect: data.settings.aspect,
        style: data.settings.style,
        scenes: data.scenes.length,
        engine: data.settings.engine,
        projectId,
        provider: data.settings.engine === 'clips' ? config.replicate.videoModel : config.openai.imageModel,
      },
    });
    const prev = data.output;
    const result: VideoOutput = {
      fileId: file.id,
      mediaId: media.id,
      seconds: Math.round(real.duration * 100) / 100,
      width: real.width,
      height: real.height,
      srtFileId,
      vttFileId,
      engine: data.settings.engine,
      scenes: data.scenes.length,
      fallbacks: detail.fallbacks,
      renderedAt: now(),
    };
    data.output = result;
    writeProject(projectId, data);
    // Earlier subtitle files of this project are replaced (the earlier videos stay in the gallery).
    if (prev) deleteFiles(userId, [prev.srtFileId, prev.vttFileId].filter((x): x is string => Boolean(x)));
    finish(id, 'done', { result, charge: aiCalls > 0 });
  } catch (e) {
    const err = e as HttpError & { name?: string };
    if (signal.aborted) finish(id, 'cancelled', { error: 'Cancelled', code: 'CANCELLED' });
    else finish(id, 'error', { error: err.message ?? 'Video generation failed', code: err.code ?? 'VIDEO_FAILED' });
  } finally {
    clearInterval(heartbeat);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Before an AI-video project is deleted: cancels its render and removes the generated scene files. */
export function discardVideoProject(userId: string, projectId: string, rawData: string) {
  for (const r of db.prepare(`SELECT id FROM video_jobs WHERE project_id = ? AND user_id = ? AND status IN ('queued','running')`).all(projectId, userId) as { id: string }[]) {
    cancelVideoJob(userId, r.id);
  }
  let data: unknown;
  try {
    data = JSON.parse(rawData);
  } catch {
    return;
  }
  if (!isVideoProject(data)) return;
  const ids = data.scenes.flatMap((s) => [s.image?.source === 'ai' ? s.image.fileId : undefined, s.clip?.fileId, s.voice?.fileId]);
  if (data.output) ids.push(data.output.srtFileId, data.output.vttFileId);
  // deleteFiles keeps anything the gallery shows (the finished videos).
  deleteFiles(userId, ids.filter((x): x is string => Boolean(x)));
}

/** Light view of each scene's assets, so the storyboard can fill in while a job runs. */
export function sceneAssets(userId: string, projectId: string) {
  const { data } = loadVideoProject(userId, projectId);
  return data.scenes.map((s) => ({
    id: s.id,
    image: s.image?.fileId ? `/api/files/${s.image.fileId}` : null,
    clip: s.clip?.fileId ? `/api/files/${s.clip.fileId}` : null,
    voice: Boolean(s.voice?.fileId),
    fallback: s.fallback ?? null,
  }));
}
