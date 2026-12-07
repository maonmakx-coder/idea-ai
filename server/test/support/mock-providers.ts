/**
 * TEST-ONLY mock of the external AI providers (OpenAI images, speech and Realtime voice, Anthropic messages,
 * Replicate video models).
 * Lets the test-suite and local end-to-end checks exercise the real request/streaming code paths
 * without API keys. Never used by the product: it only runs when tests point
 * OPENAI_BASE_URL / ANTHROPIC_BASE_URL at it.
 */
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';

const execFileP = promisify(execFile);
/** Runs ffmpeg and returns what it wrote to stdout. */
async function ffmpegOut(args: string[]) {
  const { stdout } = await execFileP('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args, 'pipe:1'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return stdout as Buffer;
}
/** Mock speech lasts about as long as a narrator would take to read the text (2.4 words a second). */
export const mockSpeechSeconds = (text: string) => Math.min(30, Math.max(0.8, text.split(/\s+/).filter(Boolean).length / 2.4));

/** Server-to-client WebSocket frame (unmasked). */
function wsFrame(opcode: number, payload: Buffer) {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) head = Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
  else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

/** Input schema shaped like a hosted image-to-video model on Replicate (enums behind allOf $refs). */
export const REPLICATE_VIDEO_SCHEMA = {
  openapi: '3.0.2',
  components: {
    schemas: {
      Input: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string', title: 'Prompt', 'x-order': 0 },
          image: { type: 'string', format: 'uri', title: 'Image', description: 'First frame', 'x-order': 1 },
          duration: { allOf: [{ $ref: '#/components/schemas/duration' }], default: 5, 'x-order': 2 },
          aspect_ratio: { allOf: [{ $ref: '#/components/schemas/aspect_ratio' }], default: '16:9', 'x-order': 3 },
          resolution: { allOf: [{ $ref: '#/components/schemas/resolution' }], default: '720p', 'x-order': 4 },
          negative_prompt: { type: 'string', 'x-order': 5 },
          generate_audio: { type: 'boolean', default: true, 'x-order': 6 },
        },
      },
      duration: { type: 'integer', title: 'duration', enum: [5, 10], description: 'An enumeration.' },
      aspect_ratio: { type: 'string', title: 'aspect_ratio', enum: ['16:9', '9:16', '1:1'], description: 'An enumeration.' },
      resolution: { type: 'string', title: 'resolution', enum: ['480p', '720p', '1080p'], description: 'An enumeration.' },
      Output: { type: 'string', format: 'uri', title: 'Output' },
    },
  },
};

