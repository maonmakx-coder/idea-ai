import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

function bool(v: string | undefined, def = false) {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}
function int(v: string | undefined, def: number) {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : def;
}
function hasBinary(bin: string, args: string[] = ['-version']) {
  try {
    execFileSync(bin, args, { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(process.cwd(), 'data'));
fs.mkdirSync(dataDir, { recursive: true });

const isProd = process.env.NODE_ENV === 'production';
const sessionSecret = process.env.SESSION_SECRET ?? '';
if (isProd && sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be set (32+ chars) in production');
}

export const config = {
  isProd,
  port: int(process.env.PORT, 8787),
  appUrl: (process.env.APP_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  publicSiteBaseUrl: (process.env.PUBLIC_SITE_BASE_URL ?? process.env.APP_URL ?? 'http://localhost:8787').replace(/\/$/, ''),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? process.env.APP_URL ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean),
  dataDir,
  uploadsDir: path.join(dataDir, 'uploads'),
  dbFile: path.join(dataDir, 'idea-ai.db'),
  sessionSecret: sessionSecret || 'dev-only-insecure-secret-change-me-please-0000',
  sessionDays: 30,
  adminEmails: (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),

  quota: {
    freeOps: int(process.env.FREE_OPS_PER_WINDOW, 5),
    premiumOps: int(process.env.PREMIUM_OPS_PER_WINDOW, 300),
    windowMs: int(process.env.QUOTA_WINDOW_HOURS, 12) * 60 * 60 * 1000,
    reservationTtlMs: 15 * 60 * 1000,
  },

  anthropic: {
    enabled: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
    model: process.env.ANTHROPIC_MODEL ?? 'claude-opus-5-5',
  },
  openai: {
    enabled: Boolean(process.env.OPENAI_API_KEY),
    // gpt-image-1 was shut down on 2026-10-23; default to a current GPT Image model.
    imageModel: process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.5-flare',
    transcribeModel: process.env.OPENAI_TRANSCRIBE_MODEL ?? 'whisper-1',
    // The Speech API TTS models shut down on 2027-01-06; after that date the Realtime voice model is the default.
    ttsModel: process.env.OPENAI_TTS_MODEL || (Date.now() >= Date.UTC(2027, 0, 6) ? 'gpt-realtime-2.1-mini' : 'gpt-4o-mini-tts'),
    realtimeTtsModel: process.env.OPENAI_REALTIME_TTS_MODEL || 'gpt-realtime-2.1-mini',
    /** Optional explicit Realtime WebSocket URL (otherwise derived from the API base URL). */
    realtimeUrl: process.env.OPENAI_REALTIME_URL ?? '',
  },
  removeBg: { apiKey: process.env.REMOVEBG_API_KEY ?? '' },
  replicate: {
    token: process.env.REPLICATE_API_TOKEN ?? '',
    videoModel: process.env.REPLICATE_VIDEO_MODEL ?? '',
    videoBgModel: process.env.REPLICATE_VIDEO_BG_MODEL ?? '',
    apiBase: (process.env.REPLICATE_API_BASE || 'https://api.replicate.com').replace(/\/$/, ''),
    pollMs: int(process.env.REPLICATE_POLL_MS, 3000),
  },
  /** AI video generator (scene pipeline). */
  video: {
    maxSeconds: Math.min(1800, Math.max(10, int(process.env.VIDEO_MAX_SECONDS, 600))),
    maxScenes: Math.min(200, Math.max(1, int(process.env.VIDEO_MAX_SCENES, 120))),
    parallelJobs: Math.max(1, int(process.env.VIDEO_PARALLEL_JOBS, 1)),
    imageConcurrency: Math.max(1, int(process.env.VIDEO_IMAGE_CONCURRENCY, 3)),
    clipConcurrency: Math.max(1, int(process.env.VIDEO_CLIP_CONCURRENCY, 2)),
    voiceConcurrency: Math.max(1, int(process.env.VIDEO_VOICE_CONCURRENCY, 4)),
    /** 'clips' (generative video model) or 'motion' (AI images + camera motion) when the request does not say. */
    defaultEngine: process.env.VIDEO_DEFAULT_ENGINE ?? '',
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID ?? '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
    get enabled() {
      return Boolean(this.projectId && this.clientEmail && this.privateKey);
    },
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY ?? '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    priceMonthly: process.env.STRIPE_PRICE_MONTHLY ?? '',
    priceYearly: process.env.STRIPE_PRICE_YEARLY ?? '',
    automaticTax: bool(process.env.STRIPE_AUTOMATIC_TAX),
    get enabled() {
      return Boolean(this.secretKey);
    },
    get testMode() {
      return this.secretKey.startsWith('sk_test_') || this.secretKey.startsWith('rk_test_');
    },
  },
  smtp: {
    url: process.env.SMTP_URL ?? '',
    from: process.env.MAIL_FROM ?? 'IDEA AI <no-reply@idea-ai.local>',
  },
  tools: {
    ffmpeg: hasBinary(process.env.FFMPEG_PATH ?? 'ffmpeg'),
    ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
    dotnet: hasBinary('dotnet', ['--version']),
    serverBuilds: bool(process.env.ENABLE_SERVER_BUILDS),
  },
};

fs.mkdirSync(config.uploadsDir, { recursive: true });

export const PLANS = {
  monthly: { id: 'monthly', amountUsd: 10, interval: 'month' as const, lookupKey: 'idea_ai_monthly' },
  yearly: { id: 'yearly', amountUsd: 125, interval: 'year' as const, lookupKey: 'idea_ai_yearly' },
};
export type PlanId = keyof typeof PLANS;
