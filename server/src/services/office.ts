import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import PptxGenJSImport from 'pptxgenjs';

// pptxgenjs ships CJS typings; normalise the default export for NodeNext.
const PptxGenJS = PptxGenJSImport as unknown as typeof PptxGenJSImport.default;
import { S } from '../ai/claude.js';

/* ---------- Schemas (shared by AI generation and user edits) ---------- */

export interface DocBlock {
  kind: 'heading1' | 'heading2' | 'heading3' | 'paragraph' | 'bullets' | 'numbered' | 'table' | 'quote';
  text: string;
  items: string[];
  rows: string[][];
}
export interface DocContent {
  title: string;
  subtitle: string;
  blocks: DocBlock[];
}
export const DOC_SCHEMA = S.obj({
  title: S.str(),
  subtitle: S.str('may be empty'),
  blocks: S.arr(
    S.obj({
      kind: S.enm(['heading1', 'heading2', 'heading3', 'paragraph', 'bullets', 'numbered', 'table', 'quote']),
      text: S.str('text for headings/paragraphs/quotes; empty otherwise'),
      items: S.arr(S.str()),
      rows: S.arr(S.arr(S.str())),
    }),
  ),
});

export interface SheetContent {
  title: string;
  sheets: { name: string; columns: { header: string; width: number }[]; rows: string[][]; freezeHeader: boolean }[];
}
export const SHEET_SCHEMA = S.obj({
  title: S.str(),
  sheets: S.arr(
    S.obj({
      name: S.str('max 31 chars'),
      columns: S.arr(S.obj({ header: S.str(), width: S.num() })),
      rows: S.arr(S.arr(S.str('cell value; numbers as plain digits; formulas start with = and use A1 references (header is row 1)'))),
      freezeHeader: S.bool(),
    }),
  ),
});

export interface SlideContent {
  title: string;
  subtitle: string;
  theme: { primary: string; accent: string; background: string; text: string };
  slides: {
    layout: 'title' | 'bullets' | 'two-column' | 'quote' | 'stats' | 'section';
    title: string;
    bullets: string[];
    left: string[];
    right: string[];
    stats: { label: string; value: string }[];
    notes: string;
  }[];
}
export const SLIDES_SCHEMA = S.obj({
  title: S.str(),
  subtitle: S.str(),
  theme: S.obj({ primary: S.str('hex'), accent: S.str('hex'), background: S.str('hex'), text: S.str('hex') }),
  slides: S.arr(
    S.obj({
      layout: S.enm(['title', 'bullets', 'two-column', 'quote', 'stats', 'section']),
      title: S.str(),
      bullets: S.arr(S.str()),
      left: S.arr(S.str()),
      right: S.arr(S.str()),
      stats: S.arr(S.obj({ label: S.str(), value: S.str() })),
      notes: S.str('speaker notes'),
    }),
  ),
});

const isRtl = (s: string) => /[֐-ࣿ]/.test(s);

/* ---------- DOCX ---------- */

