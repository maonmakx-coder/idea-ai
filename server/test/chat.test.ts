process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = '';
process.env.FREE_OPS_PER_WINDOW = '100';
process.env.DATA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'idea-chat-'));

// The chat engine end to end: a scripted Claude (tool calls) + the image API, both mocked locally.
const { startMockProviders } = await import('./support/mock-providers.js');
type Req = Parameters<NonNullable<NonNullable<Parameters<typeof startMockProviders>[0]>['claude']>>[0] & {
  output_config?: { format?: unknown };
};
type Blocks = ({ type: 'text'; text: string } | { type: 'tool_use'; name: string; input: Record<string, unknown> })[];
let agent: (req: Req) => Blocks = () => [{ type: 'text', text: 'Mock reply.' }];
const claudeRequests: Req[] = [];

const { SITE_JSON, SLIDES_JSON, BRAND_JSON, mockVideoPlan } = await import('./support/fixtures.js');

const mock = await startMockProviders({
  imageDelayMs: 5,
  claude: (req) => {
    const r = req as Req;
    claudeRequests.push(r);
    if (r.output_config?.format) {
      const sys = JSON.stringify(r.system ?? '');
      if (sys.includes('web engineer')) return [{ type: 'text', text: JSON.stringify(SITE_JSON) }];
      if (sys.includes('presentation designer')) return [{ type: 'text', text: JSON.stringify(SLIDES_JSON) }];
      if (sys.includes('brand identity designer')) return [{ type: 'text', text: JSON.stringify(BRAND_JSON) }];
      if (sys.includes('film director')) return [{ type: 'text', text: JSON.stringify(mockVideoPlan(sys)) }];
    }
    if (!r.tools) return [{ type: 'text', text: 'A photorealistic adult lion resting on a rock at golden hour, detailed mane, shallow depth of field.' }];
    return agent(r);
  },
});
process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_BASE_URL = `${mock.url}/v1`;
process.env.ANTHROPIC_API_KEY = 'test-key';
process.env.ANTHROPIC_AUTH_TOKEN = '';
process.env.ANTHROPIC_BASE_URL = mock.url;
// Pinned so the test does not change on 2027-01-06, when the default voice model moves to Realtime.
process.env.OPENAI_TTS_MODEL = 'gpt-4o-mini-tts';

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { detectImageIntent, detectVideoIntent, parseDurationSeconds } = await import('../src/services/intent.js');

const server = createApp().listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.close();
  await mock.close();
});

let cookie = '';
const h = () => ({ 'Content-Type': 'application/json', Cookie: cookie });
type Ev = { event: string; data: any };
async function sse(res: Response): Promise<Ev[]> {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter((c) => c.startsWith('event: '))
    .map((c) => ({ event: /^event: (.*)$/m.exec(c)![1], data: JSON.parse(/^data: (.*)$/m.exec(c)![1]) }));
}
const usage = async () => (await (await fetch(`${base}/api/account/usage`, { headers: h() })).json()).usage;
const lastUser = (r: Req) => r.messages[r.messages.length - 1];
const hasToolResult = (r: Req) => Array.isArray(lastUser(r).content) && (lastUser(r).content as { type: string }[]).some((b) => b.type === 'tool_result');
const toolResults = (r: Req) => (lastUser(r).content as { type: string; content: string; is_error?: boolean }[]).filter((b) => b.type === 'tool_result');
/** Agent script: the first call makes `first`, the call that receives tool results answers with `reply`. */
const script = (first: Blocks, reply = 'تم.') => (r: Req): Blocks => (hasToolResult(r) ? [{ type: 'text', text: reply }] : first);

