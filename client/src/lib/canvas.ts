export interface DesignElement {
  id: string;
  type: 'text' | 'rect' | 'circle' | 'image';
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontSize: number;
  fontWeight: string;
  fontFamily: string;
  color: string;
  fill: string;
  align: 'left' | 'center' | 'right';
  radius: number;
  opacity: number;
  src?: string;
}

export interface Design {
  width: number;
  height: number;
  background: { color1: string; color2: string; angle: number; imageUrl?: string; imageOpacity?: number };
  elements: DesignElement[];
}

export const FORMATS = [
  { id: 'instagram-post', w: 1080, h: 1080, en: 'Instagram post', ar: 'منشور إنستغرام' },
  { id: 'instagram-story', w: 1080, h: 1920, en: 'Story / Reel cover', ar: 'ستوري / غلاف ريلز' },
  { id: 'facebook-ad', w: 1200, h: 628, en: 'Facebook / web ad', ar: 'إعلان فيسبوك / ويب' },
  { id: 'youtube-thumb', w: 1280, h: 720, en: 'YouTube thumbnail', ar: 'صورة مصغرة يوتيوب' },
  { id: 'banner', w: 1500, h: 500, en: 'Banner / cover', ar: 'بنر / غلاف' },
  { id: 'business-card', w: 1050, h: 600, en: 'Business card', ar: 'بطاقة عمل' },
  { id: 'flyer', w: 1240, h: 1754, en: 'Flyer / brochure (A5)', ar: 'نشرة / بروشور (A5)' },
  { id: 'poster', w: 1414, h: 2000, en: 'Poster (A-series)', ar: 'ملصق' },
] as const;

export const FONTS = ['Cairo', 'Tajawal', 'Inter', 'Poppins', 'Montserrat', 'Playfair Display', 'Amiri', 'Roboto'];

const imgCache = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(src: string) {
  let p = imgCache.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
    imgCache.set(src, p);
  }
  return p;
}

let fontsLoaded = new Set<string>();
export async function ensureFonts(families: string[]) {
  const missing = families.filter((f) => !fontsLoaded.has(f));
  if (!missing.length) return;
  const href = `https://fonts.googleapis.com/css2?${missing.map((f) => `family=${f.replace(/ /g, '+')}:wght@400;600;700;800`).join('&')}&display=swap`;
  if (!document.querySelector(`link[href="${href}"]`)) {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  }
  await Promise.all(missing.flatMap((f) => ['400', '700', '800'].map((w) => document.fonts.load(`${w} 32px "${f}"`).catch(() => null))));
  fontsLoaded = new Set([...fontsLoaded, ...missing]);
}

const isRtl = (s: string) => /[֐-ࣿ]/.test(s);

export function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line);
        line = w;
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

const fontOf = (e: DesignElement) => `${e.fontWeight} ${e.fontSize}px "${e.fontFamily}", "Cairo", sans-serif`;

