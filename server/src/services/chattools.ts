import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { config } from '../config.js';
import { badRequest, HttpError, NotConfiguredError } from '../errors.js';
import type { AgentTool } from '../ai/agent.js';
import { IMAGE_STYLE_IDS, nearestAspect, type ImageStyle } from '../ai/images.js';
import { imageDimensions } from './imagemeta.js';
import { ENHANCE_PROMPT, runEdit, runGenerate, type EditSource, type ImageParams } from './imagejobs.js';
import { generateSite } from './sitegen.js';
import { generateOfficeContent, saveOfficeDocument, TEMPLATES, type OfficeType } from './officegen.js';
import type { DocContent, SheetContent, SlideContent } from './office.js';
import { generateBrand } from './brandgen.js';
import { addMedia, getMedia, mediaFilePath, type MediaItem } from './gallery.js';
import { publicFile, storeBuffer, type FileRow } from './files.js';
import { releaseOperation, type MeteredContext } from './quota.js';
import { db } from '../db.js';
import {
  activeJobFor, checkPlanProviders, createVideoProject, defaultSettings, startVideoJob, VIDEO_ASPECTS, VIDEO_STYLES,
  type Engine, type VideoProjectData,
} from './videogen.js';

/** Tools the chat assistant uses to produce real results (images, videos, sites, Office files, logos) inside the conversation. */

export const CHAT_ASPECTS = ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'] as const;
export type ChatAspect = (typeof CHAT_ASPECTS)[number];
export const MAX_IMAGES_PER_TURN = 4;

export type ChatToolName = 'generate_image' | 'edit_image' | 'create_video' | 'create_website' | 'create_document' | 'create_logo';

export type ChatArtifact =
  | {
      id: string;
      type: 'images';
      tool: 'generate_image' | 'edit_image';
      action: string;
      prompt: string;
      style: string;
      aspect: string;
      requested: number;
      items: MediaItem[];
      removed?: number;
    }
  | {
      id: string;
      type: 'website';
      projectId: string;
      title: string;
      summary: string;
      framework: string;
      kind: string;
      pages: string[];
      fileCount: number;
    }
  | {
      id: string;
      type: 'document';
      docType: OfficeType;
      projectId: string;
      title: string;
      outline: string[];
      count: number;
      file: ReturnType<typeof publicFile>;
    }
  | {
      id: string;
      type: 'logos';
      brandName: string;
      tagline: string;
      palette: { name: string; hex: string; usage: string }[];
      typography: { heading: string; body: string };
      items: MediaItem[];
      removed?: number;
    }
  | {
      id: string;
      type: 'video';
      projectId: string;
      jobId: string;
      title: string;
      prompt: string;
      /** Requested length (after the server limit) and the limit itself. */
      seconds: number;
      maxSeconds: number;
      limited: boolean;
      aspect: string;
      style: string;
      engine: Engine;
      voice: boolean;
      lang: 'ar' | 'en';
      images: number;
    }
  | { id: string; type: 'error'; tool: ChatToolName; code: string; message: string; setup?: boolean }
  /** On a user message: the image the user picked to edit / regenerate / enhance. */
  | { id: string; type: 'ref'; action: 'edit' | 'regenerate' | 'enhance'; items: MediaItem[]; removed?: number };

export interface ChatTurnContext {
  userId: string;
  lang: 'ar' | 'en';
  /** Files attached to the current message. */
  attachments: FileRow[];
  /** Image settings chosen in the chat composer (used when the request does not say otherwise). */
  imageDefaults: { n?: number; aspect?: ChatAspect; style?: ImageStyle };
  /** Latest image produced earlier in this chat (target of "edit it" requests). */
  lastImageId: string | null;
  send: (event: string, data: unknown) => void;
  /** Language of the user's message (a video is narrated in it). */
  contentLang?: 'ar' | 'en';
}

