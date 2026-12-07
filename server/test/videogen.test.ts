process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = '';
process.env.FREE_OPS_PER_WINDOW = '100';
process.env.DATA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'idea-video-'));

// The AI video generator end to end: scripted Claude planner, image, speech, Realtime voice and
// Replicate video models are all mocked locally; ffmpeg renders real MP4 files that are checked with ffprobe.
const { startMockProviders } = await import('./support/mock-providers.js');
const { mockVideoPlan } = await import('./support/fixtures.js');

const sysText = (s: unknown): string =>
  typeof s === 'string' ? s : Array.isArray(s) ? s.map((b: { text?: string }) => b.text ?? '').join('\n') : '';
const mock = await startMockProviders({
  imageDelayMs: 5,
  claude: (req) => {
    const r = req as typeof req & { output_config?: { format?: unknown } };
    const sys = sysText(r.system);
    if (r.output_config?.format && sys.includes('film director')) return [{ type: 'text', text: JSON.stringify(mockVideoPlan(sys)) }];
    return [{ type: 'text', text: 'Mock reply.' }];
  },
});
process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_BASE_URL = `${mock.url}/v1`;
process.env.OPENAI_REALTIME_URL = `${mock.url.replace(/^http/, 'ws')}/v1/realtime`;
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ANTHROPIC_AUTH_TOKEN = '';
process.env.ANTHROPIC_BASE_URL = mock.url;
process.env.REPLICATE_API_TOKEN = 'r8_test_token';
process.env.REPLICATE_VIDEO_MODEL = 'mock-owner/mock-video';
process.env.REPLICATE_API_BASE = mock.url;
process.env.REPLICATE_POLL_MS = '40';
// Pinned so the test does not change on 2027-01-06, when the default moves to the Realtime model.
process.env.OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { db } = await import('../src/db.js');
const { synthesizeSpeech } = await import('../src/ai/tts.js');
const { recoverInterruptedJobs } = await import('../src/services/videogen.js');
const { makePng } = await import('./support/mock-providers.js');

