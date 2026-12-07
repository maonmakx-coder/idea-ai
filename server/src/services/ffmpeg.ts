import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError, NotConfiguredError } from '../errors.js';

export function requireFfmpeg() {
  if (!config.tools.ffmpeg) throw new NotConfiguredError('Video processing', 'install ffmpeg on the server (or set FFMPEG_PATH)');
}

const ffprobeBin = () => (config.tools.ffmpegPath === 'ffmpeg' ? 'ffprobe' : config.tools.ffmpegPath.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1'));

export interface Probe {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hasVideo: boolean;
}

export function probe(file: string): Promise<Probe> {
  requireFfmpeg();
  return new Promise((resolve, reject) => {
    execFile(
      ffprobeBin(),
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file],
      { timeout: 30_000 },
      (err, stdout) => {
        if (err) return reject(new HttpError(400, 'BAD_MEDIA', 'Could not read this media file'));
        const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type: string; width?: number; height?: number }[] };
        const v = j.streams?.find((s) => s.codec_type === 'video');
        resolve({
          duration: Number(j.format?.duration ?? 0),
          width: v?.width ?? 0,
          height: v?.height ?? 0,
          hasAudio: Boolean(j.streams?.some((s) => s.codec_type === 'audio')),
          hasVideo: Boolean(v),
        });
      },
    );
  });
}

export function runFfmpeg(args: string[], opts: { totalSeconds?: number; onProgress?: (p: number) => void; signal?: AbortSignal; timeoutMs?: number } = {}) {
  requireFfmpeg();
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(config.tools.ffmpegPath, ['-hide_banner', '-y', '-progress', 'pipe:1', '-nostats', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => proc.kill('SIGKILL'), opts.timeoutMs ?? 30 * 60_000);
    opts.signal?.addEventListener('abort', () => proc.kill('SIGKILL'));
    proc.stdout.on('data', (d: Buffer) => {
      const m = /out_time_ms=(\d+)/.exec(d.toString());
      if (m && opts.totalSeconds && opts.onProgress) {
        opts.onProgress(Math.min(0.99, Number(m[1]) / 1e6 / opts.totalSeconds));
      }
    });
    proc.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      reject(new HttpError(500, 'FFMPEG_FAILED', `Video processing failed: ${stderr.split('\n').filter(Boolean).slice(-3).join(' | ')}`));
    });
    proc.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

export const tmpFile = (ext: string) => path.join(os.tmpdir(), `idea-${crypto.randomUUID()}${ext}`);

