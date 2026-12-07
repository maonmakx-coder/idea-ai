process.env.NODE_ENV = 'test';
process.env.ANTHROPIC_API_KEY = '';
process.env.ANTHROPIC_AUTH_TOKEN = '';
process.env.OPENAI_API_KEY = '';
process.env.STRIPE_SECRET_KEY = '';
process.env.DATA_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'idea-test-'));

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';

const { db } = await import('../src/db.js');
const { config } = await import('../src/config.js');
const quota = await import('../src/services/quota.js');
const { createApp } = await import('../src/app.js');
const office = await import('../src/services/office.js');
const ff = await import('../src/services/ffmpeg.js');

function makeUser(id: string) {
  db.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?,?,?,?)').run(id, `${id}@t.dev`, id, Date.now());
}

test('free quota: 5 completed operations then locked with the required message', () => {
  makeUser('u1');
  for (let i = 0; i < 5; i++) quota.completeOperation(quota.reserveOperation('u1', 'code', 'x'));
  const u = quota.getUsage('u1');
  assert.equal(u.remaining, 0);
  assert.ok(u.resetAt && u.resetAt - u.windowStart! === 12 * 3600_000);
  assert.throws(
    () => quota.reserveOperation('u1', 'website', 'x'),
    (e: any) => e.status === 429 && e.code === 'QUOTA_EXCEEDED' && e.message === quota.QUOTA_EXCEEDED_MESSAGE,
  );
});

test('failed and cancelled operations are not counted', () => {
  makeUser('u2');
  quota.releaseOperation(quota.reserveOperation('u2', 'design', 'x'), 'failed', 'boom');
  quota.releaseOperation(quota.reserveOperation('u2', 'design', 'x'), 'cancelled');
  assert.equal(quota.getUsage('u2').remaining, 5);
  assert.equal(quota.getUsage('u2').windowStart, null);
});

test('pending reservations block parallel bypass attempts', () => {
  makeUser('u3');
  const ids = Array.from({ length: 5 }, () => quota.reserveOperation('u3', 'video', 'x'));
  assert.throws(() => quota.reserveOperation('u3', 'video', 'x'), (e: any) => e.status === 429);
  ids.forEach((id) => quota.completeOperation(id));
  assert.equal(quota.getUsage('u3').remaining, 0);
});

test('quota restores automatically exactly 12h after the window start (server time)', () => {
  makeUser('u4');
  for (let i = 0; i < 5; i++) quota.completeOperation(quota.reserveOperation('u4', 'office', 'x'));
  const start = Date.now() - config.quota.windowMs + 2000;
  db.prepare('UPDATE usage_quota SET window_start = ? WHERE user_id = ?').run(start, 'u4');
  assert.equal(quota.getUsage('u4').remaining, 0, 'still locked 2s before reset');
  db.prepare('UPDATE usage_quota SET window_start = ? WHERE user_id = ?').run(Date.now() - config.quota.windowMs - 1, 'u4');
  const u = quota.getUsage('u4');
  assert.equal(u.remaining, 5);
  assert.equal(u.windowStart, null);
});

test('idempotency key rejects duplicates but allows retry after failure', () => {
  makeUser('u5');
  const id = quota.reserveOperation('u5', 'code', 'x', 'key-1');
  assert.throws(() => quota.reserveOperation('u5', 'code', 'x', 'key-1'), (e: any) => e.code === 'DUPLICATE_REQUEST');
  quota.releaseOperation(id, 'failed');
  quota.completeOperation(quota.reserveOperation('u5', 'code', 'x', 'key-1'));
  assert.throws(() => quota.reserveOperation('u5', 'code', 'x', 'key-1'), (e: any) => e.code === 'DUPLICATE_REQUEST');
});

test('active subscribers get the premium limit; expired ones fall back to free', () => {
  makeUser('u6');
  const t = Date.now();
  db.prepare(`INSERT INTO subscriptions (id, user_id, status, plan, current_period_end, created_at, updated_at) VALUES ('sub_1','u6','active','monthly',?,?,?)`).run(t + 86400_000, t, t);
  assert.equal(quota.getUsage('u6').plan, 'premium');
  assert.equal(quota.getUsage('u6').limit, config.quota.premiumOps);
  db.prepare(`UPDATE subscriptions SET current_period_end = ? WHERE id = 'sub_1'`).run(t - 1000);
  assert.equal(quota.getUsage('u6').plan, 'free');
});