const server = createApp().listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-video-out-'));
after(async () => {
  server.close();
  await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

let cookie = '';
const h = () => ({ 'Content-Type': 'application/json', Cookie: cookie });
const get = async (p: string) => (await fetch(`${base}${p}`, { headers: h() })).json();
const send = (method: string, p: string, body: unknown = {}) => fetch(`${base}${p}`, { method, headers: h(), body: JSON.stringify(body) });
const used = async () => (await get('/api/account/usage')).usage.used as number;
const callsTo = (re: RegExp) => mock.calls.filter((c) => re.test(c.path)).length;

async function waitJob(id: string, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  const seen = new Set<string>();
  let progress = 0;
  for (;;) {
    const { job } = await get(`/api/videogen/jobs/${id}`);
    seen.add(job.stage);
    assert.ok(job.progress >= progress - 1e-9, `progress never goes backwards (${progress} → ${job.progress})`);
    progress = job.progress;
    if (!['queued', 'running'].includes(job.status)) return { job, stages: [...seen] };
    if (Date.now() > until) throw new Error(`job ${id} still ${job.status}/${job.stage} after ${timeoutMs} ms`);
    // Gentle polling: the API allows 300 requests a minute per client.
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function download(fileId: string, name: string) {
  const res = await fetch(`${base}/api/files/${fileId}?download=1`, { headers: h() });
  assert.equal(res.status, 200);
  const out = path.join(tmp, name);
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  return { out, res };
}

function ffprobe(file: string) {
  const j = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate', '-of', 'json', file]).toString(),
  ) as { format: { duration: string }; streams: { codec_type: string; codec_name: string; width?: number; height?: number; r_frame_rate?: string; sample_rate?: string }[] };
  const v = j.streams.find((s) => s.codec_type === 'video');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  return { duration: Number(j.format.duration), video: v, audio: a };
}

/** Mean loudness of a file's audio track (dB); a silent track is around -91 dB. */
function meanVolume(file: string) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/mean_volume: (-?[\d.]+) dB/.exec(r.stderr)?.[1] ?? -100);
}

test('setup user', async () => {
  const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Video', email: 'video@t.dev', password: 'password123' }) });
  assert.equal(reg.status, 201);
  cookie = reg.headers.get('set-cookie')!.split(';')[0];
});

test('capabilities report both engines honestly', async () => {
  const c = await get('/api/videogen/capabilities');
  assert.equal(c.engines.motion.available, true);
  assert.equal(c.engines.clips.available, true);
  assert.deepEqual(c.engines.clips.clipSeconds, [5, 10]);
  assert.equal(c.engines.clips.imageToVideo, true);
  assert.equal(c.maxSeconds, 600);
  assert.equal(c.planner, true);
  const st = await (await fetch(`${base}/api/status`)).json();
  assert.equal(st.ai.videoMotion, true);
  assert.equal(st.ai.videoMaxSeconds, 600);
});

let projectId = '';
let firstVideo = { fileId: '', seconds: 0 };

test('plan: a brief becomes an editable storyboard (1 operation)', async () => {
  const before = await used();
  const res = await send('POST', '/api/videogen/plan', { prompt: 'فيديو قصير عن أسد شاب في السافانا', seconds: 20, settings: { engine: 'motion', lang: 'ar' } });
  assert.equal(res.status, 200);
  const v = await res.json();
  projectId = v.project.id;
  const d = v.project.data;
  assert.equal(d.kind, 'ai-video');
  assert.equal(d.title, 'رحلة الأسد');
  assert.equal(d.scenes.length, 5);
  assert.ok(d.scenes.every((s: { narration: string; visual: string; id: string }) => s.narration && s.visual && s.id));
  assert.equal(new Set(d.scenes.map((s: { id: string }) => s.id)).size, 5);
  assert.equal(d.settings.voice.voice, 'onyx');
  assert.ok(v.estimate >= 18 && v.estimate <= 24, `estimate ${v.estimate}`);
  assert.equal(await used(), before + 1);
});

test('render (images + camera motion): a real MP4 with voice-over, subtitles and transitions', async () => {
  const before = await used();
  const imgs = callsTo(/^\/v1\/images\/generations/);
  const speech = callsTo(/^\/v1\/audio\/speech/);
  const res = await send('POST', `/api/videogen/projects/${projectId}/render`);
  assert.equal(res.status, 202);
  const { job } = await res.json();
  assert.ok(['queued', 'running'].includes(job.status));
  // The storyboard cannot change while it renders.
  assert.equal((await send('PUT', `/api/videogen/projects/${projectId}`, { title: 'x' })).status, 409);
  const { job: done, stages } = await waitJob(job.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.ok(stages.includes('render') || stages.includes('final') || stages.includes('assets'), stages.join(','));
  assert.equal(done.progress, 1);
  assert.deepEqual(done.detail.images, [5, 5]);
  assert.deepEqual(done.detail.voice, [5, 5]);
  assert.equal(done.charged, true);
  assert.equal(callsTo(/^\/v1\/images\/generations/) - imgs, 5);
  assert.equal(callsTo(/^\/v1\/audio\/speech/) - speech, 5);
  assert.equal(await used(), before + 1);

  const r = done.result;
  const { out, res: dl } = await download(r.fileId, 'first.mp4');
  assert.equal(dl.headers.get('content-type'), 'video/mp4');
  assert.match(dl.headers.get('content-disposition') ?? '', /attachment/);
  const p = ffprobe(out);
  assert.equal(p.video?.codec_name, 'h264');
  assert.equal(p.video?.width, 1280);
  assert.equal(p.video?.height, 720);
  assert.equal(p.video?.r_frame_rate, '25/1');
  assert.equal(p.audio?.codec_name, 'aac');
  assert.ok(Math.abs(p.duration - r.seconds) < 0.15, `reported ${r.seconds}s, file ${p.duration}s`);
  assert.ok(r.seconds >= 15 && r.seconds <= 26, `duration ${r.seconds}`);
  assert.ok(meanVolume(out) > -60, 'the narration is audible');
  firstVideo = { fileId: r.fileId, seconds: r.seconds };

  const srt = await (await fetch(`${base}/api/files/${r.srtFileId}`, { headers: h() })).text();
  assert.match(srt, /^1\r?\n00:00:00,\d{3} --> 00:00:0\d,\d{3}/);
  assert.match(srt, /المشهد 1 /);
  assert.match(srt, /المشهد 5 /);
  const vtt = await (await fetch(`${base}/api/files/${r.vttFileId}`, { headers: h() })).text();
  assert.match(vtt, /^WEBVTT/);

  // The finished video is in the gallery and the project points at it.
  const g = await get('/api/gallery?kind=video');
  const item = g.items.find((m: { fileId?: string; file?: { id: string } }) => (m.fileId ?? m.file?.id) === r.fileId);
  assert.ok(item, 'video saved to the gallery');
  const pv = await get(`/api/videogen/projects/${projectId}`);
  assert.equal(pv.project.data.output.fileId, r.fileId);
  assert.equal(pv.scenes.length, 5);
  assert.ok(pv.scenes.every((s: { image: string | null; voice: boolean }) => s.image && s.voice));
  assert.ok(pv.project.thumbnail?.startsWith('/api/files/'));
});

test('re-render with no changes reuses every asset and is free', async () => {
  const before = await used();
  const imgs = callsTo(/^\/v1\/images\/generations/);
  const speech = callsTo(/^\/v1\/audio\/speech/);
  const { job } = await (await send('POST', `/api/videogen/projects/${projectId}/render`)).json();
  const { job: done } = await waitJob(job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.charged, false);
  assert.equal(callsTo(/^\/v1\/images\/generations/), imgs);
  assert.equal(callsTo(/^\/v1\/audio\/speech/), speech);
  assert.equal(await used(), before);
  assert.ok(Math.abs(done.result.seconds - firstVideo.seconds) < 0.1);
});

test('editing one scene regenerates only that scene', async () => {
  const pv = await get(`/api/videogen/projects/${projectId}`);
  const scenes = pv.project.data.scenes.map((s: Record<string, unknown>, i: number) => ({
    id: s.id,
    narration: i === 1 ? 'الأسد يتوقف عند النهر ويشرب الماء البارد بهدوء.' : s.narration,
    visual: i === 3 ? 'A young lion drinking from a calm river at dawn, mist over the water' : s.visual,
    camera: s.camera,
    transition: s.transition,
    caption: s.caption,
    seconds: s.seconds,
  }));
  const put = await send('PUT', `/api/videogen/projects/${projectId}`, { scenes, title: 'رحلة الأسد ٢' });
  assert.equal(put.status, 200);
  const before = await used();
  const imgs = callsTo(/^\/v1\/images\/generations/);
  const speech = callsTo(/^\/v1\/audio\/speech/);
  const { job } = await (await send('POST', `/api/videogen/projects/${projectId}/render`)).json();
  const { job: done } = await waitJob(job.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.equal(callsTo(/^\/v1\/images\/generations/) - imgs, 1, 'one new picture');
  assert.equal(callsTo(/^\/v1\/audio\/speech/) - speech, 1, 'one new voice-over');
  assert.equal(await used(), before + 1);
  assert.equal((await get(`/api/videogen/projects/${projectId}`)).project.title, 'رحلة الأسد ٢');
});

test('settings edits only change what is sent; invalid input is refused', async () => {
  const r = await send('PUT', `/api/videogen/projects/${projectId}`, { settings: { style: 'anime' } });
  assert.equal(r.status, 200);
  const s = (await r.json()).project.data.settings;
  assert.equal(s.style, 'anime');
  assert.equal(s.lang, 'ar');
  assert.equal(s.voice.voice, 'onyx');
  assert.equal((await send('PUT', `/api/videogen/projects/${projectId}`, { settings: { style: 'cinematic' } })).status, 200);
  assert.equal((await send('POST', '/api/videogen/plan', { prompt: 'x', seconds: 20 })).status, 400);
  const tooLong = await send('POST', '/api/videogen/plan', { prompt: 'a very long film', seconds: 1200 });
  assert.equal(tooLong.status, 400);
  // 1080p needs a subscription.
  assert.equal((await send('PUT', `/api/videogen/projects/${projectId}`, { settings: { resolution: 1080 } })).status, 200);
  const hd = await send('POST', `/api/videogen/projects/${projectId}/render`);
  assert.equal(hd.status, 402);
  assert.equal((await hd.json()).error.code, 'PREMIUM_REQUIRED');
  assert.equal((await send('PUT', `/api/videogen/projects/${projectId}`, { settings: { resolution: 720 } })).status, 200);
  // Another user cannot read or render it.
  const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Other', email: 'other@t.dev', password: 'password123' }) });
  const other = reg.headers.get('set-cookie')!.split(';')[0];
  const peek = await fetch(`${base}/api/videogen/projects/${projectId}`, { headers: { Cookie: other } });
  assert.equal(peek.status, 404);
  const steal = await fetch(`${base}/api/videogen/projects/${projectId}/render`, { method: 'POST', headers: { Cookie: other, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(steal.status, 404);
});

test('the view lists what the next render would make; scene ids made in the browser are kept', async () => {
  const pv = await get(`/api/videogen/projects/${projectId}`);
  assert.deepEqual(pv.work, { images: [], voices: [], clips: [] }, 'everything is ready after the renders above');
  type S = { id: string; narration: string; visual: string; camera: string; transition: string; caption: string; seconds: number };
  const scenes: S[] = pv.project.data.scenes.map((s: S) => ({ id: s.id, narration: s.narration, visual: s.visual, camera: s.camera, transition: s.transition, caption: s.caption, seconds: s.seconds }));
  const first = scenes[0];
  const edited = [
    { ...first, narration: 'الأسد يستيقظ مع أول ضوء للشمس.' },
    ...scenes.slice(1),
    { id: 'browser-scene-1', narration: 'مشهد جديد أضيف من المتصفح.', visual: 'A lion cub playing in tall grass', camera: 'zoom-in', transition: 'fade', caption: '', seconds: 5 },
    { ...scenes[1] },
  ];
  const r = await send('PUT', `/api/videogen/projects/${projectId}`, { scenes: edited });
  assert.equal(r.status, 200);
  const v = await r.json();
  const ids: string[] = v.project.data.scenes.map((s: { id: string }) => s.id);
  assert.equal(ids.length, scenes.length + 2);
  assert.deepEqual(ids.slice(0, scenes.length), scenes.map((s) => s.id));
  assert.equal(ids[scenes.length], 'browser-scene-1', 'a new scene keeps the id the browser gave it');
  const copy = ids[scenes.length + 1];
  assert.ok(!ids.slice(0, -1).includes(copy), 'a repeated id becomes a new scene');
  assert.equal(v.project.data.scenes[scenes.length + 1].image, null, 'the copy does not share the picture file');
  assert.ok(v.project.data.scenes[1].image, 'the original keeps its picture');
  assert.deepEqual([...v.work.images].sort(), ['browser-scene-1', copy].sort());
  assert.deepEqual([...v.work.voices].sort(), [first.id, 'browser-scene-1', copy].sort());
  assert.deepEqual(v.work.clips, []);
  assert.equal((await send('PUT', `/api/videogen/projects/${projectId}`, { scenes: [{ ...first, id: 'bad id!' }] })).status, 400);
  // Back to the original storyboard: every picture and voice-over is reused again.
  const back = await (await send('PUT', `/api/videogen/projects/${projectId}`, { scenes })).json();
  assert.deepEqual(back.work, { images: [], voices: [], clips: [] });
});

test('AI videos are listed with their subtype (projects list and dashboard)', async () => {
  const list = await get('/api/projects?type=video');
  const p = list.projects.find((x: { id: string }) => x.id === projectId);
  assert.equal(p?.subtype, 'ai-video');
  const dash = await get('/api/account/dashboard');
  assert.equal(dash.projects.find((x: { id: string }) => x.id === projectId)?.subtype, 'ai-video');
});

test('your own images become scenes; with no AI work the render is free', async () => {
  const fd = new FormData();
  fd.append('files', new Blob([makePng(640, 360, 3)], { type: 'image/png' }), 'one.png');
  fd.append('files', new Blob([makePng(360, 640, 9)], { type: 'image/png' }), 'two.png');
  const up = await fetch(`${base}/api/files`, { method: 'POST', headers: { Cookie: cookie }, body: fd });
  assert.equal(up.status, 201);
  const ids = (await up.json()).files.map((f: { id: string }) => f.id);
  const before = await used();
  const m = await send('POST', '/api/videogen/manual', { title: 'صوري', seconds: 10, imageFileIds: ids, settings: { engine: 'motion', voice: { enabled: false } } });
  assert.equal(m.status, 200);
  const v = await m.json();
  assert.equal(v.project.data.scenes.length, 2);
  assert.equal(v.project.data.scenes[0].image.source, 'upload');
  const { job } = await (await send('POST', `/api/videogen/projects/${v.project.id}/render`)).json();
  const { job: done } = await waitJob(job.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.equal(done.charged, false);
  assert.equal(await used(), before);
  const { out } = await download(done.result.fileId, 'manual.mp4');
  const p = ffprobe(out);
  // Two 5-second scenes joined by a 0.6 s fade.
  assert.ok(Math.abs(p.duration - 9.4) < 0.15, `duration ${p.duration}`);
  // An image of someone else's cannot be used.
  const bad = await send('POST', '/api/videogen/manual', { imageFileIds: ['00000000-0000-4000-8000-000000000000'] });
  assert.equal(bad.status, 404);
});

test('a storyboard written by hand: an empty scene is refused for free, a voice-over text alone becomes the picture', async () => {
  const before = await used();
  const m = await send('POST', '/api/videogen/manual', { title: 'Mine', seconds: 10, settings: { engine: 'motion', voice: { enabled: false } } });
  assert.equal(m.status, 200);
  const v = await m.json();
  const id = v.project.id;
  assert.equal(v.project.data.scenes.length, 1);
  assert.equal(v.project.data.scenes[0].image, null);
  // Nothing to draw: refused before any operation is taken or any provider is called.
  const images0 = callsTo(/^\/v1\/images\//);
  const empty = await send('POST', `/api/videogen/projects/${id}/render`);
  assert.equal(empty.status, 400);
  assert.match((await empty.json()).error.message, /Scene 1 is empty/);
  assert.equal(await used(), before);
  assert.equal(callsTo(/^\/v1\/images\//), images0);

  // Only a voice-over text: that text is what the AI draws.
  const sid = v.project.data.scenes[0].id;
  const put = await send('PUT', `/api/videogen/projects/${id}`, { scenes: [{ id: sid, narration: 'A red lighthouse on a cliff at dawn', visual: '', seconds: 4 }] });
  assert.equal(put.status, 200);
  assert.deepEqual((await put.json()).work.images, [sid]);
  const { job } = await (await send('POST', `/api/videogen/projects/${id}/render`)).json();
  const { job: done } = await waitJob(job.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.equal(done.charged, true);
  assert.equal(await used(), before + 1);
  const drawn = mock.calls.filter((c) => /^\/v1\/images\/generations/.test(c.path)).pop()!.body as { prompt: string };
  assert.match(drawn.prompt, /A red lighthouse on a cliff at dawn/);

  // A picture description written later replaces it: the picture is made again.
  const again = await send('PUT', `/api/videogen/projects/${id}`, { scenes: [{ id: sid, narration: 'A red lighthouse on a cliff at dawn', visual: 'A lighthouse at night under the stars', seconds: 4 }] });
  assert.deepEqual((await again.json()).work.images, [sid]);
});

test('clips engine: generative clips from Replicate, with an honest fallback for a failed scene', async () => {
  const p = await send('POST', '/api/videogen/plan', { prompt: 'Three shots of a lion', seconds: 12, settings: { engine: 'clips', lang: 'en', voice: { enabled: false } } });
  assert.equal(p.status, 200);
  const v = await p.json();
  const id = v.project.id;
  assert.equal(v.project.data.settings.engine, 'clips');
  const n = v.project.data.scenes.length;
  assert.ok(n >= 2, `scenes ${n}`);
  mock.state.replicateFail = /^Scene 2:/;
  const before = await used();
  const preds = () => mock.calls.filter((c) => /\/v1\/models\/mock-owner\/mock-video\/predictions$/.test(c.path));
  const predBefore = preds().length;
  const { job } = await (await send('POST', `/api/videogen/projects/${id}/render`)).json();
  const { job: done } = await waitJob(job.id);
  mock.state.replicateFail = null;
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.equal(done.result.engine, 'clips');
  assert.equal(done.result.fallbacks, 1);
  assert.equal(await used(), before + 1);
  const sent = preds().slice(predBefore).map((c) => (c.body as { input: Record<string, unknown> }).input);
  assert.equal(sent.length, n);
  for (const input of sent) {
    assert.ok([5, 10].includes(input.duration as number), `duration ${input.duration}`);
    assert.equal(input.aspect_ratio, '16:9');
    assert.equal(input.resolution, '720p');
    assert.equal(input.generate_audio, false);
    assert.match(String(input.image), /^data:image\/jpeg;base64,/);
    assert.match(String(input.negative_prompt), /watermark/);
  }
  const pv = await get(`/api/videogen/projects/${id}`);
  assert.equal(pv.scenes.filter((s: { fallback: string | null }) => s.fallback === 'motion').length, 1);
  assert.equal(pv.scenes.filter((s: { clip: string | null }) => s.clip).length, n - 1);
  const { out } = await download(done.result.fileId, 'clips.mp4');
  const pr = ffprobe(out);
  assert.equal(pr.video?.width, 1280);
  assert.ok(Math.abs(pr.duration - done.result.seconds) < 0.15);
});

test('cancel stops the job and gives the operation back', async () => {
  const p = await send('POST', '/api/videogen/plan', { prompt: 'Two slow shots of a lion', seconds: 10, settings: { engine: 'clips', lang: 'en', voice: { enabled: false } } });
  const v = await p.json();
  mock.state.clipDelayMs = 60_000;
  const before = await used();
  const { job } = await (await send('POST', `/api/videogen/projects/${v.project.id}/render`)).json();
  // Wait until the clips are being generated.
  for (let i = 0; i < 100; i++) {
    const { job: j } = await get(`/api/videogen/jobs/${job.id}`);
    if (j.detail.clips[1] > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal((await get('/api/account/usage')).usage.pending, 1);
  const c = await send('POST', `/api/videogen/jobs/${job.id}/cancel`);
  assert.equal(c.status, 200);
  const { job: done } = await waitJob(job.id, 20_000);
  mock.state.clipDelayMs = 150;
  assert.equal(done.status, 'cancelled');
  assert.equal(done.charged, false);
  assert.equal(await used(), before);
  assert.equal((await get('/api/account/usage')).usage.pending, 0);
  // The cancelled prediction was cancelled on Replicate too.
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(mock.calls.some((c2) => /\/v1\/predictions\/[^/]+\/cancel$/.test(c2.path)));
});

test('create: plan and render in one go, one video at a time, one operation in total', async () => {
  const before = await used();
  const res = await send('POST', '/api/videogen/create', { prompt: 'A short ad for a coffee shop', seconds: 8, settings: { engine: 'motion', lang: 'en' } });
  assert.equal(res.status, 202);
  const v = await res.json();
  assert.equal(v.job.status === 'queued' || v.job.status === 'running', true);
  const busy = await send('POST', '/api/videogen/create', { prompt: 'Another video at the same time', seconds: 8, settings: { engine: 'motion', lang: 'en' } });
  assert.equal(busy.status, 409);
  const b = await busy.json();
  assert.equal(b.error.code, 'VIDEO_BUSY');
  assert.equal(b.error.jobId, v.job.id);
  const active = await get('/api/videogen/jobs/active');
  assert.equal(active.job.id, v.job.id);
  const { job: done, stages } = await waitJob(v.job.id);
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  assert.ok(stages.includes('planning') || stages.includes('assets') || stages.includes('render'));
  assert.equal(done.charged, true);
  assert.equal(await used(), before + 1);
  const pv = await get(`/api/videogen/projects/${v.project.id}`);
  assert.equal(pv.project.data.settings.voice.voice, 'marin');
  assert.ok(pv.project.data.scenes.length >= 2);
  assert.equal((await get('/api/videogen/jobs/active')).job, null);
});

test('voice-over falls back to the Realtime API when the Speech API model is retired', async () => {
  mock.state.speechGone = true;
  const rtBefore = mock.calls.filter((c) => c.path === '/v1/realtime').length;
  const p = await send('POST', '/api/videogen/plan', { prompt: 'Two scenes about a lion', seconds: 8, settings: { engine: 'motion', lang: 'en', voice: { enabled: true, voice: 'onyx' } } });
  const v = await p.json();
  const { job } = await (await send('POST', `/api/videogen/projects/${v.project.id}/render`)).json();
  const { job: done } = await waitJob(job.id);
  mock.state.speechGone = false;
  assert.equal(done.status, 'done', JSON.stringify(done.error));
  const rt = mock.calls.filter((c) => c.path === '/v1/realtime').slice(rtBefore).map((c) => c.body as { type: string; model: string; session?: { audio?: { output?: { voice?: string } } } });
  const updates = rt.filter((e) => e.type === 'session.update');
  assert.equal(updates.length, v.project.data.scenes.length);
  assert.ok(updates.every((e) => e.model === config.openai.realtimeTtsModel));
  assert.ok(updates.every((e) => e.session?.audio?.output?.voice === 'cedar'), 'onyx maps to the closest Realtime voice');
  const pv = await get(`/api/videogen/projects/${v.project.id}`);
  const voiceId = pv.project.data.scenes[0].voice.fileId;
  const { out } = await download(voiceId, 'voice.wav');
  assert.equal(fs.readFileSync(out).subarray(0, 4).toString('ascii'), 'RIFF');
  const a = ffprobe(out);
  assert.equal(a.audio?.sample_rate, '24000');
  assert.ok(a.duration > 1);
});

test('Realtime voice is checked against the script: one retry, then a clear error', async () => {
  mock.state.speechGone = true;
  mock.state.realtimeParaphrase = 1;
  const ok = await synthesizeSpeech('The lion walks across the golden savanna at sunset.', 'marin', { lang: 'en' });
  assert.equal(ok.mime, 'audio/wav');
  assert.equal(mock.state.realtimeParaphrase, 0);
  mock.state.realtimeParaphrase = 2;
  await assert.rejects(() => synthesizeSpeech('The lion walks across the golden savanna at sunset.', 'marin', { lang: 'en' }), (e: { code?: string }) => e.code === 'TTS_MISMATCH');
  mock.state.realtimeParaphrase = 0;
  mock.state.speechGone = false;
  const mp3 = await synthesizeSpeech('مرحبا بكم في رحلة الأسد.', 'onyx', { lang: 'ar' });
  assert.equal(mp3.mime, 'audio/mpeg');
  const sp = mock.calls.filter((c) => c.path.startsWith('/v1/audio/speech')).pop()!.body as { model: string; instructions?: string; voice: string };
  assert.equal(sp.model, 'gpt-4o-mini-tts');
  assert.equal(sp.voice, 'onyx');
  assert.match(sp.instructions ?? '', /Modern Standard Arabic/);
});

test('a 10-minute brief is outlined in acts and planned scene by scene', async () => {
  const before = await used();
  const res = await send('POST', '/api/videogen/plan', { prompt: 'فيلم وثائقي مدته 10 دقائق عن رحلة أسد', seconds: 600, settings: { engine: 'motion', lang: 'ar' } });
  assert.equal(res.status, 200);
  const v = await res.json();
  const scenes = v.project.data.scenes;
  assert.equal(scenes.length, 75);
  assert.equal(new Set(scenes.map((s: { id: string }) => s.id)).size, 75);
  assert.ok(v.estimate >= 560 && v.estimate <= 640, `estimate ${v.estimate}`);
  assert.equal(await used(), before + 1);
  // Every act was written (scene numbers 1.x … 7.x).
  const acts = new Set(scenes.map((s: { visual: string }) => /^Scene (\d+)\./.exec(s.visual)?.[1]));
  assert.ok(acts.size >= 6, `acts ${[...acts]}`);
});

test('jobs interrupted by a restart are marked failed and their operation released', async () => {
  for (let i = 0; i < 200 && (await get('/api/videogen/jobs/active')).job; i++) await new Promise((r) => setTimeout(r, 300));
  const uid = (db.prepare("SELECT id FROM users WHERE email = 'video@t.dev'").get() as { id: string }).id;
  const pid = projectId;
  const op = crypto.randomUUID();
  const t = Date.now();
  db.prepare("INSERT INTO ai_operations (id, user_id, tool, action, status, plan, created_at) VALUES (?, ?, 'video-ai', 'render', 'pending', 'free', ?)").run(op, uid, t);
  const jid = crypto.randomUUID();
  db.prepare("INSERT INTO video_jobs (id, user_id, project_id, op_id, status, stage, progress, created_at, updated_at) VALUES (?, ?, ?, ?, 'running', 'render', 0.5, ?, ?)").run(jid, uid, pid, op, t, t);
  assert.equal(recoverInterruptedJobs(), 1);
  const { job } = await get(`/api/videogen/jobs/${jid}`);
  assert.equal(job.status, 'error');
  assert.equal(job.error.code, 'SERVER_RESTARTED');
  const row = db.prepare('SELECT status FROM ai_operations WHERE id = ?').get(op) as { status: string };
  assert.equal(row.status, 'failed');
});

test('deleting an AI video removes its scene files but keeps the finished video in the gallery', async () => {
  for (let i = 0; i < 200 && (await get('/api/videogen/jobs/active')).job; i++) await new Promise((r) => setTimeout(r, 300));
  const pv = await get(`/api/videogen/projects/${projectId}`);
  const d = pv.project.data as { scenes: { image?: { fileId: string; source: string } | null; voice?: { fileId: string } | null }[]; output: { fileId: string; srtFileId: string; vttFileId: string } };
  const sceneFiles = d.scenes.flatMap((s) => [s.image?.source === 'ai' ? s.image.fileId : null, s.voice?.fileId ?? null]).filter((x): x is string => Boolean(x));
  assert.ok(sceneFiles.length >= 10, `scene files ${sceneFiles.length}`);
  const status = async (id: string) => (await fetch(`${base}/api/files/${id}`, { headers: h() })).status;
  assert.equal(await status(sceneFiles[0]), 200);
  const del = await send('DELETE', `/api/projects/${projectId}`);
  assert.equal(del.status, 200);
  for (const id of sceneFiles) assert.equal(await status(id), 404, `scene file ${id} is removed`);
  assert.equal(await status(d.output.srtFileId), 404);
  assert.equal(await status(d.output.vttFileId), 404);
  assert.equal(await status(d.output.fileId), 200, 'the finished video stays');
  const g = await get('/api/gallery?kind=video');
  assert.ok(g.items.some((m: { fileId?: string; file?: { id: string } }) => (m.fileId ?? m.file?.id) === d.output.fileId), 'and stays in the gallery');
  assert.equal((await fetch(`${base}/api/videogen/projects/${projectId}`, { headers: h() })).status, 404);
});

// Opt-in (slow): renders the full 10-minute storyboard. VIDEO_LONG_TEST=1 npm test
test('a 10-minute video renders end to end', { skip: process.env.VIDEO_LONG_TEST !== '1' }, async () => {
  const res = await send('POST', '/api/videogen/create', { prompt: 'فيلم وثائقي مدته 10 دقائق عن رحلة أسد', seconds: 600, settings: { engine: 'motion', lang: 'ar' } });
  assert.equal(res.status, 202);
  const v = await res.json();
  const t0 = Date.now();
  const { job } = await waitJob(v.job.id, 30 * 60_000);
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  const { out } = await download(job.result.fileId, 'long.mp4');
  const p = ffprobe(out);
  console.log(`10-minute video: ${p.duration.toFixed(1)} s, ${job.result.scenes} scenes, rendered in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
  assert.ok(p.duration >= 560 && p.duration <= 660, `duration ${p.duration}`);
  assert.ok(Math.abs(p.duration - job.result.seconds) < 0.2);
});