const SHOWN =
  'The result is already displayed to the user under your reply, with preview, download and save buttons. Do not paste links, ids or file contents, and do not describe it at length.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITABLE = /^image\/(png|jpe?g|webp)$/;

function requireImages() {
  if (!config.openai.enabled) {
    throw new NotConfiguredError('AI image generation', 'set OPENAI_API_KEY on the server (images use the OpenAI GPT Image API)');
  }
}
function requireClaude(feature: string) {
  if (!config.anthropic.enabled) throw new NotConfiguredError(feature, 'set ANTHROPIC_API_KEY on the server (see .env.example)');
}
function slug(s: string) {
  return s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'logo';
}
const clampCount = (n: number, max: number) => Math.max(1, Math.min(Math.round(n) || 1, max));

// ---- input schemas (validated before a tool runs: inputs stream without server-side validation) ----
const countSchema = z.number().int().min(1).max(4).optional();
const styleSchema = z.enum(IMAGE_STYLE_IDS).optional();
const GenerateInput = z.object({
  prompt: z.string().trim().min(2).max(4000),
  count: countSchema,
  aspect: z.enum(CHAT_ASPECTS).optional(),
  style: styleSchema,
});
const EditInput = z.object({
  prompt: z.string().trim().min(2).max(4000),
  image: z.string().trim().max(80).optional(),
  mode: z.enum(['edit', 'enhance']).optional(),
  count: countSchema,
  style: styleSchema,
});
const WebsiteInput = z.object({
  prompt: z.string().trim().min(5).max(8000),
  kind: z.enum(['website', 'landing', 'store']).optional(),
  framework: z.enum(['html', 'react']).optional(),
});
const TEMPLATE_IDS = Object.keys(TEMPLATES) as [string, ...string[]];
const DocumentInput = z.object({
  type: z.enum(['docx', 'xlsx', 'pptx']),
  prompt: z.string().trim().min(3).max(10000),
  template: z.enum(TEMPLATE_IDS).optional(),
});
const VideoInput = z.object({
  prompt: z.string().trim().min(3).max(4000),
  seconds: z.number().int().min(5).max(7200).optional(),
  aspect: z.enum(VIDEO_ASPECTS).optional(),
  style: z.enum(VIDEO_STYLES).optional(),
  voiceover: z.boolean().optional(),
  language: z.enum(['ar', 'en']).optional(),
  use_attached_images: z.boolean().optional(),
  engine: z.enum(['motion', 'clips']).optional(),
});
const clipsConfigured = () => Boolean(config.replicate.token && config.replicate.videoModel);
/** The engine a new video uses when the request does not choose one. */
export function defaultVideoEngine(): Engine {
  if (config.video.defaultEngine === 'motion') return 'motion';
  return clipsConfigured() ? 'clips' : 'motion';
}
const LogoInput = z.object({
  name: z.string().trim().min(1).max(80),
  industry: z.string().trim().max(200).optional(),
  description: z.string().trim().max(3000).optional(),
  style: z.string().trim().max(200).optional(),
});

const STYLE_HELP = 'auto (unspecified), realistic, cartoon, 3d, anime, cinematic, digital-art, watercolor, minimal, product.';

function toolError(err: unknown) {
  if (err instanceof HttpError) return { code: err.code, message: err.message };
  return { code: 'TOOL_FAILED', message: 'Something went wrong while creating this result. Please try again.' };
}

/** Runs the chat tools for one turn and collects what they produced. */
export class ChatToolbox {
  artifacts: ChatArtifact[] = [];
  calls = 0;
  ok = 0;
  failed = 0;
  imageCalls = 0;
  private imagesMade = 0;

  constructor(private ctx: ChatTurnContext) {}

  get lastImageId() {
    return this.ctx.lastImageId;
  }

  private push(a: ChatArtifact) {
    this.artifacts.push(a);
    this.ctx.send('artifact', { id: a.id, artifact: a });
  }

