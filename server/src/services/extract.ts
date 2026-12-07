import fs from 'node:fs';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import type Anthropic from '@anthropic-ai/sdk';
import type { FileRow } from './files.js';

const MAX_TEXT = 400_000;

export async function readSpreadsheet(f: FileRow, maxRows = 2000) {
  const wb = new ExcelJS.Workbook();
  if (/\.csv$/i.test(f.original_name) || f.mime === 'text/csv') {
    const ws = await wb.csv.readFile(f.storage_path);
    ws.name = 'Sheet1';
  } else {
    await wb.xlsx.readFile(f.storage_path);
  }
  return wb.worksheets.map((ws) => {
    const rows: (string | number | null)[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length >= maxRows) return;
      const vals = (row.values as unknown[]).slice(1).map((v) => {
        if (v === null || v === undefined) return null;
        if (typeof v === 'number' || typeof v === 'string') return v;
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === 'object' && v && 'result' in v) return (v as { result: string | number }).result ?? null;
        if (typeof v === 'object' && v && 'text' in v) return String((v as { text: string }).text);
        if (typeof v === 'object' && v && 'richText' in v)
          return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join('');
        return String(v);
      });
      rows.push(vals);
    });
    return { name: ws.name, rows, totalRows: ws.actualRowCount };
  });
}

export async function extractText(f: FileRow): Promise<string> {
  const name = f.original_name.toLowerCase();
  if (name.endsWith('.docx')) {
    const r = await mammoth.extractRawText({ path: f.storage_path });
    return r.value;
  }
  if (/\.(xlsx|csv)$/.test(name)) {
    const sheets = await readSpreadsheet(f, 500);
    return sheets
      .map((s) => `# Sheet: ${s.name} (${s.totalRows} rows)\n` + s.rows.map((r) => r.map((c) => c ?? '').join('\t')).join('\n'))
      .join('\n\n');
  }
  return fs.readFileSync(f.storage_path, 'utf8');
}

/** Converts an uploaded file into Claude content blocks (images, PDFs, or text). */
export async function fileToBlocks(f: FileRow): Promise<Anthropic.Beta.BetaContentBlockParam[]> {
  if (/^image\/(png|jpeg|jpg|gif|webp)$/.test(f.mime) && f.size <= 5 * 1024 * 1024) {
    const media = (f.mime === 'image/jpg' ? 'image/jpeg' : f.mime) as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    return [
      { type: 'text', text: `Attached image: ${f.original_name}` },
      { type: 'image', source: { type: 'base64', media_type: media, data: fs.readFileSync(f.storage_path).toString('base64') } },
    ];
  }
  if (f.mime === 'application/pdf') {
    if (f.size > 30 * 1024 * 1024) return [{ type: 'text', text: `[${f.original_name}: PDF too large to analyse (max 30MB)]` }];
    return [
      {
        type: 'document',
        title: f.original_name,
        source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(f.storage_path).toString('base64') },
      },
    ];
  }
  if (f.kind === 'video' || f.kind === 'audio') {
    return [{ type: 'text', text: `[User attached a ${f.kind} file "${f.original_name}" (${Math.round(f.size / 1024)}KB). Its content is not readable here; suggest the Video Studio for editing/transcription.]` }];
  }
  let text = await extractText(f);
  let note = '';
  if (text.length > MAX_TEXT) {
    text = text.slice(0, MAX_TEXT);
    note = `\n[NOTE: file truncated to the first ${MAX_TEXT} characters — tell the user only part was analysed.]`;
  }
  return [{ type: 'text', text: `<file name="${f.original_name}">\n${text}\n</file>${note}` }];
}