export async function extractAudio(input: string): Promise<string> {
  const out = tmpFile('.mp3');
  await runFfmpeg(['-i', input, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', out], { timeoutMs: 10 * 60_000 });
  if (fs.statSync(out).size > 25 * 1024 * 1024) {
    fs.rmSync(out, { force: true });
    throw new HttpError(400, 'TOO_LONG', 'Audio is too long to transcribe in one request (limit ≈ 70 minutes)');
  }
  return out;
}

export interface ClipSpec {
  path: string;
  start: number;
  end: number;
  probe: Probe;
}

export interface ExportSpec {
  clips: ClipSpec[];
  width: number;
  height: number;
  fit: 'crop' | 'pad';
  transition: 'none' | 'fade' | 'fadeblack' | 'wipeleft' | 'slideleft' | 'circleopen' | 'dissolve';
  transitionDuration: number;
  effect: 'none' | 'grayscale' | 'sepia' | 'vivid' | 'cinematic' | 'blur';
  fadeInOut: boolean;
  muteOriginal: boolean;
  originalVolume: number;
  music?: { path: string; volume: number };
  voiceover?: { path: string; volume: number };
  subtitlesFile?: string;
  subtitleStyle: { fontSize: number; color: string; position: 'bottom' | 'top' | 'middle'; font: string };
}

const EFFECTS: Record<ExportSpec['effect'], string> = {
  none: '',
  grayscale: 'hue=s=0',
  sepia: 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131',
  vivid: 'eq=saturation=1.45:contrast=1.08',
  cinematic: 'eq=contrast=1.12:saturation=0.85:gamma=0.95,vignette=PI/5',
  blur: 'boxblur=4:1',
};

const assColor = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const h = m ? m[1] : 'ffffff';
  return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
};

/** Builds the ffmpeg argument list for a full timeline export. */
export function buildExportArgs(spec: ExportSpec, output: string) {
  const args: string[] = [];
  const filters: string[] = [];
  const { width: W, height: H } = spec;
  const durs = spec.clips.map((c) => Math.max(0.1, c.end - c.start));

  spec.clips.forEach((c, i) => {
    args.push('-ss', c.start.toFixed(3), '-t', durs[i].toFixed(3), '-i', c.path);
    const scale =
      spec.fit === 'crop'
        ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
        : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
    filters.push(`[${i}:v]setpts=PTS-STARTPTS,${scale},fps=30,format=yuv420p,setsar=1[v${i}]`);
    if (c.probe.hasAudio) {
      filters.push(`[${i}:a]asetpts=PTS-STARTPTS,aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    } else {
      filters.push(`aevalsrc=0|0:channel_layout=stereo:sample_rate=44100:d=${durs[i].toFixed(3)},aformat=sample_fmts=fltp[a${i}]`);
    }
  });

  let total = durs.reduce((a, b) => a + b, 0);
  const n = spec.clips.length;
  if (n === 1) {
    filters.push(`[v0]null[vc]`, `[a0]anull[ac]`);
  } else if (spec.transition === 'none') {
    filters.push(`${spec.clips.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[vc][ac]`);
  } else {
    const td = Math.min(spec.transitionDuration, ...durs.map((d) => d / 2));
    let offset = 0;
    let vPrev = 'v0';
    let aPrev = 'a0';
    for (let i = 1; i < n; i++) {
      offset += durs[i - 1] - td;
      const vOut = i === n - 1 ? 'vc' : `vx${i}`;
      const aOut = i === n - 1 ? 'ac' : `ax${i}`;
      filters.push(`[${vPrev}][v${i}]xfade=transition=${spec.transition}:duration=${td.toFixed(3)}:offset=${offset.toFixed(3)}[${vOut}]`);
      filters.push(`[${aPrev}][a${i}]acrossfade=d=${td.toFixed(3)}[${aOut}]`);
      vPrev = vOut;
      aPrev = aOut;
    }
    total -= td * (n - 1);
  }

  // Video post-processing chain.
  const post: string[] = [];
  if (EFFECTS[spec.effect]) post.push(EFFECTS[spec.effect]);
  if (spec.fadeInOut && total > 2) post.push(`fade=t=in:st=0:d=0.6`, `fade=t=out:st=${(total - 0.6).toFixed(3)}:d=0.6`);
  if (spec.subtitlesFile) {
    const s = spec.subtitleStyle;
    const align = s.position === 'top' ? 8 : s.position === 'middle' ? 5 : 2;
    const style = `FontName=${s.font.replace(/[^\w ]/g, '')},FontSize=${Math.round(s.fontSize)},PrimaryColour=${assColor(s.color)},OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=1,Alignment=${align},MarginV=${Math.round(H * 0.06)}`;
    const escaped = spec.subtitlesFile.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    post.push(`subtitles='${escaped}':original_size=${W}x${H}:force_style='${style}'`);
  }
  filters.push(`[vc]${post.length ? post.join(',') : 'null'}[vout]`);

  // Audio mixing.
  let inputIdx = n;
  const mixInputs = [`[orig]`];
  filters.push(`[ac]volume=${spec.muteOriginal ? 0 : spec.originalVolume.toFixed(2)}[orig]`);
  if (spec.music) {
    args.push('-stream_loop', '-1', '-i', spec.music.path);
    filters.push(`[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${spec.music.volume.toFixed(2)},atrim=0:${total.toFixed(3)}[mus]`);
    mixInputs.push('[mus]');
    inputIdx++;
  }
  if (spec.voiceover) {
    args.push('-i', spec.voiceover.path);
    filters.push(`[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${spec.voiceover.volume.toFixed(2)}[vo]`);
    mixInputs.push('[vo]');
    inputIdx++;
  }
  if (mixInputs.length > 1) {
    filters.push(`${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0[aout]`);
  } else {
    filters.push(`[orig]anull[aout]`);
  }

  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-t', total.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart',
    output,
  );
  return { args, total };
}

/** In-memory job registry for long-running exports (per process). */
export interface Job {
  id: string;
  userId: string;
  status: 'queued' | 'running' | 'done' | 'error';
  progress: number;
  error?: string;
  result?: unknown;
  createdAt: number;
}
export const jobs = new Map<string, Job>();
let running = 0;
const queue: (() => void)[] = [];
const MAX_CONCURRENT = Math.max(1, Math.floor(os.cpus().length / 2));

export function startJob(userId: string, work: (job: Job) => Promise<unknown>): Job {
  const job: Job = { id: crypto.randomUUID(), userId, status: 'queued', progress: 0, createdAt: Date.now() };
  jobs.set(job.id, job);
  const run = async () => {
    running++;
    job.status = 'running';
    try {
      job.result = await work(job);
      job.progress = 1;
      job.status = 'done';
    } catch (e) {
      job.status = 'error';
      job.error = (e as Error).message;
    } finally {
      running--;
      queue.shift()?.();
    }
  };
  if (running < MAX_CONCURRENT) void run();
  else queue.push(() => void run());
  // Garbage-collect old jobs.
  for (const [id, j] of jobs) if (Date.now() - j.createdAt > 6 * 3600_000) jobs.delete(id);
  return job;
}