let chatId = '';
async function say(content: string, extra: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/chat/sessions/${chatId}/messages`, { method: 'POST', headers: h(), body: JSON.stringify({ content, lang: 'ar', ...extra }) });
  return res;
}

test('setup user and chat', async () => {
  const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Chat', email: 'chat@t.dev', password: 'password123' }) });
  assert.equal(reg.status, 201);
  cookie = reg.headers.get('set-cookie')!.split(';')[0];
  const c = await (await fetch(`${base}/api/chat/sessions`, { method: 'POST', headers: h(), body: '{}' })).json();
  chatId = c.session.id;
});

test('intent detection recognises Arabic and English image requests', () => {
  assert.ok(detectImageIntent('أنشئ صورة أسد واقعية'));
  assert.ok(detectImageIntent('اعمل صورة قطة'));
  assert.ok(detectImageIntent('Create an image of a realistic lion'));
  assert.ok(!detectImageIntent('كيف أنشئ صورة في فوتوشوب؟'));
  assert.ok(!detectImageIntent('أنشئ موقعًا تعليميًا احترافيًا'));
});

test('intent detection recognises video requests and their length', () => {
  assert.ok(detectVideoIntent('أنشئ فيديو مدته 10 دقائق عن رحلة أسد'));
  assert.ok(detectVideoIntent('اصنع لي فيديو قصير عن القهوة'));
  assert.ok(detectVideoIntent('make a 10-minute video about the history of Rome'));
  assert.ok(!detectVideoIntent('عدل الفيديو وأضف ترجمة'));
  assert.ok(!detectVideoIntent('make subtitles for this video'));
  assert.ok(!detectVideoIntent('كيف أصنع فيديو احترافي؟'));
  assert.ok(!detectVideoIntent('أنشئ صورة أسد واقعية'));
  assert.equal(parseDurationSeconds('فيديو مدته 10 دقائق'), 600);
  assert.equal(parseDurationSeconds('فيديو مدته دقيقتين'), 120);
  assert.equal(parseDurationSeconds('مقطع نصف دقيقة'), 30);
  assert.equal(parseDurationSeconds('فيلم مدته ٥ دقائق'), 300);
  assert.equal(parseDurationSeconds('a 10-minute video'), 600);
  assert.equal(parseDurationSeconds('1 minute 30 seconds'), 90);
  assert.equal(parseDurationSeconds('two minutes long'), 120);
  assert.equal(parseDurationSeconds('a video about cats'), null);
});

let lionId = '';
test('«أنشئ صورة أسد واقعية» runs generate_image and shows a real image in the chat', async () => {
  claudeRequests.length = 0;
  agent = script(
    [{ type: 'tool_use', name: 'generate_image', input: { prompt: 'A photorealistic adult male lion with a golden mane on the savanna at sunset', style: 'realistic', aspect: '16:9' } }],
    'أنشأت لك صورة أسد واقعية. يمكنك تنزيلها أو تعديلها.',
  );
  const res = await say('أنشئ صورة أسد واقعية');
  assert.equal(res.status, 200);
  const evs = await sse(res);
  const names = evs.map((e) => e.event);
  assert.equal(names[0], 'start');
  assert.ok(names.includes('tool_pending'));
  const start = evs.find((e) => e.event === 'tool_start')!;
  assert.equal(start.data.name, 'generate_image');
  assert.deepEqual([start.data.input.count, start.data.input.aspect, start.data.input.style], [1, '16:9', 'realistic']);
  assert.ok(evs.some((e) => e.event === 'tool_progress' && e.data.event === 'partial'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'images');
  assert.equal(art.items.length, 1);
  assert.equal(art.items[0].file.mime, 'image/png');
  assert.equal(art.items[0].source, 'chat');
  lionId = art.items[0].id;
  const text = evs.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
  assert.match(text, /أسد/);
  const done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.charged, true);
  assert.equal(done.message.artifacts[0].items[0].id, lionId);

  // The model was given the tools (eagerly streamed), told this is an image request, and got a tool result back.
  const first = claudeRequests.find((r) => r.tools)!;
  const tools = first.tools as { name: string; eager_input_streaming?: boolean }[];
  assert.deepEqual(tools.map((t) => t.name), ['generate_image', 'edit_image', 'create_video', 'create_website', 'create_document', 'create_logo']);
  assert.ok(tools.every((t) => t.eager_input_streaming === true));
  assert.match(JSON.stringify(first.system), /asks for a new image/);
  const second = claudeRequests.filter((r) => r.tools)[1];
  const result = JSON.parse(toolResults(second)[0].content);
  assert.equal(result.ok, true);
  assert.equal(result.images[0].media_id, lionId);

  // The image file downloads as a real PNG and the turn counted as one operation.
  const img = await fetch(`${base}${art.items[0].file.url}?download=1`, { headers: h() });
  assert.equal(img.status, 200);
  assert.match(img.headers.get('content-disposition') ?? '', /attachment/);
  assert.deepEqual([...new Uint8Array(await img.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal((await usage()).used, 1);

  // Reloading the chat restores the image card.
  const s = await (await fetch(`${base}/api/chat/sessions/${chatId}`, { headers: h() })).json();
  assert.equal(s.messages.length, 2);
  assert.equal(s.messages[1].artifacts[0].items[0].id, lionId);
});

test('an image request answered only with text still produces a real image (safety net)', async () => {
  agent = () => [{ type: 'text', text: 'هذه قطة جميلة ذات فرو برتقالي تجلس بجانب النافذة.' }];
  const evs = await sse(await say('اعمل صورة قطة'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'images');
  assert.equal(art.items.length, 1);
  const done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.message.artifacts.length, 1);
  assert.equal((await usage()).used, 2);
});

test('"edit it" edits the latest chat image; the history tells the model its media id', async () => {
  claudeRequests.length = 0;
  agent = script([{ type: 'tool_use', name: 'edit_image', input: { prompt: 'Make the scene a moonlit night, keep the cat unchanged' } }]);
  const before = mock.calls.filter((c) => c.path.includes('/images/edits')).length;
  const evs = await sse(await say('اجعلها ليلية'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'images');
  assert.equal(art.tool, 'edit_image');
  assert.equal(art.action, 'edit');
  assert.equal(art.items[0].meta.action, 'edit');
  assert.ok(mock.calls.filter((c) => c.path.includes('/images/edits')).length > before);
  const history = JSON.stringify(claudeRequests[0].messages);
  assert.match(history, new RegExp(lionId));
});

test('invalid tool input is returned to the model as INVALID_JSON and never run', async () => {
  claudeRequests.length = 0;
  agent = script([{ type: 'tool_use', name: 'create_logo', input: { industry: 'coffee' } }], 'أحتاج اسم العلامة التجارية.');
  const evs = await sse(await say('مرحبا'));
  assert.ok(!evs.some((e) => e.event === 'artifact'));
  const tr = toolResults(claudeRequests.filter((r) => r.tools)[1])[0];
  assert.equal(tr.is_error, true);
  assert.ok(JSON.parse(tr.content).INVALID_JSON);
  assert.equal(evs.find((e) => e.event === 'done')!.data.charged, true);
});

test('a failed tool shows an error card and is not charged', async () => {
  const used = (await usage()).used;
  agent = script([{ type: 'tool_use', name: 'generate_image', input: { prompt: 'BLOCKME something' } }], 'تعذر إنشاء الصورة.');
  const evs = await sse(await say('أنشئ صورة ممنوعة'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'error');
  assert.equal(art.code, 'CONTENT_BLOCKED');
  assert.equal(evs.find((e) => e.event === 'done')!.data.charged, false);
  assert.equal((await usage()).used, used);
});

test('image service not configured: a clear setup card, nothing charged', async () => {
  const used = (await usage()).used;
  config.openai.enabled = false;
  try {
    agent = script([{ type: 'tool_use', name: 'generate_image', input: { prompt: 'a red car' } }], 'خدمة الصور غير مفعلة على الخادم.');
    const evs = await sse(await say('أنشئ صورة سيارة حمراء'));
    const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
    assert.equal(art.type, 'error');
    assert.equal(art.code, 'NOT_CONFIGURED');
    assert.equal(art.setup, true);
    assert.equal((await usage()).used, used);
  } finally {
    config.openai.enabled = true;
  }
});

test('website request creates a previewable, saved project', async () => {
  agent = script([{ type: 'tool_use', name: 'create_website', input: { prompt: 'موقع تعليمي احترافي لأكاديمية برمجة', kind: 'website' } }], 'أنشأت الموقع.');
  const evs = await sse(await say('أنشئ موقعًا تعليميًا احترافيًا'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'website');
  assert.deepEqual(art.pages, ['index.html', 'about.html']);
  const p = await (await fetch(`${base}/api/projects/${art.projectId}`, { headers: h() })).json();
  assert.equal(p.project.type, 'website');
  assert.ok(p.project.data.files.some((f: { path: string }) => f.path === 'index.html'));
});

test('PowerPoint request creates a real PPTX file', async () => {
  agent = script([{ type: 'tool_use', name: 'create_document', input: { type: 'pptx', prompt: 'عرض عن الذكاء الاصطناعي', template: 'training' } }], 'جاهز.');
  const evs = await sse(await say('اعمل عرض PowerPoint عن الذكاء الاصطناعي'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'document');
  assert.equal(art.docType, 'pptx');
  assert.deepEqual(art.outline, ['الذكاء الاصطناعي', 'التطبيقات']);
  const f = await fetch(`${base}${art.file.url}`, { headers: h() });
  assert.equal(f.status, 200);
  assert.deepEqual([...new Uint8Array(await f.arrayBuffer()).slice(0, 2)], [0x50, 0x4b]);
});

test('logo request creates sanitised SVG logos in the gallery', async () => {
  agent = script([{ type: 'tool_use', name: 'create_logo', input: { name: 'Qahwa', industry: 'coffee shop' } }], 'إليك الشعارات.');
  const evs = await sse(await say('صمم شعارًا لمقهى اسمه Qahwa'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'logos');
  assert.equal(art.items.length, 2);
  assert.equal(art.items[0].kind, 'logo');
  assert.equal(art.items[0].file.mime, 'image/svg+xml');
  const svg = await (await fetch(`${base}${art.items[0].file.url}`, { headers: h() })).text();
  assert.ok(!/script|onload/i.test(svg));
  const svg2 = await (await fetch(`${base}${art.items[1].file.url}`, { headers: h() })).text();
  assert.ok(!/onload/i.test(svg2));
  const g = await (await fetch(`${base}/api/gallery?kind=logo`, { headers: h() })).json();
  assert.equal(g.items.length, 2);
});

test('without the assistant model, image requests still work directly; other messages get a setup error', async () => {
  config.anthropic.enabled = false;
  try {
    const used = (await usage()).used;
    const evs = await sse(await say('اصنع صورة حصان عربي'));
    assert.equal(evs[0].data.mode, 'direct');
    const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
    assert.equal(art.type, 'images');
    assert.equal(art.items.length, 1);
    assert.equal((await usage()).used, used + 1);

    const res = await say('مرحبا، كيف حالك؟');
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error.code, 'NOT_CONFIGURED');
    assert.equal((await usage()).used, used + 1);
  } finally {
    config.anthropic.enabled = true;
  }
});

test('composer image mode with a count creates that many images', async () => {
  agent = () => [{ type: 'text', text: 'حسنًا' }];
  const evs = await sse(await say('غروب الشمس فوق البحر', { mode: 'image', image: { n: 2, aspect: '9:16', style: 'cinematic' } }));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.items.length, 2);
  assert.equal(art.aspect, '9:16');
  assert.equal(art.style, 'cinematic');
});

test('result-card actions: regenerate and enhance run directly; edit goes through the assistant with the picked image', async () => {
  // Regenerate: no assistant call, same prompt/style/aspect, one operation.
  claudeRequests.length = 0;
  const used = (await usage()).used;
  let evs = await sse(await say('🔁 أعد توليد هذه الصورة', { ref: { mediaId: lionId, action: 'regenerate' } }));
  assert.equal(evs[0].data.mode, 'direct');
  let art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'images');
  assert.equal(art.aspect, '16:9');
  assert.equal(art.style, 'realistic');
  assert.match(art.prompt, /lion/);
  assert.equal(claudeRequests.filter((r) => r.tools).length, 0);
  let done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.userMessage.artifacts[0].type, 'ref');
  assert.equal(done.userMessage.artifacts[0].items[0].id, lionId);
  assert.equal((await usage()).used, used + 1);

  // Enhance: an HD edit of the same image.
  const edits = mock.calls.filter((c) => c.path.includes('/images/edits')).length;
  evs = await sse(await say('✨ حسّن هذه الصورة', { ref: { mediaId: lionId, action: 'enhance' } }));
  art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.action, 'enhance');
  assert.equal(art.items[0].meta.parentId, lionId);
  const call = mock.calls.filter((c) => c.path.includes('/images/edits'))[edits];
  assert.match(String(call.body), /2048x1152/);

  // Edit with a new description: the assistant is told which image and calls edit_image on it.
  claudeRequests.length = 0;
  agent = script([{ type: 'tool_use', name: 'edit_image', input: { prompt: 'Add falling snow', image: lionId } }]);
  evs = await sse(await say('أضف ثلجًا يتساقط', { ref: { mediaId: lionId, action: 'edit' } }));
  art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.tool, 'edit_image');
  assert.equal(art.items[0].meta.parentId, lionId);
  assert.match(JSON.stringify(claudeRequests[0].system), new RegExp(`selected the image media_id ${lionId}`));
  done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.userMessage.artifacts[0].action, 'edit');

  // Logos (SVG) cannot be edited by the image model: a clear validation error before any charge.
  const logo = (await (await fetch(`${base}/api/gallery?kind=logo`, { headers: h() })).json()).items[0];
  const bad = await say('غيّر اللون', { ref: { mediaId: logo.id, action: 'edit' } });
  assert.equal(bad.status, 400);
});

test('deleted gallery items disappear from old chat cards', async () => {
  const del = await fetch(`${base}/api/gallery/${lionId}`, { method: 'DELETE', headers: h() });
  assert.equal(del.status, 200);
  const s = await (await fetch(`${base}/api/chat/sessions/${chatId}`, { headers: h() })).json();
  assert.equal(s.messages[1].artifacts[0].items.length, 0);
  assert.equal(s.messages[1].artifacts[0].removed, 1);
});

async function waitVideo(jobId: string, timeoutMs = 120_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { job } = await (await fetch(`${base}/api/videogen/jobs/${jobId}`, { headers: h() })).json();
    if (!['queued', 'running'].includes(job.status)) return job;
    if (Date.now() > until) throw new Error(`video job still ${job.status}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

test('«اعمل فيديو مدته 10 ثواني» starts a real video; the turn is charged only when the video is finished', async () => {
  claudeRequests.length = 0;
  const before = (await usage()).used;
  agent = script([{ type: 'tool_use', name: 'create_video', input: { prompt: 'فيديو قصير عن قطة تلعب بكرة صوف', seconds: 10, aspect: '9:16' } }], 'بدأ إنشاء الفيديو، وستظهر النتيجة أدناه.');
  const evs = await sse(await say('اعمل فيديو مدته 10 ثواني عن قطة تلعب'));
  assert.match(JSON.stringify(claudeRequests.find((r) => r.tools)!.system), /asks for a new video of 10 seconds: call create_video now with seconds=10/);
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'video');
  assert.equal(art.seconds, 10);
  assert.equal(art.aspect, '9:16');
  assert.equal(art.engine, 'motion');
  assert.equal(art.lang, 'ar');
  const done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.charged, false);
  assert.equal(done.videoJobId, art.jobId);
  // The turn's operation now belongs to the video job: reserved, not yet counted.
  const u = await usage();
  assert.equal(u.used, before);
  assert.equal(u.pending, 1);
  const tr = JSON.parse(toolResults(claudeRequests.filter((r) => r.tools)[1])[0].content);
  assert.equal(tr.ok, true);
  assert.equal(tr.status, 'generating');

  const job = await waitVideo(art.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  assert.equal(job.charged, true);
  assert.ok(job.result.seconds >= 8 && job.result.seconds <= 13, `duration ${job.result.seconds}`);
  assert.equal(job.result.width, 720);
  assert.equal(job.result.height, 1280);
  const after = await usage();
  assert.equal(after.used, before + 1);
  assert.equal(after.pending, 0);
  const mp4 = await fetch(`${base}/api/files/${job.result.fileId}?download=1`, { headers: h() });
  assert.equal(mp4.status, 200);
  assert.equal(mp4.headers.get('content-type'), 'video/mp4');
  const head = new Uint8Array(await mp4.arrayBuffer()).slice(4, 8);
  assert.equal(String.fromCharCode(...head), 'ftyp');

  // The card is saved with the chat.
  const s = await (await fetch(`${base}/api/chat/sessions/${chatId}`, { headers: h() })).json();
  const saved = s.messages[s.messages.length - 1].artifacts[0];
  assert.equal(saved.type, 'video');
  assert.equal(saved.jobId, art.jobId);
});

test('a video request answered only with text still starts a video (safety net); one video at a time', async () => {
  agent = () => [{ type: 'text', text: 'إليك سيناريو الفيديو: المشهد الأول غروب الشمس فوق البحر…' }];
  const evs = await sse(await say('اصنع فيديو مدته 8 ثواني عن غروب الشمس'));
  const art = evs.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(art.type, 'video');
  assert.equal(art.seconds, 8);
  const used = (await usage()).used;
  // A second video while the first is rendering: a clear card, nothing charged.
  agent = script([{ type: 'tool_use', name: 'create_video', input: { prompt: 'فيديو آخر عن البحر', seconds: 8 } }], 'لديك فيديو قيد الإنشاء بالفعل.');
  const evs2 = await sse(await say('اعمل فيديو آخر عن البحر'));
  const err = evs2.find((e) => e.event === 'artifact')!.data.artifact;
  assert.equal(err.type, 'error');
  assert.equal(err.code, 'VIDEO_BUSY');
  assert.equal(evs2.find((e) => e.event === 'done')!.data.charged, false);
  const job = await waitVideo(art.jobId);
  assert.equal(job.status, 'done', JSON.stringify(job.error));
  assert.equal((await usage()).used, used + 1);
});