  private start(id: string, name: ChatToolName, input: Record<string, unknown>) {
    this.ctx.send('tool_start', { id, name, input });
  }

  private progress(id: string) {
    return (event: string, data: Record<string, unknown>) => this.ctx.send('tool_progress', { id, event, data });
  }

  /** Shared bookkeeping: success → artifact + short JSON for the model; failure → error card + error result. */
  private async exec(
    id: string,
    name: ChatToolName,
    signal: AbortSignal,
    fn: () => Promise<{ artifact: ChatArtifact; result: Record<string, unknown> }>,
  ): Promise<{ content: string; isError?: boolean }> {
    this.calls++;
    try {
      const { artifact, result } = await fn();
      this.ok++;
      this.push(artifact);
      return { content: JSON.stringify({ ok: true, ...result, note: SHOWN }) };
    } catch (err) {
      if (signal.aborted || err instanceof Anthropic.APIUserAbortError) throw err;
      const e = toolError(err);
      this.failed++;
      this.push({ id, type: 'error', tool: name, code: e.code, message: e.message, setup: e.code === 'NOT_CONFIGURED' });
      return {
        content: JSON.stringify({
          ok: false,
          error: e.code,
          message: e.message,
          note: 'Explain this briefly to the user; an error card is already shown. Do not claim the result was created.',
        }),
        isError: true,
      };
    }
  }

  private reserveImages(requested: number) {
    const room = MAX_IMAGES_PER_TURN - this.imagesMade;
    if (room <= 0) {
      throw new HttpError(429, 'TURN_LIMIT', `One message can create up to ${MAX_IMAGES_PER_TURN} images. Send another message to create more.`);
    }
    const n = clampCount(requested, room);
    this.imagesMade += n;
    return n;
  }

  generateImage(id: string, input: z.infer<typeof GenerateInput> & { smart?: boolean }, signal: AbortSignal) {
    this.imageCalls++;
    return this.exec(id, 'generate_image', signal, async () => {
      requireImages();
      const d = this.ctx.imageDefaults;
      const n = this.reserveImages(input.count ?? d.n ?? 1);
      const aspect: ChatAspect = input.aspect ?? d.aspect ?? '1:1';
      const style: ImageStyle = input.style ?? d.style ?? 'auto';
      this.start(id, 'generate_image', { prompt: input.prompt, count: n, aspect, style });
      const p: ImageParams = { prompt: input.prompt, n, aspect, style, quality: 'high', format: 'png', background: 'auto', smart: Boolean(input.smart), lang: this.ctx.lang };
      const items = await runGenerate(this.ctx.userId, 'chat', p, signal, this.progress(id));
      if (items[0]) this.ctx.lastImageId = items[0].id;
      return {
        artifact: { id, type: 'images', tool: 'generate_image', action: 'generate', prompt: input.prompt, style, aspect, requested: n, items },
        result: { images: items.map((i) => ({ media_id: i.id, width: i.meta.width, height: i.meta.height })), failed: n - items.length },
      };
    });
  }

  private editSource(ref: string | undefined): EditSource {
    const images = this.ctx.attachments.filter((f) => EDITABLE.test(f.mime));
    if (ref && UUID.test(ref)) {
      if (images.some((f) => f.id === ref)) return { fileIds: [ref] };
      getMedia(this.ctx.userId, ref);
      return { mediaId: ref };
    }
    if (images.length) return { fileIds: images.slice(0, 4).map((f) => f.id) };
    if (this.ctx.lastImageId) return { mediaId: this.ctx.lastImageId };
    if (this.ctx.attachments.some((f) => f.kind === 'image')) throw badRequest('Only PNG, JPEG or WebP images can be edited.');
    throw badRequest('There is no image to edit: attach an image or create one first.');
  }

