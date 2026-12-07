import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import multer from 'multer';
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { HttpError } from './errors.js';
import { loadUser, originGuard, requireAdmin, requireAuth } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { accountRouter } from './routes/account.js';
import { projectsRouter } from './routes/projects.js';
import { filesRouter } from './routes/files.js';
import { chatRouter } from './routes/chat.js';
import { websiteRouter } from './routes/website.js';
import { sitesRouter } from './routes/sites.js';
import { githubRouter } from './routes/github.js';
import { imagesRouter } from './routes/images.js';
import { galleryRouter } from './routes/gallery.js';
import { designRouter } from './routes/design.js';
import { videoRouter } from './routes/video.js';
import { videogenRouter } from './routes/videogen.js';
import { officeRouter } from './routes/office.js';
import { windowsRouter } from './routes/windows.js';
import { codeRouter } from './routes/code.js';
import { billingRouter, webhookHandler } from './routes/billing.js';
import { adminRouter } from './routes/admin.js';

const PREVIEW_FRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
addEventListener('message', function (e) {
  if (e.source !== parent || !e.data || e.data.__ideaRender !== true) return;
  document.open(); document.write(String(e.data.html)); document.close();
});
parent.postMessage({ __idea: true, type: 'frame-ready' }, '*');
</script></body></html>`;

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Published user sites: own CSP (sandboxed), mounted before global security headers.
  app.use('/sites', sitesRouter);
  // Preview host document for generated code. An iframe's srcdoc would inherit the app's strict CSP and block
  // the user's inline scripts, so previews load this page instead: its own CSP sandboxes it to an opaque origin
  // (no cookies, storage or same-origin access) and it renders whatever HTML the parent posts to it.
  app.get('/api/preview-frame', (_req, res) => {
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups',
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(PREVIEW_FRAME_HTML);
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", 'https://apis.google.com', 'https://www.gstatic.com'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          mediaSrc: ["'self'", 'blob:', 'data:'],
          connectSrc: ["'self'", 'https://*.googleapis.com', 'https://*.firebaseapp.com', 'https://cdn.jsdelivr.net', 'https://esm.sh'],
          frameSrc: ["'self'", 'blob:', 'https://*.firebaseapp.com', 'https://checkout.stripe.com'],
          workerSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Stripe webhook needs the raw body, so it is registered before the JSON parser.
  app.post('/api/billing/webhook', ...webhookHandler);

  app.use(express.json({ limit: '12mb' }));
  app.use(cookieParser());
  app.use(originGuard);
  app.use(loadUser);

  const apiLimiter = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false });
  const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
  app.use('/api', apiLimiter);
  app.use(['/api/auth/login', '/api/auth/register'], authLimiter);

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/status', (_req, res) => {
    res.json({
      ai: { text: config.anthropic.enabled, images: config.openai.enabled, audio: config.openai.enabled, removeBg: Boolean(config.removeBg.apiKey), video: Boolean(config.replicate.token && config.replicate.videoModel), videoMotion: Boolean(config.openai.enabled && config.tools.ffmpeg), videoMaxSeconds: config.video.maxSeconds, imageModel: config.openai.enabled ? config.openai.imageModel : null },
      tools: { ffmpeg: config.tools.ffmpeg, dotnet: config.tools.dotnet, serverBuilds: config.tools.serverBuilds },
      auth: { google: config.firebase.enabled },
      payments: { enabled: config.stripe.enabled, testMode: config.stripe.testMode, webhook: Boolean(config.stripe.webhookSecret) },
      quota: { freeOps: config.quota.freeOps, windowHours: config.quota.windowMs / 3600_000, premiumOps: config.quota.premiumOps },
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/account', requireAuth, accountRouter);
  app.use('/api/projects', requireAuth, projectsRouter);
  app.use('/api/files', requireAuth, filesRouter);
  app.use('/api/chat', requireAuth, chatRouter);
  app.use('/api/website', requireAuth, websiteRouter);
  app.use('/api/github', requireAuth, githubRouter);
  app.use('/api/design', requireAuth, designRouter);
  app.use('/api/images', requireAuth, imagesRouter);
  app.use('/api/gallery', requireAuth, galleryRouter);
  app.use('/api/video', requireAuth, videoRouter);
  app.use('/api/videogen', requireAuth, videogenRouter);
  app.use('/api/office', requireAuth, officeRouter);
  app.use('/api/windows', requireAuth, windowsRouter);
  app.use('/api/code', requireAuth, codeRouter);
  app.use('/api/admin', requireAdmin, adminRouter);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'API route not found')));

  // Serve the built client in production.
  const clientDist = path.resolve(process.cwd(), process.env.CLIENT_DIST ?? '../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    app.get('/{*any}', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return res.end();
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.details } });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: { code: 'UPLOAD_ERROR', message: err.message } });
    }
    if (err instanceof Anthropic.APIUserAbortError) {
      return res.status(499).json({ error: { code: 'CANCELLED', message: 'Request cancelled' } });
    }
    const e = err as { type?: string; message?: string; statusCode?: number; raw?: { message?: string } };
    if (e?.type?.startsWith?.('Stripe')) {
      console.error('[stripe]', e.message);
      return res.status(e.statusCode && e.statusCode < 500 ? 400 : 502).json({ error: { code: 'PAYMENT_PROVIDER', message: e.raw?.message ?? e.message ?? 'Payment provider error' } });
    }
    if ((err as { type?: string })?.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request body too large' } });
    }
    console.error(err);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}