/** Switches the tests flip to exercise fallbacks and failures. */
export interface MockState {
  /** The Speech API answers 404 "model not found" (as after OpenAI retires it). */
  speechGone: boolean;
  /** The next N Realtime responses say something other than the script. */
  realtimeParaphrase: number;
  /** Replicate predictions whose prompt matches fail. */
  replicateFail: RegExp | null;
  /** How long a mock clip takes to "generate". */
  clipDelayMs: number;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encodes an RGB PNG; colour comes from a seeded gradient so every image is visibly different. */
export function makePng(width: number, height: number, seed = 1, blur = false) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const a = (seed * 97) % 255;
  const b = (seed * 57 + 80) % 255;
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      const cx = x / width - 0.5;
      const cy = y / height - 0.45;
      const sun = Math.max(0, 1 - Math.sqrt(cx * cx + cy * cy) * 3.2);
      const stripe = blur ? 0 : ((x >> 5) + (y >> 5)) % 2 ? 10 : 0;
      raw[i] = Math.min(255, ((x / width) * 200 + a * 0.3 + sun * 160 + stripe) | 0);
      raw[i + 1] = Math.min(255, ((y / height) * 160 + b * 0.25 + sun * 120) | 0);
      raw[i + 2] = Math.min(255, (((1 - y / height) * 180 + 40) | 0) + stripe);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface MockCall {
  path: string;
  body: Record<string, unknown> | string;
}

interface ClaudeScript {
  /** Returns the assistant content blocks for a request (text and/or tool_use). */
  (req: { system?: unknown; messages: { role: string; content: unknown }[]; tools?: { name: string }[] }): (
    | { type: 'text'; text: string }
    | { type: 'tool_use'; name: string; input: Record<string, unknown> }
  )[];
}

export function startMockProviders(opts: { port?: number; claude?: ClaudeScript; imageDelayMs?: number } = {}) {
  const calls: MockCall[] = [];
  let seed = 1;
  const state: MockState = { speechGone: false, realtimeParaphrase: 0, replicateFail: null, clipDelayMs: 150 };
  interface Pred {
    id: string;
    status: string;
    input: Record<string, unknown>;
    output: string | null;
    error: string | null;
    readyAt: number;
    file: Promise<Buffer>;
  }
  const predictions = new Map<string, Pred>();
  const json = (res: http.ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const predView = (p: Pred, host: string) => ({
    id: p.id,
    model: 'mock/video',
    status: p.status,
    input: { ...p.input, image: p.input.image ? '[data uri]' : undefined },
    output: p.output,
    error: p.error,
    urls: { get: `http://${host}/v1/predictions/${p.id}`, cancel: `http://${host}/v1/predictions/${p.id}/cancel` },
  });
  /** Moves a prediction forward once its clip is encoded and its delay has passed. */
  const advance = async (p: Pred, host: string) => {
    if (p.status !== 'starting' && p.status !== 'processing') return;
    if (Date.now() < p.readyAt) {
      p.status = 'processing';
      return;
    }
    if (state.replicateFail?.test(String(p.input.prompt ?? ''))) {
      p.status = 'failed';
      p.error = 'mock: the model could not generate this clip';
      return;
    }
    await p.file;
    p.status = 'succeeded';
    p.output = `http://${host}/replicate-files/${p.id}.mp4`;
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks);
    const url = req.url ?? '';
    const isJson = (req.headers['content-type'] ?? '').includes('application/json');
    const body = isJson ? (JSON.parse(rawBody.toString('utf8') || '{}') as Record<string, unknown>) : rawBody.toString('latin1');
    calls.push({ path: url, body });

    // ---------------- OpenAI images ----------------
    if (url.startsWith('/v1/images/generations') || url.startsWith('/v1/images/edits')) {
      const edit = url.includes('edits');
      const field = (name: string) =>
        typeof body === 'string' ? new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1] : (body[name] as string | undefined);
      const prompt = String(field('prompt') ?? '');
      const size = String(field('size') ?? '1024x1024');
      const stream = String(field('stream') ?? '') === 'true';
      if (/BLOCKME/.test(prompt)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Your request was rejected as a result of our safety system.', type: 'image_generation_user_error', code: 'moderation_blocked' } }));
        return;
      }
      const [w, h] = size.split('x').map(Number);
      const s = seed++;
      // Mock images are rendered at 1/4 scale to keep tests fast; the header advertises the requested size.
      const img = makePng(Math.max(16, (w / 4) | 0), Math.max(16, (h / 4) | 0), s + (edit ? 100 : 0));
      const done = { type: edit ? 'image_edit.completed' : 'image_generation.completed', b64_json: img.toString('base64'), background: 'opaque', created_at: Date.now() / 1000, output_format: 'png', quality: 'high', size, usage: { input_tokens: 10, output_tokens: 100, total_tokens: 110 } };
      await new Promise((r) => setTimeout(r, opts.imageDelayMs ?? 150));
      if (stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const partial = makePng(32, Math.max(8, (32 * h / w) | 0), s, true);
        const pType = edit ? 'image_edit.partial_image' : 'image_generation.partial_image';
        res.write(`event: ${pType}\ndata: ${JSON.stringify({ type: pType, b64_json: partial.toString('base64'), partial_image_index: 0, size, output_format: 'png', quality: 'high', background: 'opaque', created_at: Date.now() / 1000 })}\n\n`);
        await new Promise((r) => setTimeout(r, opts.imageDelayMs ?? 150));
        res.write(`event: ${done.type}\ndata: ${JSON.stringify(done)}\n\n`);
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ created: Date.now() / 1000, data: [{ b64_json: done.b64_json }], output_format: 'png', size, quality: 'high' }));
      }
      return;
    }

    // ---------------- OpenAI speech (deprecated Speech API) ----------------
    if (url.startsWith('/v1/audio/speech')) {
      const b = body as { model?: string; input?: string };
      if (state.speechGone) {
        return json(res, 404, { error: { message: `The model \`${b.model}\` does not exist or you do not have access to it.`, type: 'invalid_request_error', param: null, code: 'model_not_found' } });
      }
      const secs = mockSpeechSeconds(String(b.input ?? ''));
      const mp3 = await ffmpegOut(['-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=24000:duration=${secs.toFixed(2)}`, '-c:a', 'libmp3lame', '-b:a', '48k', '-f', 'mp3']);
      res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      res.end(mp3);
      return;
    }

    // ---------------- Replicate ----------------
    const host = String(req.headers.host);
    const rep = /^\/v1\/(models\/[^/]+\/[^/]+(?:\/versions\/[^/]+)?(?:\/predictions)?|predictions(?:\/[^/]+(?:\/cancel)?)?)$/.exec(url.split('?')[0]);
    if (rep) {
      if (!/^Bearer .+/.test(String(req.headers.authorization ?? ''))) return json(res, 401, { title: 'Unauthenticated', detail: 'You did not pass a valid authentication token', status: 401 });
      const path = rep[1];
      if (req.method === 'GET' && /^models\/[^/]+\/[^/]+$/.test(path)) {
        const [, owner, name] = path.split('/');
        return json(res, 200, { url: `https://replicate.com/${owner}/${name}`, owner, name, latest_version: { id: 'mockversion1', openapi_schema: REPLICATE_VIDEO_SCHEMA } });
      }
      if (req.method === 'GET' && /\/versions\//.test(path)) return json(res, 200, { id: path.split('/').pop(), openapi_schema: REPLICATE_VIDEO_SCHEMA });
      if (req.method === 'POST' && (path.endsWith('/predictions') || path === 'predictions')) {
        const input = ((body as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown>;
        if (!input.prompt) return json(res, 422, { detail: '- input: prompt is required', status: 422 });
        const secs = Number(input.duration ?? 5);
        if (![5, 10].includes(secs)) return json(res, 422, { detail: `- input.duration: duration must be one of the following: 5, 10`, status: 422 });
        const [w, h] = input.aspect_ratio === '9:16' ? [180, 320] : input.aspect_ratio === '1:1' ? [256, 256] : [320, 180];
        const id = `pred${crypto.randomBytes(6).toString('hex')}`;
        const file = ffmpegOut(['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=24:duration=${secs}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4']);
        file.catch(() => undefined);
        const p: Pred = { id, status: 'starting', input, output: null, error: null, readyAt: Date.now() + state.clipDelayMs, file };
        predictions.set(id, p);
        return json(res, 201, predView(p, host));
      }
      const pm = /^predictions\/([^/]+)(\/cancel)?$/.exec(path);
      const p = pm ? predictions.get(pm[1]) : undefined;
      if (pm && !p) return json(res, 404, { detail: 'Not found.', status: 404 });
      if (p && pm![2] && req.method === 'POST') {
        if (p.status === 'starting' || p.status === 'processing') p.status = 'canceled';
        return json(res, 200, predView(p, host));
      }
      if (p && req.method === 'GET') {
        await advance(p, host);
        return json(res, 200, predView(p, host));
      }
      return json(res, 404, { detail: 'Not found.', status: 404 });
    }
    const file = /^\/replicate-files\/([^/.]+)\.mp4$/.exec(url);
    if (file) {
      const p = predictions.get(file[1]);
      if (!p || p.status !== 'succeeded') return json(res, 404, { detail: 'Not found.' });
      const buf = await p.file;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': buf.length });
      res.end(buf);
      return;
    }

    // ---------------- Anthropic messages (streaming) ----------------
    if (url.startsWith('/v1/messages')) {
      const b = body as { messages: { role: string; content: unknown }[]; tools?: { name: string }[]; system?: unknown; stream?: boolean };
      const blocks = opts.claude?.(b) ?? [{ type: 'text', text: 'Mock reply.' }];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const hasTool = blocks.some((x) => x.type === 'tool_use');
      send('message_start', { type: 'message_start', message: { id: `msg_mock_${seed++}`, type: 'message', role: 'assistant', model: 'mock', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      blocks.forEach((blk, index) => {
        if (blk.type === 'text') {
          send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
          for (const part of blk.text.match(/[\s\S]{1,24}/g) ?? []) send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
        } else {
          send('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: `toolu_mock_${seed++}`, name: blk.name, input: {} } });
          send('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(blk.input) } });
        }
        send('content_block_stop', { type: 'content_block_stop', index });
      });
      send('message_delta', { type: 'message_delta', delta: { stop_reason: hasTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } });
      send('message_stop', { type: 'message_stop' });
      res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `mock: no route ${url}` } }));
  });
  // ---------------- OpenAI Realtime (WebSocket) ----------------
  const sockets = new Set<Duplex>();
  server.on('upgrade', (req, socket: Duplex, head: Buffer) => {
    const u = new URL(req.url ?? '/', 'http://mock');
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((x) => x.trim());
    if (u.pathname !== '/v1/realtime' || !protocols.some((x) => /^openai-insecure-api-key\..+/.test(x))) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${accept}`, ...(protocols.includes('realtime') ? ['Sec-WebSocket-Protocol: realtime'] : []), '', ''].join('\r\n'),
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    const model = u.searchParams.get('model') ?? '';
    let buf: Buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let script = '';
    const send = (ev: Record<string, unknown>) => {
      if (!socket.destroyed) socket.write(wsFrame(1, Buffer.from(JSON.stringify(ev))));
    };
    const respond = async () => {
      const id = `resp_mock_${seed++}`;
      send({ type: 'response.created', response: { id, object: 'realtime.response', status: 'in_progress', output: [] } });
      const secs = mockSpeechSeconds(script);
      const pcm = await ffmpegOut(['-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=24000:duration=${secs.toFixed(2)}`, '-f', 's16le', '-ac', '1', '-ar', '24000']);
      for (let i = 0; i < pcm.length; i += 48000) send({ type: 'response.output_audio.delta', response_id: id, item_id: 'item_1', output_index: 0, content_index: 0, delta: pcm.subarray(i, i + 48000).toString('base64') });
      const paraphrase = state.realtimeParaphrase > 0;
      if (paraphrase) state.realtimeParaphrase--;
      const spoken = paraphrase ? 'Hello! Sure, here is a short summary of what you sent me.' : script;
      for (const part of spoken.match(/[\s\S]{1,20}/g) ?? []) send({ type: 'response.output_audio_transcript.delta', response_id: id, item_id: 'item_1', output_index: 0, content_index: 0, delta: part });
      send({ type: 'response.output_audio_transcript.done', response_id: id, item_id: 'item_1', output_index: 0, content_index: 0, transcript: spoken });
      send({ type: 'response.done', response: { id, object: 'realtime.response', status: 'completed', output: [] } });
    };
    const onMessage = (text: string) => {
      const ev = JSON.parse(text) as { type: string; session?: unknown; item?: { content?: { text?: string }[] } };
      calls.push({ path: '/v1/realtime', body: { ...ev, model } as Record<string, unknown> });
      if (ev.type === 'session.update') send({ type: 'session.updated', session: ev.session });
      else if (ev.type === 'conversation.item.create') {
        const t = ev.item?.content?.[0]?.text ?? '';
        script = (/<script>\n?([\s\S]*?)\n?<\/script>/.exec(t)?.[1] ?? t).trim();
        send({ type: 'conversation.item.created', item: ev.item });
      } else if (ev.type === 'response.create') void respond();
    };
    const parse = () => {
      while (buf.length >= 2) {
        const fin = (buf[0] & 0x80) !== 0;
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const maskAt = off;
        if (masked) off += 4;
        if (buf.length < off + len) return;
        const payload = Buffer.from(buf.subarray(off, off + len));
        if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[maskAt + (i % 4)];
        buf = buf.subarray(off + len);
        if (opcode === 8) {
          socket.end(wsFrame(8, payload.subarray(0, 2)));
          return;
        }
        if (opcode === 9) {
          socket.write(wsFrame(10, payload));
          continue;
        }
        if (opcode === 1 || opcode === 0) {
          fragments.push(payload);
          if (fin) {
            const text = Buffer.concat(fragments).toString('utf8');
            fragments = [];
            try {
              onMessage(text);
            } catch {
              send({ type: 'error', error: { type: 'invalid_request_error', message: 'mock: could not parse event' } });
            }
          }
        }
      }
    };
    socket.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      parse();
    });
    parse();
  });

  return new Promise<{ url: string; calls: MockCall[]; state: MockState; close: () => Promise<void> }>((resolve) => {
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        calls,
        state,
        close: () =>
          new Promise((r) => {
            for (const sk of sockets) sk.destroy();
            server.closeAllConnections?.();
            server.close(() => r());
          }),
      });
    });
  });
}

