import { generateJSON, langInstruction, S } from '../ai/claude.js';

/** Brand identity / logo generation shared by the Design tool, the Logo Maker and the chat assistant. */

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

export const BRAND_SCHEMA = S.obj({
  brandName: S.str(),
  tagline: S.str(),
  logos: S.arr(S.obj({ name: S.str(), concept: S.str(), svg: S.str('complete standalone SVG, viewBox 0 0 512 512') })),
  palette: S.arr(S.obj({ name: S.str(), hex: S.str(), usage: S.str() })),
  typography: S.obj({ heading: S.str('Google Font family'), body: S.str('Google Font family') }),
  voice: S.str('brand voice description'),
  guidelines: S.arr(S.str()),
});

export interface BrandRequest {
  name: string;
  industry: string;
  description: string;
  style: string;
  lang: 'ar' | 'en';
}
export interface BrandLogo {
  name: string;
  concept: string;
  svg: string;
}
export interface Brand {
  brandName: string;
  tagline: string;
  logos: BrandLogo[];
  palette: { name: string; hex: string; usage: string }[];
  typography: { heading: string; body: string };
  voice: string;
  guidelines: string[];
}

export async function generateBrand(b: BrandRequest, signal: AbortSignal): Promise<Brand> {
  const brand = await generateJSON<Brand>({
    system: `You are a world-class brand identity designer. Create 4 distinct, professional logo concepts as clean SVG (vector shapes, gradients allowed, text as <text> using common fonts, no external images, no scripts). Each logo must look polished and balanced inside viewBox 0 0 512 512. Provide a harmonious palette of 5-6 colours. ${langInstruction(b.lang)} Keep the brand name exactly as given in the logos.`,
    messages: [{ role: 'user', content: `Brand name: ${b.name}\nIndustry: ${b.industry}\nDescription: ${b.description}\nStyle: ${b.style}` }],
    schema: BRAND_SCHEMA,
    signal,
  });
  brand.logos = brand.logos.map((l) => ({ ...l, svg: sanitizeSvg(l.svg) })).filter((l) => l.svg);
  return brand;
}
