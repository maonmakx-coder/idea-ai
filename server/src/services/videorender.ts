import fs from 'node:fs';
import { runFfmpeg } from './ffmpeg.js';

/**
 * ffmpeg assembly for the AI video generator: camera motion on still images, normalised AI clips,
 * cross-fade transitions, a narration track with one slot per scene, ducked background music and
 * burned-in subtitles (libass handles Arabic shaping and right-to-left text).
 */

export const FPS = 25;
export const CAMERAS = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'static'] as const;
export const TRANSITIONS = ['fade', 'dissolve', 'fadeblack', 'wipeleft', 'slideleft', 'circleopen', 'none'] as const;
export type Camera = (typeof CAMERAS)[number];
export type Transition = (typeof TRANSITIONS)[number];

/** Overlap used by a cross-fade; "none" is a hard cut (one frame). */
export const transitionFrames = (t: Transition) => (t === 'none' ? 1 : Math.round(0.6 * FPS));
/** Silence before each scene's narration starts. */
export const VOICE_LEAD = 0.25;

export function outputSize(aspect: string, resolution: number) {
  const short = resolution >= 1080 ? 1080 : 720;
  const long = Math.round((short * 16) / 9 / 2) * 2;
  if (aspect === '9:16') return { W: short, H: long };
  if (aspect === '1:1') return { W: short, H: short };
  return { W: long, H: short };
}

export interface Segment {
  kind: 'image' | 'clip';
  path: string;
  /** Length in frames, including the overlap with the next segment. */
  frames: number;
  camera: Camera;
  /** Transition into the next segment. */
  transition: Transition;
  /** Overlap with the next segment in frames (0 for the very last segment of the video). */
  transFrames: number;
}

/** zoompan expressions for a camera move over `frames` frames (smoothstep easing). */
function motion(camera: Camera, frames: number) {
  const n = Math.max(1, frames - 1);
  const e = `(on/${n})`;
  const s = `(${e}*${e}*(3-2*${e}))`;
  const cx = 'iw/2-iw/zoom/2';
  const cy = 'ih/2-ih/zoom/2';
  switch (camera) {
    case 'zoom-in':
      return `z='1+0.16*${s}':x='${cx}':y='${cy}'`;
    case 'zoom-out':
      return `z='1.16-0.16*${s}':x='${cx}':y='${cy}'`;
    case 'pan-right':
      return `z='1.14':x='(iw-iw/zoom)*${s}':y='${cy}'`;
    case 'pan-left':
      return `z='1.14':x='(iw-iw/zoom)*(1-${s})':y='${cy}'`;
    case 'pan-up':
      return `z='1.14':x='${cx}':y='(ih-ih/zoom)*(1-${s})'`;
    case 'pan-down':
      return `z='1.14':x='${cx}':y='(ih-ih/zoom)*${s}'`;
    default:
      return `z='1':x='0':y='0'`;
  }
}

/** Pre-scale factor: zoompan works on integer pixels, so a larger source removes visible jitter. */
const upscale = (W: number, H: number) => Math.min(4, Math.max(2, Math.round(Math.sqrt(8.3e6 / (W * H)))));

function prepare(seg: Segment, idx: number, W: number, H: number) {
  if (seg.kind === 'image') {
    const k = upscale(W, H);
    return `[${idx}:v]scale=${W * k}:${H * k}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W * k}:${H * k},zoompan=${motion(seg.camera, seg.frames)}:d=${seg.frames}:s=${W}x${H}:fps=${FPS},setsar=1,format=yuv420p[s${idx}]`;
  }
  const pad = (seg.frames / FPS + 1).toFixed(2);
  return `[${idx}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${FPS},setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=${pad},trim=end_frame=${seg.frames},setpts=PTS-STARTPTS[s${idx}]`;
}

const xfadeName = (t: Transition) => (t === 'none' ? 'fade' : t);