/** Renders the design; returns measured element heights (text boxes grow with content). */
export async function renderDesign(canvas: HTMLCanvasElement, d: Design, scale = 1, selectedId?: string | null) {
  canvas.width = Math.round(d.width * scale);
  canvas.height = Math.round(d.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const a = ((d.background.angle ?? 135) * Math.PI) / 180;
  const cx = d.width / 2;
  const cy = d.height / 2;
  const r = Math.hypot(d.width, d.height) / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  g.addColorStop(0, d.background.color1 || '#ffffff');
  g.addColorStop(1, d.background.color2 || d.background.color1 || '#ffffff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, d.width, d.height);
  if (d.background.imageUrl) {
    try {
      const img = await loadImage(d.background.imageUrl);
      const s = Math.max(d.width / img.width, d.height / img.height);
      ctx.globalAlpha = d.background.imageOpacity ?? 1;
      ctx.drawImage(img, (d.width - img.width * s) / 2, (d.height - img.height * s) / 2, img.width * s, img.height * s);
      ctx.globalAlpha = 1;
    } catch {
      /* ignore broken image */
    }
  }
  const heights: Record<string, number> = {};
  for (const e of d.elements) {
    ctx.globalAlpha = e.opacity ?? 1;
    if (e.type === 'rect') {
      ctx.fillStyle = e.fill;
      ctx.beginPath();
      ctx.roundRect(e.x, e.y, e.w, e.h, e.radius || 0);
      ctx.fill();
    } else if (e.type === 'circle') {
      ctx.fillStyle = e.fill;
      ctx.beginPath();
      ctx.ellipse(e.x + e.w / 2, e.y + e.h / 2, e.w / 2, e.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (e.type === 'image' && e.src) {
      try {
        const img = await loadImage(e.src);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(e.x, e.y, e.w, e.h, e.radius || 0);
        ctx.clip();
        const s = Math.max(e.w / img.width, e.h / img.height);
        ctx.drawImage(img, e.x + (e.w - img.width * s) / 2, e.y + (e.h - img.height * s) / 2, img.width * s, img.height * s);
        ctx.restore();
      } catch {
        /* ignore */
      }
    } else if (e.type === 'text') {
      ctx.font = fontOf(e);
      ctx.fillStyle = e.color;
      const rtl = isRtl(e.text);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.textBaseline = 'top';
      const lines = wrapLines(ctx, e.text, e.w);
      const lh = e.fontSize * 1.3;
      const tx = e.align === 'center' ? e.x + e.w / 2 : e.align === 'right' ? e.x + e.w : e.x;
      ctx.textAlign = e.align; // 'left' | 'center' | 'right' are absolute in canvas, independent of direction
      lines.forEach((l, i) => ctx.fillText(l, tx, e.y + i * lh));
      heights[e.id] = lines.length * lh;
    }
    ctx.globalAlpha = 1;
    if (selectedId === e.id) {
      ctx.strokeStyle = '#8b5cf6';
      ctx.lineWidth = 3 / scale;
      ctx.setLineDash([8 / scale, 6 / scale]);
      ctx.strokeRect(e.x - 4, e.y - 4, e.w + 8, (e.type === 'text' ? heights[e.id] : e.h) + 8);
      ctx.setLineDash([]);
    }
  }
  return heights;
}

const escXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

async function toDataUrl(src: string) {
  if (src.startsWith('data:')) return src;
  const blob = await (await fetch(src)).blob();
  return new Promise<string>((res) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.readAsDataURL(blob);
  });
}

/** Vector SVG export (text stays editable). */
export async function designToSvg(d: Design) {
  const measure = document.createElement('canvas').getContext('2d')!;
  const families = [...new Set(d.elements.filter((e) => e.type === 'text').map((e) => e.fontFamily))];
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${d.width}" height="${d.height}" viewBox="0 0 ${d.width} ${d.height}">`,
    `<defs><style>@import url('https://fonts.googleapis.com/css2?${families.map((f) => `family=${f.replace(/ /g, '+')}:wght@400;600;700;800`).join('&')}&amp;display=swap');</style>`,
    `<linearGradient id="bg" gradientTransform="rotate(${(d.background.angle ?? 135) - 90} .5 .5)"><stop offset="0" stop-color="${d.background.color1}"/><stop offset="1" stop-color="${d.background.color2 || d.background.color1}"/></linearGradient></defs>`,
    `<rect width="100%" height="100%" fill="url(#bg)"/>`,
  ];
  if (d.background.imageUrl) parts.push(`<image href="${await toDataUrl(d.background.imageUrl)}" width="${d.width}" height="${d.height}" preserveAspectRatio="xMidYMid slice" opacity="${d.background.imageOpacity ?? 1}"/>`);
  for (const e of d.elements) {
    const op = `opacity="${e.opacity ?? 1}"`;
    if (e.type === 'rect') parts.push(`<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.radius || 0}" fill="${e.fill}" ${op}/>`);
    else if (e.type === 'circle') parts.push(`<ellipse cx="${e.x + e.w / 2}" cy="${e.y + e.h / 2}" rx="${e.w / 2}" ry="${e.h / 2}" fill="${e.fill}" ${op}/>`);
    else if (e.type === 'image' && e.src) parts.push(`<image href="${await toDataUrl(e.src)}" x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" preserveAspectRatio="xMidYMid slice" ${op}/>`);
    else if (e.type === 'text') {
      measure.font = fontOf(e);
      const lines = wrapLines(measure, e.text, e.w);
      const rtl = isRtl(e.text);
      // SVG text-anchor is relative to direction: in RTL "start" is the right edge.
      const anchor = e.align === 'center' ? 'middle' : (e.align === 'right') !== rtl ? 'end' : 'start';
      const x = e.align === 'center' ? e.x + e.w / 2 : e.align === 'right' ? e.x + e.w : e.x;
      parts.push(
        `<text x="${x}" y="${e.y}" font-family="${escXml(e.fontFamily)}, Cairo, sans-serif" font-size="${e.fontSize}" font-weight="${e.fontWeight}" fill="${e.color}" text-anchor="${anchor}" direction="${rtl ? 'rtl' : 'ltr'}" dominant-baseline="hanging" ${op}>` +
          lines.map((l, i) => `<tspan x="${x}" dy="${i === 0 ? 0 : e.fontSize * 1.3}">${escXml(l)}</tspan>`).join('') +
          `</text>`,
      );
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

export const newId = () => Math.random().toString(36).slice(2, 10);