test('office builders produce valid OOXML files', async () => {
  const docx = await office.buildDocx({
    title: 'تقرير',
    subtitle: 'اختبار',
    blocks: [
      { kind: 'heading1', text: 'مقدمة', items: [], rows: [] },
      { kind: 'bullets', text: '', items: ['أ', 'ب'], rows: [] },
      { kind: 'table', text: '', items: [], rows: [['a', 'b'], ['1', '2']] },
    ],
  });
  const xlsx = await office.buildXlsx({ title: 'B', sheets: [{ name: 'S', columns: [{ header: 'n', width: 10 }], rows: [['1'], ['2'], ['=SUM(A2:A3)']], freezeHeader: true }] });
  const pptx = await office.buildPptx({
    title: 'Deck', subtitle: 's', theme: { primary: '#4c1d95', accent: '#8b5cf6', background: '#ffffff', text: '#111827' },
    slides: [{ layout: 'bullets', title: 'One', bullets: ['a'], left: [], right: [], stats: [], notes: 'n' }, { layout: 'stats', title: 'S', bullets: [], left: [], right: [], stats: [{ label: 'x', value: '9' }], notes: '' }],
  });
  for (const b of [docx, xlsx, pptx]) assert.equal(b.subarray(0, 2).toString(), 'PK');
});

test('ffmpeg timeline export: trim, merge with transition, 9:16 crop, music, subtitles', { skip: !config.tools.ffmpeg }, async () => {
  const a = ff.tmpFile('.mp4');
  const b = ff.tmpFile('.mp4');
  const m = ff.tmpFile('.mp3');
  const srt = ff.tmpFile('.srt');
  await ff.runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', a]);
  await ff.runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=3', '-c:v', 'libx264', b]);
  await ff.runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', m]);
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\nمرحبا Hello\n');
  const clips = [
    { path: a, start: 0.5, end: 2.5, probe: await ff.probe(a) },
    { path: b, start: 0, end: 2, probe: await ff.probe(b) },
  ];
  assert.equal(clips[1].probe.hasAudio, false);
  const out = ff.tmpFile('.mp4');
  const { args, total } = ff.buildExportArgs(
    { clips, width: 360, height: 640, fit: 'crop', transition: 'fade', transitionDuration: 0.5, effect: 'vivid', fadeInOut: true, muteOriginal: false, originalVolume: 1, music: { path: m, volume: 0.3 }, subtitlesFile: srt, subtitleStyle: { fontSize: 20, color: '#ffffff', position: 'bottom', font: 'Noto Sans Arabic' } },
    out,
  );
  await ff.runFfmpeg(args, { totalSeconds: total });
  const p = await ff.probe(out);
  assert.equal(p.width, 360);
  assert.equal(p.height, 640);
  assert.ok(Math.abs(p.duration - 3.5) < 0.3, `duration ${p.duration}`);
  assert.ok(p.hasAudio);
});

test('HTTP: auth, usage, unconfigured AI returns 503 without consuming quota, admin guard', async () => {
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Test User', email: 'http@t.dev', password: 'password123' }) });
    assert.equal(reg.status, 201);
    const cookie = reg.headers.get('set-cookie')!.split(';')[0];
    const h = { 'Content-Type': 'application/json', Cookie: cookie };

    const usage = await (await fetch(`${base}/api/account/usage`, { headers: h })).json();
    assert.equal(usage.usage.remaining, 5);

    const gen = await fetch(`${base}/api/code/generate`, { method: 'POST', headers: h, body: JSON.stringify({ prompt: 'hello world', language: 'python' }) });
    assert.equal(gen.status, 503);
    assert.equal((await gen.json()).error.code, 'NOT_CONFIGURED');
    const after = await (await fetch(`${base}/api/account/usage`, { headers: h })).json();
    assert.equal(after.usage.remaining, 5, 'failed op must not be counted');

    const bad = await fetch(`${base}/api/code/generate`, { method: 'POST', headers: h, body: JSON.stringify({ prompt: '' , language: 'nope' }) });
    assert.equal(bad.status, 400);

    assert.equal((await fetch(`${base}/api/admin/stats`, { headers: h })).status, 403);
    assert.equal((await fetch(`${base}/api/account/usage`)).status, 401);

    const csrf = await fetch(`${base}/api/projects`, { method: 'POST', headers: { ...h, Origin: 'https://evil.example' }, body: '{}' });
    assert.equal(csrf.status, 403);

    const proj = await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ type: 'code', title: 'P', data: { files: [] } }) });
    assert.equal(proj.status, 201);

    const checkout = await fetch(`${base}/api/billing/checkout`, { method: 'POST', headers: h, body: JSON.stringify({ plan: 'monthly' }) });
    assert.equal(checkout.status, 503, 'payments not configured -> clear 503, no fake success');

    const hook = await fetch(`${base}/api/billing/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(hook.status, 503);
  } finally {
    server.close();
  }
});