/** Cross-fade chain over already-prepared labels. Returns the filters and the chain length in frames. */
function chain(labels: string[], parts: { frames: number; transFrames: number; transition: Transition }[], out: string) {
  if (labels.length === 1) return { filters: [`[${labels[0]}]null[${out}]`], frames: parts[0].frames };
  const filters: string[] = [];
  let prev = labels[0];
  let offsetFrames = 0;
  for (let i = 1; i < labels.length; i++) {
    const p = parts[i - 1];
    offsetFrames += p.frames - p.transFrames;
    const label = i === labels.length - 1 ? out : `x${i}`;
    filters.push(
      `[${prev}][${labels[i]}]xfade=transition=${xfadeName(p.transition)}:duration=${(p.transFrames / FPS).toFixed(3)}:offset=${(offsetFrames / FPS).toFixed(3)}[${label}]`,
    );
    prev = label;
  }
  const last = parts[parts.length - 1];
  return { filters, frames: offsetFrames + last.frames };
}

/** Renders a run of consecutive scenes to one silent intermediate file (high quality). */
export async function renderChunk(
  segs: Segment[],
  W: number,
  H: number,
  out: string,
  o: { signal?: AbortSignal; onProgress?: (p: number) => void } = {},
) {
  const args: string[] = [];
  for (const s of segs) args.push('-i', s.path);
  const preps = segs.map((s, i) => prepare(s, i, W, H));
  const { filters, frames } = chain(segs.map((_, i) => `s${i}`), segs, 'vout');
  args.push(
    '-filter_complex', [...preps, ...filters].join(';'),
    '-map', '[vout]', '-an',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    out,
  );
  await runFfmpeg(args, { totalSeconds: frames / FPS, onProgress: o.onProgress, signal: o.signal, timeoutMs: 60 * 60_000 });
  return frames;
}

/** Narration track: each scene's voice-over placed in its own slot, so speech always lines up with its picture. */
export async function buildNarration(slots: { voicePath?: string; seconds: number }[], out: string, signal?: AbortSignal) {
  const args: string[] = [];
  const filters: string[] = [];
  let input = 0;
  slots.forEach((s, i) => {
    const len = Math.max(0.04, s.seconds).toFixed(3);
    if (s.voicePath) {
      args.push('-i', s.voicePath);
      filters.push(`[${input++}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,adelay=${Math.round(VOICE_LEAD * 1000)}:all=1,apad,atrim=0:${len}[n${i}]`);
    } else {
      filters.push(`anullsrc=r=48000:cl=mono,atrim=0:${len}[n${i}]`);
    }
  });
  filters.push(`${slots.map((_, i) => `[n${i}]`).join('')}concat=n=${slots.length}:v=0:a=1[out]`);
  if (!input) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono');
  args.push('-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', out);
  await runFfmpeg(args, { signal, timeoutMs: 20 * 60_000 });
}

export interface ChunkFile {
  path: string;
  frames: number;
  /** Transition into the next chunk and its overlap (the last scene's transition). */
  transition: Transition;
  transFrames: number;
}

const filterPath = (p: string) => p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

/** Joins the chunks, adds fades, subtitles, narration and ducked music, and encodes the final MP4. */
export async function finalMix(o: {
  chunks: ChunkFile[];
  totalFrames: number;
  narration?: string;
  music?: { path: string; volume: number };
  assPath?: string;
  out: string;
  signal?: AbortSignal;
  onProgress?: (p: number) => void;
}) {
  const total = o.totalFrames / FPS;
  const args: string[] = [];
  for (const c of o.chunks) args.push('-i', c.path);
  let idx = o.chunks.length;
  const filters: string[] = [];
  const { filters: joins } = chain(o.chunks.map((_, i) => `${i}:v`), o.chunks, 'vc');
  filters.push(...joins);
  const post = [`fade=t=in:st=0:d=0.4`, `fade=t=out:st=${Math.max(0, total - 0.8).toFixed(3)}:d=0.8`];
  if (o.assPath) post.push(`ass='${filterPath(o.assPath)}'`);
  filters.push(`[vc]${post.join(',')}[vout]`);

  let narr: number | null = null;
  let mus: number | null = null;
  if (o.narration) {
    args.push('-i', o.narration);
    narr = idx++;
  }
  if (o.music) {
    args.push('-stream_loop', '-1', '-i', o.music.path);
    mus = idx++;
  }
  const stereo = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  if (narr !== null && mus !== null) {
    filters.push(`[${narr}:a]${stereo},asplit=2[nar][side]`);
    filters.push(`[${mus}:a]${stereo},volume=${o.music!.volume.toFixed(2)}[mus]`);
    filters.push(`[mus][side]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=450[duck]`);
    filters.push(`[nar][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mix]`);
  } else if (narr !== null) {
    filters.push(`[${narr}:a]${stereo}[mix]`);
  } else if (mus !== null) {
    filters.push(`[${mus}:a]${stereo},volume=${o.music!.volume.toFixed(2)}[mix]`);
  } else {
    filters.push(`anullsrc=r=48000:cl=stereo[mix]`);
  }
  filters.push(`[mix]apad,atrim=0:${total.toFixed(3)},afade=t=out:st=${Math.max(0, total - 1).toFixed(3)}:d=1[aout]`);
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-t', total.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-r', String(FPS),
    '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart',
    o.out,
  );
  await runFfmpeg(args, { totalSeconds: total, onProgress: o.onProgress, signal: o.signal, timeoutMs: 60 * 60_000 });
}