// Standalone mode for local end-to-end checks: `node --import tsx test/support/mock-providers.ts`
// It plays a scripted assistant that calls the chat tools, so the UI can be exercised without real keys.
if (process.argv[1]?.endsWith('mock-providers.ts')) {
  const { SITE_JSON, SLIDES_JSON, BRAND_JSON, mockVideoPlan } = await import('./fixtures.js');
  type Msg = { role: string; content: unknown };
  const textOf = (c: unknown): string =>
    typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: { type: string; text?: string }) => (b.type === 'text' ? b.text ?? '' : '')).join('\n') : '';
  const demo: ClaudeScript = (req) => {
    const r = req as typeof req & { output_config?: { format?: unknown } };
    const sys = JSON.stringify(r.system ?? '');
    if (r.output_config?.format) {
      if (sys.includes('web engineer')) return [{ type: 'text', text: JSON.stringify(SITE_JSON) }];
      if (sys.includes('presentation designer')) return [{ type: 'text', text: JSON.stringify(SLIDES_JSON) }];
      if (sys.includes('brand identity designer')) return [{ type: 'text', text: JSON.stringify(BRAND_JSON) }];
      if (sys.includes('film director')) return [{ type: 'text', text: JSON.stringify(mockVideoPlan(sys)) }];
      return [{ type: 'text', text: '{}' }];
    }
    if (!r.tools) return [{ type: 'text', text: 'A photorealistic adult lion with a golden mane resting on a rock at sunset, shallow depth of field, warm light.' }];
    const last = r.messages[r.messages.length - 1] as Msg;
    const blocks = Array.isArray(last.content) ? (last.content as { type: string; content?: string; is_error?: boolean }[]) : [];
    const results = blocks.filter((b) => b.type === 'tool_result');
    const ar = sys.includes('Modern Standard Arabic');
    if (results.length) {
      const failed = results.every((b) => b.is_error);
      if (!failed && results.some((b) => JSON.stringify(b.content ?? '').includes('generating'))) {
        return [{ type: 'text', text: ar ? 'بدأ إنشاء الفيديو — تابع التقدم في البطاقة أدناه، وسيظهر الفيديو هناك عند اكتماله.' : 'The video is being made — follow the progress in the card below; it will play there when it is finished.' }];
      }
      return [{ type: 'text', text: failed ? (ar ? 'تعذّر تنفيذ الطلب — التفاصيل في البطاقة أدناه.' : 'That did not work — see the card below.') : ar ? 'تم! النتيجة جاهزة أدناه — يمكنك المعاينة والتنزيل والتعديل.' : 'Done! The result is ready below — preview, download or edit it.' }];
    }
    const text = textOf(last.content);
    const idMatch = /selected the image media_id ([0-9a-f-]{36})/.exec(sys);
    if (idMatch || /اجعل|غير|غيّر|أضف|اضف|make it|change|add /i.test(text)) {
      return [{ type: 'tool_use', name: 'edit_image', input: { prompt: `Edit: ${text}`, ...(idMatch ? { image: idMatch[1] } : {}) } }];
    }
    if (/فيديو|فيلم|video|film/i.test(text)) {
      const seconds = Number(/call create_video now with seconds=(\d+)/.exec(sys)?.[1] ?? 20);
      return [
        { type: 'text', text: ar ? 'سأبدأ إنشاء الفيديو الآن.' : 'Starting the video now.' },
        { type: 'tool_use', name: 'create_video', input: { prompt: text, seconds } },
      ];
    }
    if (/موقع|website|landing/i.test(text)) return [{ type: 'tool_use', name: 'create_website', input: { prompt: text, kind: 'website' } }];
    if (/عرض|powerpoint|pptx|presentation/i.test(text)) return [{ type: 'tool_use', name: 'create_document', input: { type: 'pptx', prompt: text } }];
    if (/word|تقرير|report/i.test(text)) return [{ type: 'tool_use', name: 'create_document', input: { type: 'docx', prompt: text } }];
    if (/شعار|logo/i.test(text)) return [{ type: 'tool_use', name: 'create_logo', input: { name: 'Bunn', industry: 'coffee' } }];
    if (/صور|image|ارسم|draw|picture/i.test(text)) {
      return [
        { type: 'text', text: ar ? 'جارٍ إنشاء الصورة.' : 'Creating it now.' },
        { type: 'tool_use', name: 'generate_image', input: { prompt: `A photorealistic, highly detailed image: ${text}`, style: /واقع|realistic/i.test(text) ? 'realistic' : 'auto' } },
      ];
    }
    return [{ type: 'text', text: ar ? `**رد تجريبي** على: ${text}\n\n- نقطة أولى\n- نقطة ثانية\n\n\`\`\`js\nconsole.log('IDEA AI');\n\`\`\`` : `**Mock reply** to: ${text}` }];
  };
  const port = Number(process.env.MOCK_PORT ?? 8799);
  const m = await startMockProviders({ port, imageDelayMs: Number(process.env.MOCK_IMAGE_DELAY ?? 1200), claude: demo });
  console.log(`mock providers on ${m.url}`);
}
