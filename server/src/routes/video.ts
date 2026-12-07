import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { parse } from '../validate.js';
import { badRequest, HttpError, notFound } from '../errors.js';
import { config } from '../config.js';
import { runAiOperation } from '../services/quota.js';
import { isPremium } from '../services/subscription.js';
import { getUserFile, publicFile, storeBuffer, storePath } from '../services/files.js';
import { buildExportArgs, extractAudio, jobs, probe, requireFfmpeg, runFfmpeg, startJob, tmpFile } from '../services/ffmpeg.js';
import { runReplicate, textToSpeech, transcribe, VOICES } from '../ai/media.js';
import { generateJSON, generateText, langInstruction, S } from '../ai/claude.js';

export const videoRouter = Router();

videoRouter.get('/capabilities', (_req, res) => {
  res.json({
    ffmpeg: config.tools.ffmpeg,
    transcription: config.openai.enabled,
    tts: config.openai.enabled,
    textToVideo: Boolean(config.replicate.token && config.replicate.videoModel),
    backgroundRemoval: Boolean(config.replicate.token && config.replicate.videoBgModel),
    scripts: config.anthropic.enabled,
    voices: VOICES,
    freeMaxResolution: 720,
  });
});

videoRouter.post('/probe', async (req, res) => {
  const { fileId } = parse(z.object({ fileId: z.string().uuid() }), req.body);
  const f = getUserFile(req.user!.id, fileId);
  res.json({ probe: await probe(f.storage_path) });
});

const ASPECTS: Record<string, [number, number]> = {
  '16:9': [16, 9],
  '9:16': [9, 16],
  '1:1': [1, 1],
  '4:5': [4, 5],
};

const exportSchema = z.object({
  clips: z
    .array(z.object({ fileId: z.string().uuid(), start: z.number().min(0), end: z.number().positive() }))
    .min(1)
    .max(30),
  aspect: z.enum(['16:9', '9:16', '1:1', '4:5', 'original']).default('16:9'),
  resolution: z.union([z.literal(480), z.literal(720), z.literal(1080), z.literal(1440), z.literal(2160)]).default(720),
  fit: z.enum(['crop', 'pad']).default('crop'),
  transition: z.enum(['none', 'fade', 'fadeblack', 'wipeleft', 'slideleft', 'circleopen', 'dissolve']).default('none'),
  transitionDuration: z.number().min(0.2).max(2).default(0.6),
  effect: z.enum(['none', 'grayscale', 'sepia', 'vivid', 'cinematic', 'blur']).default('none'),
  fadeInOut: z.boolean().default(false),
  muteOriginal: z.boolean().default(false),
  originalVolume: z.number().min(0).max(2).default(1),
  music: z.object({ fileId: z.string().uuid(), volume: z.number().min(0).max(2).default(0.3) }).optional(),
  voiceover: z.object({ fileId: z.string().uuid(), volume: z.number().min(0).max(2).default(1) }).optional(),
  subtitles: z
    .object({
      srt: z.string().min(10).max(500_000),
      fontSize: z.number().min(8).max(120).default(22),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#ffffff'),
      position: z.enum(['bottom', 'top', 'middle']).default('bottom'),
      font: z.string().max(60).default('Noto Sans Arabic'),
    })
    .optional(),
  title: z.string().max(100).default('IDEA AI video'),
});