  private sourceAspect(src: EditSource) {
    try {
      const path = src.mediaId
        ? mediaFilePath(this.ctx.userId, src.mediaId).path
        : this.ctx.attachments.find((f) => f.id === src.fileIds?.[0])?.storage_path;
      const dims = path ? imageDimensions(fs.readFileSync(path)) : null;
      return dims ? nearestAspect(dims.width, dims.height) : '1:1';
    } catch {
      return '1:1';
    }
  }

  editImage(id: string, input: z.infer<typeof EditInput>, signal: AbortSignal) {
    this.imageCalls++;
    return this.exec(id, 'edit_image', signal, async () => {
      requireImages();
      const src = this.editSource(input.image);
      const enhance = input.mode === 'enhance';
      const n = this.reserveImages(enhance ? 1 : (input.count ?? 1));
      const style: ImageStyle = input.style ?? 'auto';
      const aspect = this.sourceAspect(src);
      const action = enhance ? 'enhance' : src.fileIds ? 'reference' : 'edit';
      this.start(id, 'edit_image', { prompt: input.prompt, count: n, aspect, style, mode: action, sourceMediaId: src.mediaId ?? null });
      const items = await runEdit(
        this.ctx.userId,
        'chat',
        src,
        { prompt: enhance ? ENHANCE_PROMPT : input.prompt, n, aspect: 'auto', style, quality: 'high', format: 'png', background: 'auto', smart: false, lang: this.ctx.lang, action, hd: enhance },
        signal,
        this.progress(id),
      );
      if (items[0]) this.ctx.lastImageId = items[0].id;
      return {
        artifact: { id, type: 'images', tool: 'edit_image', action, prompt: input.prompt, style, aspect, requested: n, items },
        result: { images: items.map((i) => ({ media_id: i.id, width: i.meta.width, height: i.meta.height })), failed: n - items.length },
      };
    });
  }

