process.env.NODE_ENV = 'test';
process.env.ANTHROPIC_API_KEY = '';
process.env.ANTHROPIC_AUTH_TOKEN = '';
process.env.STRIPE_SECRET_KEY = '';
process.env.DATA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'idea-img-'));

// Real image pipeline against a local mock of the OpenAI Images API (no network, no keys).
const { startMockProviders } = await import('./support/mock-providers.js');
const mock = await startMockProviders({ imageDelayMs: 5 });
process.env.OPENAI_API_KEY = 'test-key';
process.env.OPENAI_BASE_URL = `${mock.url}/v1`;

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');

const server = createApp().listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(async () => {
  server.close();
  await mock.close();
});

let cookie = '';
const h = () => ({ 'Content-Type': 'application/json', Cookie: cookie });

/** Reads an SSE response into a list of {event, data}. */
async function sse(res: Response) {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter((c) => c.startsWith('event: '))
    .map((c) => ({ event: /^event: (.*)$/m.exec(c)![1], data: JSON.parse(/^data: (.*)$/m.exec(c)![1]) }));
}
const usage = async () => (await (await fetch(`${base}/api/account/usage`, { headers: h() })).json()).usage;

test('setup user', async () => {
  const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Img', email: 'img@t.dev', password: 'password123' }) });
  assert.equal(reg.status, 201);
  cookie = reg.headers.get('set-cookie')!.split(';')[0];
});

test('image options report the configured provider and current model', async () => {
  const o = await (await fetch(`${base}/api/images/options`, { headers: h() })).json();
  assert.equal(o.enabled, true);
  assert.equal(o.model, 'gpt-image-2.5-flare');
  assert.ok(o.styles.includes('realistic') && o.styles.includes('anime') && o.styles.includes('cinematic') && o.styles.includes('3d') && o.styles.includes('cartoon'));
});

let firstId = '';
test('generate streams previews and real stored images into the gallery (one operation)', async () => {
  const res = await fetch(`${base}/api/images/generate`, { method: 'POST', headers: h(), body: JSON.stringify({ prompt: 'a realistic lion', n: 2, aspect: '16:9', style: 'realistic' }) });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const evs = await sse(res);
  const names = evs.map((e) => e.event);
  assert.equal(names[0], 'start');
  assert.equal(names.filter((n) => n === 'partial').length, 2);
  assert.equal(names.filter((n) => n === 'image').length, 2);
  const done = evs.find((e) => e.event === 'done')!.data;
  assert.equal(done.items.length, 2);
  firstId = done.items[0].id;
  assert.equal(done.items[0].meta.style, 'realistic');
  assert.equal(done.items[0].meta.aspect, '16:9');
  assert.equal(done.items[0].prompt, 'a realistic lion');
  // The request sent to the provider: current model, 16:9 size, style folded into the prompt.
  const call = mock.calls.find((c) => c.path.startsWith('/v1/images/generations'))!.body as Record<string, unknown>;
  assert.equal(call.model, 'gpt-image-2.5-flare');
  assert.equal(call.size, '1536x864');
  assert.match(String(call.prompt), /a realistic lion[\s\S]*Photorealistic/);
  assert.ok(typeof call.safety_identifier === 'string' && !String(call.safety_identifier).includes('@'));
  // The stored file is a real PNG the user can download.
  const file = await fetch(`${base}${done.items[0].file.url}?download=1`, { headers: h() });
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-disposition') ?? '', /attachment/);
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.readUInt32BE(0), 0x89504e47);
  assert.equal((await usage()).used, 1);
});

test('blocked prompts surface a clear error and do not consume quota', async () => {
  const res = await fetch(`${base}/api/images/generate`, { method: 'POST', headers: h(), body: JSON.stringify({ prompt: 'BLOCKME please', n: 1 }) });
  const evs = await sse(res);
  const err = evs.find((e) => e.event === 'error');
  assert.ok(err, 'error event expected');
  assert.equal(err!.data.code, 'CONTENT_BLOCKED');
  assert.equal((await usage()).used, 1);
});

test('enhance, edit with a reference upload, and regenerate all produce new gallery items', async () => {
  const enh = await sse(await fetch(`${base}/api/images/enhance`, { method: 'POST', headers: h(), body: JSON.stringify({ mediaId: firstId }) }));
  const enhItem = enh.find((e) => e.event === 'done')!.data.items[0];
  assert.equal(enhItem.meta.action, 'enhance');
  assert.equal(enhItem.meta.parentId, firstId);
  const editCall = mock.calls.filter((c) => c.path.startsWith('/v1/images/edits')).at(-1)!.body as string;
  assert.match(editCall, /name="size"\r\n\r\n2048x1152/);

  const fd = new FormData();
  const { makePng } = await import('./support/mock-providers.js');
  fd.append('files', new Blob([new Uint8Array(makePng(64, 96, 7))], { type: 'image/png' }), 'ref.png');
  const up = await (await fetch(`${base}/api/files`, { method: 'POST', headers: { Cookie: cookie }, body: fd })).json();
  const edit = await sse(await fetch(`${base}/api/images/edit`, { method: 'POST', headers: h(), body: JSON.stringify({ fileIds: [up.files[0].id], prompt: 'make it a watercolor poster', style: 'watercolor' }) }));
  const editItem = edit.find((e) => e.event === 'done')!.data.items[0];
  assert.equal(editItem.meta.action, 'reference');
  assert.equal(editItem.meta.aspect, '2:3');

  const regen = await sse(await fetch(`${base}/api/images/regenerate`, { method: 'POST', headers: h(), body: JSON.stringify({ mediaId: firstId, n: 1 }) }));
  assert.equal(regen.find((e) => e.event === 'done')!.data.items.length, 1);
  assert.equal((await usage()).used, 4);
});

test('gallery: list, favourite, filter and delete (file removed too)', async () => {
  const list = await (await fetch(`${base}/api/gallery?kind=image`, { headers: h() })).json();
  assert.equal(list.items.length, 5);
  assert.equal(list.counts.image, 5);
  await fetch(`${base}/api/gallery/${firstId}`, { method: 'PATCH', headers: h(), body: JSON.stringify({ favorite: true }) });
  const favs = await (await fetch(`${base}/api/gallery?favorite=1`, { headers: h() })).json();
  assert.deepEqual(favs.items.map((i: { id: string }) => i.id), [firstId]);
  const fileUrl = favs.items[0].file.url;
  assert.equal((await fetch(`${base}/api/gallery/${firstId}`, { method: 'DELETE', headers: h() })).status, 200);
  assert.equal((await fetch(`${base}${fileUrl}`, { headers: h() })).status, 404);
  const other = await fetch(`${base}/api/gallery/${list.items[1].id}`, { headers: { 'Content-Type': 'application/json' } });
  assert.equal(other.status, 401);
});

test('without an image provider the API answers 503 NOT_CONFIGURED and nothing is charged', async () => {
  config.openai.enabled = false;
  try {
    const before = (await usage()).used;
    const res = await fetch(`${base}/api/images/generate`, { method: 'POST', headers: h(), body: JSON.stringify({ prompt: 'a cat' }) });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error.code, 'NOT_CONFIGURED');
    assert.equal((await usage()).used, before);
  } finally {
    config.openai.enabled = true;
  }
});