/** Timeline export (trim, merge, crop/resize, transitions, effects, music, voice-over, burned subtitles). */
videoRouter.post('/export', async (req, res) => {
  requireFfmpeg();
  const b = parse(exportSchema, req.body);
  const uid = req.user!.id;
  if (b.resolution > 720 && !isPremium(uid)) {
    throw new HttpError(402, 'PREMIUM_REQUIRED', 'Exports above 720p require an active IDEA AI subscription.');
  }
  const clips = await Promise.all(
    b.clips.map(async (c) => {
      const f = getUserFile(uid, c.fileId);
      if (f.kind !== 'video' && f.kind !== 'image') throw badRequest(`${f.original_name} is not a video`);
      const p = await probe(f.storage_path);
      if (!p.hasVideo) throw badRequest(`${f.original_name} has no video stream`);
      const end = Math.min(c.end, p.duration || c.end);
      if (end <= c.start) throw badRequest(`Invalid trim range for ${f.original_name}`);
      return { path: f.storage_path, start: c.start, end, probe: p };
    }),
  );
  let [W, H] = [0, 0];
  const short = b.resolution;
  if (b.aspect === 'original') {
    const p = clips[0].probe;
    const scale = short / Math.min(p.width, p.height);
    W = Math.round((p.width * scale) / 2) * 2;
    H = Math.round((p.height * scale) / 2) * 2;
  } else {
    const [aw, ah] = ASPECTS[b.aspect];
    if (aw >= ah) [W, H] = [Math.round((short * aw) / ah / 2) * 2, short];
    else [W, H] = [short, Math.round((short * ah) / aw / 2) * 2];
  }
  const music = b.music ? getUserFile(uid, b.music.fileId) : undefined;
  const voice = b.voiceover ? getUserFile(uid, b.voiceover.fileId) : undefined;
  let subsFile: string | undefined;
  if (b.subtitles) {
    subsFile = tmpFile('.srt');
    fs.writeFileSync(subsFile, b.subtitles.srt);
  }
  const output = tmpFile('.mp4');
  const { args, total } = buildExportArgs(
    {
      clips,
      width: W,
      height: H,
      fit: b.fit,
      transition: b.transition,
      transitionDuration: b.transitionDuration,
      effect: b.effect,
      fadeInOut: b.fadeInOut,
      muteOriginal: b.muteOriginal,
      originalVolume: b.originalVolume,
      music: music && { path: music.storage_path, volume: b.music!.volume },
      voiceover: voice && { path: voice.storage_path, volume: b.voiceover!.volume },
      subtitlesFile: subsFile,
      subtitleStyle: b.subtitles ?? { fontSize: 22, color: '#ffffff', position: 'bottom', font: 'Noto Sans Arabic' },
    },
    output,
  );
  if (total > 30 * 60) throw badRequest('Exports are limited to 30 minutes');
  const job = startJob(uid, async (j) => {
    try {
      await runFfmpeg(args, { totalSeconds: total, onProgress: (p) => (j.progress = p) });
      const row = storePath(uid, output, `${b.title.replace(/[^\p{L}\p{N} _-]/gu, '') || 'video'}-${W}x${H}.mp4`, 'video/mp4', 'video');
      return { file: publicFile(row), width: W, height: H, duration: total };
    } finally {
      if (subsFile) fs.rmSync(subsFile, { force: true });
      fs.rmSync(output, { force: true });
    }
  });
  res.status(202).json({ jobId: job.id, width: W, height: H, duration: total });
});

videoRouter.get('/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j || j.userId !== req.user!.id) throw notFound('Job not found');
  res.json({ job: { id: j.id, status: j.status, progress: j.progress, error: j.error, result: j.result } });
});

videoRouter.post('/transcribe', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid(), language: z.enum(['ar', 'en', 'auto']).default('auto') }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  if (f.kind !== 'video' && f.kind !== 'audio') throw badRequest('Please choose a video or audio file');
  const audio = await extractAudio(f.storage_path);
  try {
    const srt = await runAiOperation(req, res, { tool: 'video', action: 'transcribe' }, (signal) =>
      transcribe(fs.readFileSync(audio), 'audio.mp3', b.language === 'auto' ? undefined : b.language, signal),
    );
    res.json({ srt });
  } finally {
    fs.rmSync(audio, { force: true });
  }
});

videoRouter.post('/translate-subtitles', async (req, res) => {
  const b = parse(z.object({ srt: z.string().min(10).max(300_000), target: z.enum(['ar', 'en']) }), req.body);
  const srt = await runAiOperation(req, res, { tool: 'video', action: 'translate-subtitles' }, (signal) =>
    generateText({
      system: `You translate SRT subtitle files. Translate the subtitle text into ${b.target === 'ar' ? 'Modern Standard Arabic' : 'English'}. Keep every cue number and timestamp exactly unchanged, keep line breaks within cues reasonable (max ~42 chars per line). Output only the SRT content, nothing else.`,
      messages: [{ role: 'user', content: b.srt }],
      signal,
      effort: 'low',
    }),
  );
  res.json({ srt: srt.replace(/^```\w*\n?|```$/g, '').trim() + '\n' });
});