  createWebsite(id: string, input: z.infer<typeof WebsiteInput>, signal: AbortSignal) {
    return this.exec(id, 'create_website', signal, async () => {
      requireClaude('AI website generation');
      const kind = input.kind ?? 'website';
      const framework = input.framework ?? 'html';
      this.start(id, 'create_website', { prompt: input.prompt, kind, framework });
      const out = await generateSite(this.ctx.userId, { prompt: input.prompt, kind, framework, lang: this.ctx.lang }, signal);
      const files = (out.project.data as { files: { path: string }[] }).files;
      const pages = files.map((f) => f.path).filter((p) => p.endsWith('.html') || /^src\/pages\//.test(p));
      return {
        artifact: { id, type: 'website', projectId: out.project.id, title: out.project.title, summary: out.summary, framework, kind, pages, fileCount: files.length },
        result: { project_id: out.project.id, title: out.project.title, files: files.map((f) => f.path) },
      };
    });
  }

  createDocument(id: string, input: z.infer<typeof DocumentInput>, signal: AbortSignal) {
    return this.exec(id, 'create_document', signal, async () => {
      requireClaude('AI document generation');
      this.start(id, 'create_document', { prompt: input.prompt, type: input.type, template: input.template ?? 'free' });
      const req = {
        type: input.type,
        prompt: input.prompt,
        template: input.template ?? 'free',
        lang: this.ctx.lang,
        fileIds: this.ctx.attachments.filter((f) => f.kind !== 'video' && f.kind !== 'audio').slice(0, 5).map((f) => f.id),
      };
      const content = await generateOfficeContent(this.ctx.userId, req, signal);
      const saved = await saveOfficeDocument(this.ctx.userId, req, content);
      let outline: string[] = [];
      let count = 0;
      if (input.type === 'pptx') {
        const c = content as SlideContent;
        outline = c.slides.map((s) => s.title).filter(Boolean);
        count = c.slides.length;
      } else if (input.type === 'xlsx') {
        const c = content as SheetContent;
        outline = c.sheets.map((s) => `${s.name} (${s.rows.length})`);
        count = c.sheets.length;
      } else {
        const c = content as DocContent;
        outline = c.blocks.filter((b) => b.kind === 'heading1' || b.kind === 'heading2').map((b) => b.text);
        count = c.blocks.length;
      }
      return {
        artifact: { id, type: 'document', docType: input.type, projectId: saved.project.id, title: content.title, outline: outline.slice(0, 14), count, file: saved.file },
        result: { project_id: saved.project.id, title: content.title, file_name: saved.file.name, outline: outline.slice(0, 14) },
      };
    });
  }

  /** Set by the chat turn: lets a video job take over the turn's AI operation (charged only if the video is finished). */
  metered: MeteredContext | null = null;
  private videoStarted = false;
  /** The video job that took over this turn's operation, if any. */
  videoJobId: string | null = null;

  createVideo(id: string, input: z.infer<typeof VideoInput>, signal: AbortSignal) {
    return this.exec(id, 'create_video', signal, async () => {
      this.start(id, 'create_video', { prompt: input.prompt, seconds: input.seconds ?? 30, aspect: input.aspect ?? '16:9', style: input.style ?? 'cinematic' });
      if (this.videoStarted) throw new HttpError(429, 'TURN_LIMIT', 'One message can start one video. Send another message for the next one.');
      const uid = this.ctx.userId;
      const busy = activeJobFor(uid);
      if (busy) {
        throw new HttpError(409, 'VIDEO_BUSY', 'You already have a video being generated. Wait for it to finish (or cancel it in the Video Generator) and try again.', {
          jobId: busy.id,
          projectId: busy.projectId,
        });
      }
      const requested = input.seconds ?? 30;
      const seconds = Math.min(Math.max(5, requested), config.video.maxSeconds);
      const lang = input.language ?? this.ctx.contentLang ?? this.ctx.lang;
      const images = input.use_attached_images ? this.ctx.attachments.filter((f) => EDITABLE.test(f.mime)).map((f) => f.id) : [];
      // Generative clips only when the server has a video model; otherwise AI images with camera motion (the card says which).
      const engine: Engine = input.engine === 'clips' && clipsConfigured() ? 'clips' : input.engine === 'motion' ? 'motion' : defaultVideoEngine();
      const settings = defaultSettings({
        lang,
        engine,
        aspect: input.aspect ?? '16:9',
        style: input.style ?? 'cinematic',
        voice: { enabled: input.voiceover ?? true, voice: lang === 'ar' ? 'onyx' : 'marin' },
        targetSeconds: seconds,
      });
      const plan = { prompt: input.prompt, lang, seconds, aspect: settings.aspect, style: settings.style, engine, imageFileIds: images };
      // Every check that can fail runs before the turn's operation is handed over.
      checkPlanProviders(uid, settings, plan);
      const title = input.prompt.replace(/\s+/g, ' ').slice(0, 60);
      const data: VideoProjectData = { kind: 'ai-video', version: 1, prompt: input.prompt, title, logline: '', styleNote: '', settings, scenes: [], output: null, lastJobId: null };
      const project = createVideoProject(uid, data);
      const opId = this.metered ? this.metered.transfer() : null;
      let job;
      try {
        job = startVideoJob(uid, project.id, { plan }, opId);
      } catch (e) {
        if (opId) releaseOperation(opId, 'failed', e instanceof Error ? e.message : 'Video could not start');
        db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(project.id, uid);
        throw e;
      }
      this.videoStarted = true;
      if (opId) this.videoJobId = job.id;
      return {
        artifact: {
          id,
          type: 'video',
          projectId: project.id,
          jobId: job.id,
          title,
          prompt: input.prompt,
          seconds,
          maxSeconds: config.video.maxSeconds,
          limited: requested > config.video.maxSeconds,
          aspect: settings.aspect,
          style: settings.style,
          engine,
          voice: settings.voice.enabled,
          lang,
          images: images.length,
        },
        result: {
          status: 'generating',
          seconds,
          ...(requested > config.video.maxSeconds
            ? { limited: `The user asked for ${requested} s; this server makes videos up to ${config.video.maxSeconds} s, so it will be ${seconds} s long. Tell the user.` }
            : {}),
          engine: engine === 'clips' ? 'generative video clips' : 'AI images with cinematic camera motion',
          ...(input.engine === 'clips' && engine !== 'clips' ? { engineNote: 'Generative clips are not configured on this server; the video uses AI images with camera motion. Tell the user.' } : {}),
          note: 'The video is being generated in the background: the card under your reply shows live progress, then the player and MP4 download. Tell the user it is being made (it can take a few minutes, longer for long videos) and that the scenes can be edited in the Video Generator. Do not claim it is finished.',
        },
      };
    });
  }

  createLogo(id: string, input: z.infer<typeof LogoInput>, signal: AbortSignal) {
    return this.exec(id, 'create_logo', signal, async () => {
      requireClaude('AI logo design');
      this.start(id, 'create_logo', { name: input.name, industry: input.industry ?? '', style: input.style ?? '' });
      const brand = await generateBrand(
        { name: input.name, industry: input.industry ?? '', description: input.description ?? '', style: input.style || 'modern, professional', lang: this.ctx.lang },
        signal,
      );
      if (!brand.logos.length) throw new HttpError(502, 'AI_INCOMPLETE', 'No usable logo was produced. Please try again.');
      const items: MediaItem[] = [];
      for (const [i, l] of brand.logos.entries()) {
        const file = storeBuffer(this.ctx.userId, Buffer.from(l.svg, 'utf8'), `${slug(brand.brandName || input.name)}-logo-${i + 1}.svg`, 'image/svg+xml', 'image');
        items.push(
          await addMedia(this.ctx.userId, file, {
            kind: 'logo',
            source: 'chat',
            prompt: `${brand.brandName} — ${l.name}: ${l.concept}`,
            meta: { brandName: brand.brandName, name: l.name, concept: l.concept, palette: brand.palette.map((p) => p.hex), width: 512, height: 512 },
            thumb: false,
          }),
        );
      }
      return {
        artifact: { id, type: 'logos', brandName: brand.brandName, tagline: brand.tagline, palette: brand.palette, typography: brand.typography, items },
        result: { brand: brand.brandName, tagline: brand.tagline, logos: brand.logos.map((l, i) => ({ media_id: items[i].id, name: l.name, concept: l.concept })) },
      };
    });
  }

  /** Tool definitions handed to the assistant model. */
  tools(): AgentTool[] {
    return [
      {
        name: 'generate_image',
        description:
          'Create brand-new images with the IDEA AI image engine; they appear in the chat with download, edit, enhance and regenerate buttons and are saved to the user\'s gallery. Use it whenever the user asks to create, draw, generate, make or design a picture, photo, illustration, poster, wallpaper, avatar or any artwork. Never answer such a request with a text description instead.',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description:
                'Detailed English description of the image: subject, setting, lighting, composition, lens or medium and mood (40-110 words). Keep every detail the user asked for; keep any text that must appear in the image verbatim, in its original language.',
            },
            count: { type: 'integer', enum: [1, 2, 3, 4], description: 'How many variations to create. Omit to use the user\'s chat setting.' },
            aspect: { type: 'string', enum: [...CHAT_ASPECTS], description: 'Aspect ratio, e.g. 16:9 for wallpapers/banners, 9:16 for stories/phone wallpapers, 1:1 for posts. Omit to use the user\'s setting.' },
            style: { type: 'string', enum: [...IMAGE_STYLE_IDS], description: `Visual style: ${STYLE_HELP} Omit to use the user's setting.` },
          },
          required: ['prompt'],
        },
        schema: GenerateInput,
        run: (input, { id, signal }) => this.generateImage(id, input as z.infer<typeof GenerateInput>, signal),
      },
      {
        name: 'edit_image',
        description:
          'Change an existing image with AI: the image(s) attached to the user\'s message, or an image created earlier in this chat. Use it for requests like "make it night", "change the background", "add a hat", "turn it into anime", or "enhance / sharpen / improve the quality" (mode "enhance").',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'English instruction describing exactly what to change and what to keep unchanged.' },
            image: {
              type: 'string',
              description: 'media_id of an image created earlier in this chat (see the notes in the conversation), or "attached" for the image(s) attached to the current message. Omit to use the attached image, otherwise the latest image of this chat.',
            },
            mode: { type: 'string', enum: ['edit', 'enhance'], description: '"enhance" = improve quality/resolution without changing the content; otherwise "edit".' },
            count: { type: 'integer', enum: [1, 2, 3, 4], description: 'Number of variations (default 1).' },
            style: { type: 'string', enum: [...IMAGE_STYLE_IDS], description: `Optional target style: ${STYLE_HELP}` },
          },
          required: ['prompt'],
        },
        schema: EditInput,
        run: (input, { id, signal }) => this.editImage(id, input as z.infer<typeof EditInput>, signal),
      },
      {
        name: 'create_video',
        description: `Make a real AI video (MP4) from a description, or from photos attached to the message: IDEA AI writes the storyboard, creates every scene (AI images animated with cinematic camera moves, or generative video clips when the server has a video model), records a voice-over in Arabic or English, adds subtitles, titles, transitions and renders the final MP4 — up to ${Math.round(config.video.maxSeconds / 60)} minutes (long videos are made scene by scene and merged). It renders in the background; the card under your reply shows live progress, then a player with MP4 and subtitle downloads. Use it for any request to make a video, film, clip, ad/commercial, explainer, tutorial, story, reel, short or trailer. For editing a video the user uploaded (trim, subtitles, transcription), recommend the Video Studio instead.`,
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: 'Complete brief in the user\'s language: subject, story or message, audience, tone, key points and anything the user specified (scenes, wording, call to action).',
            },
            seconds: { type: 'integer', description: 'Length in seconds exactly as the user asked (1 minute = 60, 10 minutes = 600). Default 30.' },
            aspect: { type: 'string', enum: [...VIDEO_ASPECTS], description: '9:16 for reels, stories, TikTok and shorts; 1:1 for square posts; otherwise 16:9.' },
            style: { type: 'string', enum: [...VIDEO_STYLES], description: 'Visual style; default cinematic.' },
            voiceover: { type: 'boolean', description: 'Narrated voice-over (default true). False when the user wants no voice.' },
            language: { type: 'string', enum: ['ar', 'en'], description: 'Language of the narration and subtitles (default: the language of the user\'s message).' },
            use_attached_images: { type: 'boolean', description: 'True when the user attached photos and wants the video made from them (one scene per photo).' },
            engine: { type: 'string', enum: ['motion', 'clips'], description: 'Omit unless the user explicitly asks: clips = generative video clips with real motion (needs the server video model), motion = AI images with camera moves.' },
          },
          required: ['prompt'],
        },
        schema: VideoInput,
        run: (input, { id, signal }) => this.createVideo(id, input as z.infer<typeof VideoInput>, signal),
      },
      {
        name: 'create_website',
        description:
          'Build a complete website project (real HTML/CSS/JS or React code, several pages) that the user can preview live, edit visually or as code, add pages to, download as ZIP and publish from the Website Builder. Use for any request to create a website, landing page, online store, portfolio or web app.',
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              description: 'Complete brief in the user\'s language: purpose, audience, pages and sections, content, style, colours and any details the user gave.',
            },
            kind: { type: 'string', enum: ['website', 'landing', 'store'], description: 'website = multi-page site (default), landing = single landing page, store = online shop.' },
            framework: { type: 'string', enum: ['html', 'react'], description: 'html (default) unless the user asks for React.' },
          },
          required: ['prompt'],
        },
        schema: WebsiteInput,
        run: (input, { id, signal }) => this.createWebsite(id, input as z.infer<typeof WebsiteInput>, signal),
      },
      {
        name: 'create_document',
        description:
          'Create a real Office file the user can download and edit: Word document (docx), Excel spreadsheet with formulas (xlsx) or PowerPoint presentation (pptx). Use for reports, CVs, letters, proposals, budgets, invoices, tables, slide decks and presentations. Files attached to the message are used as source material.',
        inputSchema: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['docx', 'xlsx', 'pptx'] },
            prompt: { type: 'string', description: 'Detailed brief in the user\'s language: topic, audience, structure, length and every detail the user gave.' },
            template: { type: 'string', enum: TEMPLATE_IDS, description: 'Optional structure: report, cv, letter, proposal (docx); budget, invoice (xlsx); pitch, training (pptx); free otherwise.' },
          },
          required: ['type', 'prompt'],
        },
        schema: DocumentInput,
        run: (input, { id, signal }) => this.createDocument(id, input as z.infer<typeof DocumentInput>, signal),
      },
      {
        name: 'create_logo',
        description:
          'Design 4 professional vector (SVG) logo concepts with a colour palette and fonts for a brand. They appear in the chat with SVG/PNG download and are saved to the gallery. Use for any logo or brand identity request.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Exact brand name to show in the logo.' },
            industry: { type: 'string', description: 'Industry or field, if known.' },
            description: { type: 'string', description: 'What the brand does, its values and anything the user asked for (symbols, colours…).' },
            style: { type: 'string', description: 'Desired style, e.g. modern minimal, luxury, playful, Arabic calligraphy.' },
          },
          required: ['name'],
        },
        schema: LogoInput,
        run: (input, { id, signal }) => this.createLogo(id, input as z.infer<typeof LogoInput>, signal),
      },
    ];
  }
}

