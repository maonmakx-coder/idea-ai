import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import { parse } from '../validate.js';
import { badRequest } from '../errors.js';
import { runAiOperation } from '../services/quota.js';
import { getUserFile, publicFile, storeBuffer } from '../services/files.js';
import { editImage, generateImage, removeBackground, type ImageSize } from '../ai/media.js';
import { generateJSON, langInstruction, S } from '../ai/claude.js';

export const designRouter = Router();

const size = z.enum(['1024x1024', '1536x1024', '1024x1536']).default('1024x1024');
const STYLES: Record<string, string> = {
  none: '',
  photo: 'Photorealistic, professional photography, natural lighting, high detail.',
  illustration: 'Clean modern vector illustration, flat colours, crisp shapes.',
  '3d': '3D render, soft studio lighting, high quality materials.',
  minimal: 'Minimalist, lots of negative space, elegant composition.',
  ad: 'Professional advertising creative, bold composition, space for headline text.',
};

designRouter.post('/image', async (req, res) => {
  const b = parse(z.object({ prompt: z.string().trim().min(3).max(4000), size, style: z.string().default('none') }), req.body);
  const buf = await runAiOperation(req, res, { tool: 'design', action: 'image' }, (signal) =>
    generateImage(`${b.prompt}\n${STYLES[b.style] ?? ''}`.trim(), b.size as ImageSize, signal),
  );
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'ai-image.png', 'image/png', 'image')) });
});

designRouter.post('/product', async (req, res) => {
  const b = parse(
    z.object({ prompt: z.string().trim().min(3).max(3000), fileId: z.string().uuid().optional(), size, scene: z.string().max(200).default('clean white studio background') }),
    req.body,
  );
  const prompt = `Professional e-commerce product photograph. ${b.prompt}. Scene: ${b.scene}. Studio lighting, sharp focus, realistic shadows, high-end commercial look.`;
  const buf = await runAiOperation(req, res, { tool: 'design', action: 'product' }, async (signal) => {
    if (b.fileId) {
      const f = getUserFile(req.user!.id, b.fileId);
      if (f.kind !== 'image') throw badRequest('Please choose an image file');
      return editImage(fs.readFileSync(f.storage_path), f.mime, prompt, b.size as ImageSize, signal);
    }
    return generateImage(prompt, b.size as ImageSize, signal);
  });
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'product.png', 'image/png', 'image')) });
});

designRouter.post('/edit', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid(), prompt: z.string().trim().min(3).max(3000), size }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  if (f.kind !== 'image') throw badRequest('Please choose an image file');
  const buf = await runAiOperation(req, res, { tool: 'design', action: 'edit' }, (signal) =>
    editImage(fs.readFileSync(f.storage_path), f.mime, b.prompt, b.size as ImageSize, signal),
  );
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'edited.png', 'image/png', 'image')) });
});

designRouter.post('/remove-bg', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid() }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  if (f.kind !== 'image') throw badRequest('Please choose an image file');
  const buf = await runAiOperation(req, res, { tool: 'design', action: 'remove-bg' }, (signal) =>
    removeBackground(fs.readFileSync(f.storage_path), f.mime, signal),
  );
  res.json({ file: publicFile(storeBuffer(req.user!.id, buf, 'no-background.png', 'image/png', 'image')) });
});

/** Strips anything executable from AI-produced SVG. */
export function sanitizeSvg(svg: string) {
  let s = svg.trim();
  const start = s.indexOf('<svg');
  const end = s.lastIndexOf('</svg>');
  if (start < 0 || end < 0) return '';
  s = s.slice(start, end + 6);
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/(href|xlink:href)\s*=\s*("|')\s*(javascript:|data:text|https?:)[^"']*\2/gi, '');
  if (!/xmlns=/.test(s)) s = s.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  return s;
}

const BRAND_SCHEMA = S.obj({
  brandName: S.str(),
  tagline: S.str(),
  logos: S.arr(S.obj({ name: S.str(), concept: S.str(), svg: S.str('complete standalone SVG, viewBox 0 0 512 512') })),
  palette: S.arr(S.obj({ name: S.str(), hex: S.str(), usage: S.str() })),
  typography: S.obj({ heading: S.str('Google Font family'), body: S.str('Google Font family') }),
  voice: S.str('brand voice description'),
  guidelines: S.arr(S.str()),
});

designRouter.post('/brand', async (req, res) => {
  const b = parse(
    z.object({
      name: z.string().trim().min(1).max(80),
      industry: z.string().trim().max(200).default(''),
      description: z.string().trim().max(3000).default(''),
      style: z.string().max(200).default('modern, professional'),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  type Brand = { brandName: string; tagline: string; logos: { name: string; concept: string; svg: string }[]; palette: unknown[]; typography: unknown; voice: string; guidelines: string[] };
  const brand = await runAiOperation(req, res, { tool: 'design', action: 'brand' }, (signal) =>
    generateJSON<Brand>({
      system: `You are a world-class brand identity designer. Create 4 distinct, professional logo concepts as clean SVG (vector shapes, gradients allowed, text as <text> using common fonts, no external images, no scripts). Each logo must look polished and balanced inside viewBox 0 0 512 512. Provide a harmonious palette of 5-6 colours. ${langInstruction(b.lang)} Keep the brand name exactly as given in the logos.`,
      messages: [{ role: 'user', content: `Brand name: ${b.name}\nIndustry: ${b.industry}\nDescription: ${b.description}\nStyle: ${b.style}` }],
      schema: BRAND_SCHEMA,
      signal,
    }),
  );
  brand.logos = brand.logos.map((l) => ({ ...l, svg: sanitizeSvg(l.svg) })).filter((l) => l.svg);
  res.json({ brand });
});

const EL = S.obj({
  type: S.enm(['text', 'rect', 'circle']),
  x: S.num(),
  y: S.num(),
  w: S.num(),
  h: S.num(),
  text: S.str('text content, empty for shapes'),
  fontSize: S.num(),
  fontWeight: S.enm(['400', '600', '700', '800']),
  fontFamily: S.str('Cairo, Tajawal, Inter, Poppins, Playfair Display or Montserrat'),
  color: S.str('hex text colour'),
  fill: S.str('hex fill for shapes, or "transparent"'),
  align: S.enm(['left', 'center', 'right']),
  radius: S.num(),
  opacity: S.num(),
});
const LAYOUT_SCHEMA = S.obj({
  title: S.str(),
  background: S.obj({ color1: S.str(), color2: S.str(), angle: S.num() }),
  elements: S.arr(EL),
  imagePrompt: S.str('optional prompt for a supporting image, empty if none'),
});

designRouter.post('/layout', async (req, res) => {
  const b = parse(
    z.object({
      format: z.string().max(60),
      width: z.number().int().min(100).max(4000),
      height: z.number().int().min(100).max(4000),
      prompt: z.string().trim().min(3).max(3000),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const layout = await runAiOperation(req, res, { tool: 'design', action: `layout:${b.format}` }, (signal) =>
    generateJSON({
      system: `You are an expert graphic designer producing layered layouts for a canvas editor. Canvas is ${b.width}x${b.height}px; coordinates are top-left based in pixels. Create a striking, balanced ${b.format} design: strong headline, supporting text, call to action, decorative shapes. Keep all elements inside the canvas with comfortable margins. Text boxes: w is max line width, h approximate height; fontSize must fit. Use high contrast. ${langInstruction(b.lang)} For Arabic text use Cairo or Tajawal fonts and align right.`,
      messages: [{ role: 'user', content: b.prompt }],
      schema: LAYOUT_SCHEMA,
      signal,
    }),
  );
  res.json({ layout });
});