// ---------------- subtitles ----------------

export interface Cue {
  start: number;
  end: number;
  text: string;
}

/** Splits narration into readable subtitle lines (sentence boundaries first, then length). */
export function splitCaption(text: string, maxChars: number) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const parts: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length > maxChars && cur) {
      parts.push(cur);
      cur = w;
    } else cur = next;
    if (/[.!?؟…:;]$/.test(w) && cur.length >= maxChars * 0.45) {
      parts.push(cur);
      cur = '';
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Times each line within [start, start + seconds] in proportion to its length. */
export function timeCues(text: string, start: number, seconds: number, maxChars: number): Cue[] {
  const lines = splitCaption(text, maxChars);
  const total = lines.reduce((a, l) => a + l.length, 0) || 1;
  const cues: Cue[] = [];
  let t = start;
  for (const l of lines) {
    const d = (seconds * l.length) / total;
    cues.push({ start: t, end: t + d, text: l });
    t += d;
  }
  return cues;
}

const ts = (s: number, sep: string) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};

export const toSrt = (cues: Cue[]) => cues.map((c, i) => `${i + 1}\n${ts(c.start, ',')} --> ${ts(c.end, ',')}\n${c.text}\n`).join('\n');
export const toVtt = (cues: Cue[]) => `WEBVTT\n\n${cues.map((c) => `${ts(c.start, '.')} --> ${ts(c.end, '.')}\n${c.text}\n`).join('\n')}`;

const assTime = (s: number) => {
  const cs = Math.max(0, Math.round(s * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const sec = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const assText = (t: string) => t.replace(/\\/g, '/').replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');

/** ASS file with a subtitle style (bottom) and a title style (top, fading) sized for the frame. */
export function toAss(o: { W: number; H: number; cues: Cue[]; titles: Cue[]; lang: string }) {
  const base = Math.min(o.W, o.H);
  const font = o.lang === 'ar' ? 'Noto Sans Arabic' : 'Noto Sans';
  const sub = Math.round(base * 0.056);
  const title = Math.round(base * 0.082);
  const margin = Math.round(base * 0.07);
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${o.W}`,
    `PlayResY: ${o.H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Sub,${font},${sub},&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,${(sub / 16).toFixed(1)},${(sub / 30).toFixed(1)},2,${margin},${margin},${margin},1`,
    `Style: Title,${font},${title},&H00FFFFFF,&H00FFFFFF,&H00101010,&H80000000,1,0,0,0,100,100,0,0,1,${(title / 18).toFixed(1)},${(title / 24).toFixed(1)},8,${margin},${margin},${Math.round(margin * 1.2)},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...o.titles.map((c) => `Dialogue: 1,${assTime(c.start)},${assTime(c.end)},Title,,0,0,0,,{\\fad(350,350)}${assText(c.text)}`),
    ...o.cues.map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Sub,,0,0,0,,${assText(c.text)}`),
    '',
  ].join('\n');
}

export const writeText = (p: string, text: string) => fs.writeFileSync(p, text, 'utf8');