videoRouter.post('/tts', async (req, res) => {
  const b = parse(z.object({ text: z.string().trim().min(1).max(4000), voice: z.enum(VOICES).default('alloy') }), req.body);
  const lang = /[\u0600-\u06FF]/.test(b.text) ? 'ar' : 'en';
  const speech = await runAiOperation(req, res, { tool: 'video', action: 'tts' }, (signal) => textToSpeech(b.text, b.voice, signal, lang));
  res.json({ file: publicFile(storeBuffer(req.user!.id, speech.buf, `voice-over.${speech.ext}`, speech.mime, 'audio')) });
});

const SCRIPT_SCHEMA = S.obj({
  title: S.str(),
  hook: S.str(),
  scenes: S.arr(S.obj({ seconds: S.num(), visual: S.str(), voiceover: S.str(), onScreenText: S.str() })),
  caption: S.str(),
  hashtags: S.arr(S.str()),
  musicMood: S.str(),
  srt: S.str('SRT subtitles for the voice-over, timed to the scenes'),
});

videoRouter.post('/script', async (req, res) => {
  const b = parse(
    z.object({
      topic: z.string().trim().min(3).max(3000),
      platform: z.enum(['tiktok', 'instagram', 'youtube-shorts', 'youtube']).default('tiktok'),
      seconds: z.number().int().min(10).max(600).default(30),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const script = await runAiOperation(req, res, { tool: 'video', action: 'script' }, (signal) =>
    generateJSON({
      system: `You are a viral short-form video producer. Write a ${b.seconds}-second ${b.platform} video plan with a strong 2-second hook, clear scenes, voice-over lines and on-screen text, plus caption and hashtags. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: b.topic }],
      schema: SCRIPT_SCHEMA,
      signal,
      effort: 'low',
    }),
  );
  res.json({ script });
});

videoRouter.post('/generate', async (req, res) => {
  const b = parse(z.object({ prompt: z.string().trim().min(5).max(2000), aspect: z.enum(['16:9', '9:16', '1:1']).default('16:9') }), req.body);
  const urls = await runAiOperation(req, res, { tool: 'video', action: 'generate' }, (signal) =>
    runReplicate(config.replicate.videoModel, { prompt: b.prompt, aspect_ratio: b.aspect }, signal),
  );
  const url = urls.find((u) => u.startsWith('https://'));
  if (!url) throw new HttpError(502, 'REPLICATE_EMPTY', 'The video provider returned no video');
  const r = await fetch(url);
  const buf = Buffer.from(await r.arrayBuffer());
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'ai-video.mp4', 'video/mp4', 'video')) });
});

videoRouter.post('/remove-bg', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid() }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  if (f.kind !== 'video') throw badRequest('Please choose a video');
  if (f.size > 40 * 1024 * 1024) throw badRequest('Background removal supports videos up to 40MB');
  const dataUri = `data:${f.mime};base64,${fs.readFileSync(f.storage_path).toString('base64')}`;
  const urls = await runAiOperation(req, res, { tool: 'video', action: 'remove-bg' }, (signal) =>
    runReplicate(config.replicate.videoBgModel, { input_video: dataUri, video: dataUri }, signal, { feature: 'Video background removal', envName: 'REPLICATE_VIDEO_BG_MODEL' }),
  );
  const url = urls.find((u) => u.startsWith('https://'));
  if (!url) throw new HttpError(502, 'REPLICATE_EMPTY', 'The provider returned no video');
  const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'no-background.mp4', 'video/mp4', 'video')) });
});

/** Extract a still frame as a thumbnail (non-AI). */
videoRouter.post('/thumbnail', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid(), at: z.number().min(0).default(1) }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  const out = tmpFile('.jpg');
  await runFfmpeg(['-ss', String(b.at), '-i', f.storage_path, '-frames:v', '1', '-q:v', '3', out], { timeoutMs: 60_000 });
  const row = storePath(req.user!.id, out, 'thumbnail.jpg', 'image/jpeg', 'image');
  res.json({ file: publicFile(row) });
});