export async function buildDocx(c: DocContent): Promise<Buffer> {
  const rtl = isRtl(c.title + c.blocks.map((b) => b.text).join(''));
  const run = (text: string, opts: { bold?: boolean; size?: number; color?: string; italics?: boolean } = {}) =>
    new TextRun({ text, rightToLeft: rtl, font: rtl ? 'Arial' : 'Calibri', ...opts });
  const p = (children: TextRun[], extra: Record<string, unknown> = {}) =>
    new Paragraph({ children, bidirectional: rtl, alignment: rtl ? AlignmentType.RIGHT : AlignmentType.LEFT, spacing: { after: 120 }, ...extra });

  const children: (Paragraph | Table)[] = [
    new Paragraph({ children: [run(c.title, { bold: true, size: 44, color: '1E1B4B' })], heading: HeadingLevel.TITLE, bidirectional: rtl, alignment: AlignmentType.CENTER, spacing: { after: 200 } }),
  ];
  if (c.subtitle) children.push(new Paragraph({ children: [run(c.subtitle, { size: 26, color: '6B7280' })], alignment: AlignmentType.CENTER, bidirectional: rtl, spacing: { after: 360 } }));

  for (const b of c.blocks) {
    switch (b.kind) {
      case 'heading1':
      case 'heading2':
      case 'heading3': {
        const level = { heading1: HeadingLevel.HEADING_1, heading2: HeadingLevel.HEADING_2, heading3: HeadingLevel.HEADING_3 }[b.kind];
        const size = { heading1: 32, heading2: 28, heading3: 24 }[b.kind];
        children.push(p([run(b.text, { bold: true, size, color: '4C1D95' })], { heading: level, spacing: { before: 240, after: 120 } }));
        break;
      }
      case 'paragraph':
        children.push(p([run(b.text, { size: 22 })]));
        break;
      case 'quote':
        children.push(p([run(b.text, { italics: true, size: 22, color: '4B5563' })], { indent: { left: 400, right: 400 } }));
        break;
      case 'bullets':
      case 'numbered':
        b.items.forEach((item, i) =>
          children.push(p([run(`${b.kind === 'numbered' ? `${i + 1}. ` : '• '}${item}`, { size: 22 })], { indent: rtl ? { right: 360 } : { left: 360 } })),
        );
        break;
      case 'table': {
        if (!b.rows.length) break;
        const cols = Math.max(...b.rows.map((r) => r.length));
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            visuallyRightToLeft: rtl,
            rows: b.rows.map(
              (r, ri) =>
                new TableRow({
                  tableHeader: ri === 0,
                  children: Array.from({ length: cols }, (_, ci) =>
                    new TableCell({
                      shading: ri === 0 ? { type: ShadingType.CLEAR, fill: 'EDE9FE', color: 'auto' } : undefined,
                      borders: {
                        top: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
                        bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
                        left: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
                        right: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
                      },
                      children: [p([run(r[ci] ?? '', { bold: ri === 0, size: 20 })], { spacing: { after: 40 } })],
                    }),
                  ),
                }),
            ),
          }),
        );
        children.push(new Paragraph({ children: [] }));
        break;
      }
    }
  }
  const doc = new Document({
    creator: 'IDEA AI',
    title: c.title,
    sections: [{ properties: {}, children }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

/* ---------- XLSX ---------- */

const numeric = /^-?\d+(\.\d+)?$/;

export async function buildXlsx(c: SheetContent): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'IDEA AI';
  const used = new Set<string>();
  for (const s of c.sheets) {
    let name = (s.name || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';
    while (used.has(name)) name = `${name.slice(0, 28)}_${used.size}`;
    used.add(name);
    const rtl = isRtl(s.columns.map((col) => col.header).join('') + (s.rows[0] ?? []).join(''));
    const ws = wb.addWorksheet(name, { views: [{ rightToLeft: rtl, state: s.freezeHeader ? 'frozen' : 'normal', ySplit: s.freezeHeader ? 1 : 0 }] });
    ws.columns = s.columns.map((col) => ({ header: col.header, width: Math.min(60, Math.max(8, col.width || 14)) }));
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4C1D95' } };
    header.alignment = { vertical: 'middle', horizontal: 'center' };
    for (const r of s.rows) {
      ws.addRow(
        r.map((v) => {
          const t = (v ?? '').trim();
          if (t.startsWith('=')) return { formula: t.slice(1) };
          if (numeric.test(t.replace(/,/g, ''))) return Number(t.replace(/,/g, ''));
          return t;
        }),
      );
    }
    ws.eachRow((row, i) => {
      if (i > 1 && i % 2 === 0) row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F3FF' } };
    });
    if (s.rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.columns.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/* ---------- PPTX ---------- */

const hex = (h: string, d: string) => (/^#?[0-9a-f]{6}$/i.test(h) ? h.replace('#', '') : d);

export async function buildPptx(c: SlideContent): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = c.title;
  const rtl = isRtl(c.title + c.slides.map((s) => s.title).join(''));
  if (rtl) pptx.rtlMode = true;
  const P = hex(c.theme.primary, '4C1D95');
  const A = hex(c.theme.accent, '8B5CF6');
  const BG = hex(c.theme.background, 'FFFFFF');
  const T = hex(c.theme.text, '111827');
  const align: 'right' | 'left' = rtl ? 'right' : 'left';
  const font = rtl ? 'Arial' : 'Calibri';

  const cover = pptx.addSlide();
  cover.background = { color: P };
  cover.addText(c.title, { x: 0.6, y: 2.4, w: 12.1, h: 1.4, fontSize: 44, bold: true, color: 'FFFFFF', align: 'center', fontFace: font, rtlMode: rtl });
  if (c.subtitle) cover.addText(c.subtitle, { x: 0.6, y: 3.9, w: 12.1, h: 0.8, fontSize: 22, color: 'E9D5FF', align: 'center', fontFace: font, rtlMode: rtl });
  cover.addShape(pptx.ShapeType.rect, { x: 5.9, y: 3.8, w: 1.5, h: 0.06, fill: { color: A } });

  for (const s of c.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: s.layout === 'section' || s.layout === 'title' ? P : BG };
    if (s.notes) slide.addNotes(s.notes);
    const dark = s.layout === 'section' || s.layout === 'title';
    if (dark) {
      slide.addText(s.title, { x: 0.6, y: 2.6, w: 12.1, h: 1.4, fontSize: 40, bold: true, color: 'FFFFFF', align: 'center', fontFace: font, rtlMode: rtl });
      if (s.bullets[0]) slide.addText(s.bullets[0], { x: 0.6, y: 4.0, w: 12.1, h: 0.8, fontSize: 20, color: 'E9D5FF', align: 'center', fontFace: font, rtlMode: rtl });
      continue;
    }
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.12, fill: { color: A } });
    slide.addText(s.title, { x: 0.6, y: 0.4, w: 12.1, h: 0.9, fontSize: 30, bold: true, color: P, align, fontFace: font, rtlMode: rtl });
    const bulletOpts = { fontSize: 18, color: T, fontFace: font, rtlMode: rtl, align, paraSpaceAfter: 8, valign: 'top' as const };
    const toBullets = (items: string[]) => items.map((t) => ({ text: t, options: { bullet: { code: '25CF' }, breakLine: true } }));
    if (s.layout === 'two-column') {
      slide.addText(toBullets(s.left), { x: 0.6, y: 1.5, w: 5.9, h: 5.4, ...bulletOpts });
      slide.addText(toBullets(s.right), { x: 6.8, y: 1.5, w: 5.9, h: 5.4, ...bulletOpts });
    } else if (s.layout === 'quote') {
      slide.addText(`“${s.bullets.join(' ')}”`, { x: 1.2, y: 2.0, w: 10.9, h: 3.0, fontSize: 28, italic: true, color: P, align: 'center', fontFace: font, rtlMode: rtl });
    } else if (s.layout === 'stats' && s.stats.length) {
      const w = 12.1 / s.stats.length;
      s.stats.slice(0, 4).forEach((st, i) => {
        const x = 0.6 + i * w;
        slide.addShape(pptx.ShapeType.roundRect, { x: x + 0.1, y: 2.0, w: w - 0.2, h: 2.8, fill: { color: 'F5F3FF' }, rectRadius: 0.15 });
        slide.addText(st.value, { x, y: 2.3, w, h: 1.2, fontSize: 40, bold: true, color: A, align: 'center', fontFace: font });
        slide.addText(st.label, { x, y: 3.6, w, h: 0.9, fontSize: 16, color: T, align: 'center', fontFace: font, rtlMode: rtl });
      });
      if (s.bullets.length) slide.addText(toBullets(s.bullets), { x: 0.6, y: 5.2, w: 12.1, h: 1.8, ...bulletOpts, fontSize: 14 });
    } else {
      slide.addText(toBullets(s.bullets), { x: 0.6, y: 1.5, w: 12.1, h: 5.4, ...bulletOpts });
    }
  }
  const out = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  return Buffer.from(out);
}

export const OFFICE_MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