/** Refreshes saved media in stored artifacts: items deleted from the gallery disappear from old chats. */
export function hydrateArtifacts(userId: string, artifacts: ChatArtifact[]): ChatArtifact[] {
  return artifacts.map((a) => {
    if (a.type !== 'images' && a.type !== 'logos' && a.type !== 'ref') return a;
    const items: MediaItem[] = [];
    for (const it of a.items) {
      try {
        items.push(getMedia(userId, it.id));
      } catch {
        /* deleted */
      }
    }
    return { ...a, items, removed: a.items.length - items.length };
  });
}

/** One-line notes so the model knows what earlier turns produced (and can edit those images). */
export function artifactNote(a: ChatArtifact): string {
  switch (a.type) {
    case 'images':
      return `[${a.tool === 'edit_image' ? 'Edited' : 'Created'} ${a.items.length} image(s) — media_id: ${a.items.map((i) => i.id).join(', ') || 'none'} — prompt: "${a.prompt.slice(0, 300)}"]`;
    case 'website':
      return `[Created website project "${a.title}" (project_id ${a.projectId}, ${a.fileCount} files)]`;
    case 'document':
      return `[Created ${a.docType.toUpperCase()} file "${a.file.name}" (project_id ${a.projectId})]`;
    case 'logos':
      return `[Created ${a.items.length} logo concepts for "${a.brandName}" — media_id: ${a.items.map((i) => i.id).join(', ')}]`;
    case 'video':
      return `[Started AI video "${a.title}" (${a.seconds} s, ${a.aspect}, project_id ${a.projectId}); it renders in the background and the card shows its progress]`;
    case 'error':
      return `[Tool ${a.tool} failed: ${a.code} — ${a.message}]`;
    case 'ref':
      return `[The user selected image media_id ${a.items.map((i) => i.id).join(', ') || '(deleted)'} to ${a.action}]`;
  }
}
