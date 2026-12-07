import { Router } from 'express';
import fs from 'node:fs';
import { z } from 'zod';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { parse } from '../validate.js';
import { badRequest } from '../errors.js';
import { runAiOperation } from '../services/quota.js';
import { getUserFile, publicFile, storeBuffer } from '../services/files.js';
import { extractText, fileToBlocks, readSpreadsheet } from '../services/extract.js';
import { generateJSON, generateText, langInstruction, S } from '../ai/claude.js';
import {
  buildDocx,
  buildPptx,
  buildXlsx,
  DOC_SCHEMA,
  OFFICE_MIME,
  SHEET_SCHEMA,
  SLIDES_SCHEMA,
  type DocContent,
  type SheetContent,
  type SlideContent,
} from '../services/office.js';
import { buildOffice, generateOfficeContent, saveOfficeDocument, safeTitle, type OfficeContent } from '../services/officegen.js';
import { saveProject } from './projects.js';

export const officeRouter = Router();

officeRouter.post('/generate', async (req, res) => {
  const b = parse(
    z.object({
      type: z.enum(['docx', 'xlsx', 'pptx']),
      prompt: z.string().trim().min(3).max(10000),
      template: z.string().max(40).default('free'),
      lang: z.enum(['ar', 'en']).default('ar'),
      fileIds: z.array(z.string().uuid()).max(5).default([]),
    }),
    req.body,
  );
  b.fileIds.forEach((id) => getUserFile(req.user!.id, id));
  const content = await runAiOperation<OfficeContent>(req, res, { tool: 'office', action: `generate:${b.type}` }, (signal) => generateOfficeContent(req.user!.id, b, signal));
  res.json(await saveOfficeDocument(req.user!.id, b, content));
});

/** Rebuilds an Office file from user-edited structured content (no AI, not counted). */
officeRouter.post('/export', async (req, res) => {
  const b = parse(z.object({ type: z.enum(['docx', 'xlsx', 'pptx']), content: z.record(z.string(), z.unknown()), projectId: z.string().uuid().optional() }), req.body);
  const c = b.content as unknown as { title?: string };
  let buf: Buffer;
  try {
    buf = await buildOffice(b.type, b.content);
  } catch (e) {
    throw badRequest(`Could not build the file: ${(e as Error).message}`);
  }
  const file = storeBuffer(req.user!.id, buf, `${safeTitle(c.title ?? 'document')}.${b.type}`, OFFICE_MIME[b.type], 'document');
  if (b.projectId) {
    saveProject(req.user!.id, 'office', (c.title ?? 'Document').slice(0, 120), { docType: b.type, content: b.content, fileId: file.id }, b.projectId);
  }
  res.json({ file: publicFile(file) });
});

officeRouter.post('/summarize', async (req, res) => {
  const b = parse(
    z.object({
      fileId: z.string().uuid(),
      length: z.enum(['short', 'medium', 'detailed']).default('medium'),
      focus: z.string().max(1000).default(''),
      lang: z.enum(['ar', 'en']).default('ar'),
    }),
    req.body,
  );
  const f = getUserFile(req.user!.id, b.fileId);
  if (!/\.(pdf|docx|txt|md|csv|xlsx|html?)$/i.test(f.original_name)) throw badRequest('Supported: PDF, DOCX, XLSX, CSV, TXT, MD, HTML');
  const blocks = await fileToBlocks(f);
  const summary = await runAiOperation(req, res, { tool: 'office', action: 'summarize' }, (signal) =>
    generateText({
      system: `You summarise documents accurately. Length: ${b.length === 'short' ? '5 bullet points' : b.length === 'medium' ? 'a short overview paragraph, key points, and action items' : 'a structured detailed summary with sections, key figures, risks and action items'}. Use Markdown headings and bullets. Do not invent facts. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: [...blocks, { type: 'text', text: `Summarise this document.${b.focus ? ` Focus on: ${b.focus}` : ''}` }] }],
      signal,
    }),
  );
  res.json({ summary });
});

officeRouter.post('/parse-sheet', async (req, res) => {
  const { fileId } = parse(z.object({ fileId: z.string().uuid() }), req.body);
  const f = getUserFile(req.user!.id, fileId);
  if (!/\.(xlsx|csv)$/i.test(f.original_name)) throw badRequest('Please upload an .xlsx or .csv file');
  res.json({ sheets: await readSpreadsheet(f, 5000) });
});

const ANALYSIS_SCHEMA = S.obj({
  summary: S.str(),
  insights: S.arr(S.str()),
  charts: S.arr(
    S.obj({
      type: S.enm(['bar', 'line', 'pie', 'area']),
      title: S.str(),
      sheet: S.str(),
      xColumn: S.str('exact header name used for categories/x-axis'),
      yColumns: S.arr(S.str('exact numeric header names')),
    }),
  ),
  formulas: S.arr(S.obj({ description: S.str(), formula: S.str() })),
});

officeRouter.post('/analyze', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid(), question: z.string().max(2000).default(''), lang: z.enum(['ar', 'en']).default('ar') }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  if (!/\.(xlsx|csv)$/i.test(f.original_name)) throw badRequest('Please upload an .xlsx or .csv file');
  const sheets = await readSpreadsheet(f, 5000);
  const sample = sheets
    .map((s) => `## Sheet "${s.name}" (${s.totalRows} rows)\n${s.rows.slice(0, 300).map((r) => r.map((c) => c ?? '').join('\t')).join('\n')}`)
    .join('\n\n');
  const analysis = await runAiOperation(req, res, { tool: 'office', action: 'analyze' }, (signal) =>
    generateJSON({
      system: `You are a senior data analyst. Analyse spreadsheet data: describe it, compute notable statistics, trends and anomalies, recommend 1-4 charts using exact column headers (first row is the header), and suggest useful Excel formulas. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `${sample}\n\n${b.question ? `Question: ${b.question}` : 'Provide a complete analysis.'}` }],
      schema: ANALYSIS_SCHEMA,
      signal,
    }),
  );
  res.json({ analysis, sheets });
});

/** Non-AI format conversion. PDF output is produced client-side via print-to-PDF of the returned HTML. */
officeRouter.post('/convert', async (req, res) => {
  const b = parse(z.object({ fileId: z.string().uuid(), to: z.enum(['html', 'txt', 'csv', 'xlsx', 'docx', 'json']) }), req.body);
  const f = getUserFile(req.user!.id, b.fileId);
  const name = f.original_name.toLowerCase();
  const base = f.original_name.replace(/\.[^.]+$/, '');

  if (name.endsWith('.docx') && b.to === 'html') {
    const r = await mammoth.convertToHtml({ path: f.storage_path });
    return res.json({ html: r.value });
  }
  if (name.endsWith('.docx') && b.to === 'txt') {
    const text = await extractText(f);
    return res.json({ file: publicFile(storeBuffer(req.user!.id, Buffer.from(text), `${base}.txt`, 'text/plain', 'document')) });
  }
  if (/\.(xlsx|csv)$/.test(name) && (b.to === 'csv' || b.to === 'json' || b.to === 'html')) {
    const sheets = await readSpreadsheet(f, 100_000);
    if (b.to === 'json') {
      const out = sheets.map((s) => {
        const [h = [], ...rows] = s.rows;
        return { name: s.name, rows: rows.map((r) => Object.fromEntries(h.map((k, i) => [String(k ?? `col${i + 1}`), r[i] ?? null]))) };
      });
      return res.json({ file: publicFile(storeBuffer(req.user!.id, Buffer.from(JSON.stringify(out, null, 2)), `${base}.json`, 'application/json', 'document')) });
    }
    if (b.to === 'html') {
      const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
      return res.json({
        html: sheets.map((s) => `<h2>${esc(s.name)}</h2><table border="1" cellspacing="0" cellpadding="4">${s.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`).join(''),
      });
    }
    const csv = sheets[0].rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    return res.json({ file: publicFile(storeBuffer(req.user!.id, Buffer.from('﻿' + csv), `${base}.csv`, 'text/csv', 'document')) });
  }
  if (/\.(csv|json)$/.test(name) && b.to === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    if (name.endsWith('.csv')) await wb.csv.readFile(f.storage_path);
    else {
      const data = JSON.parse(fs.readFileSync(f.storage_path, 'utf8')) as unknown;
      const rows = Array.isArray(data) ? data : [data];
      const ws = wb.addWorksheet('Sheet1');
      const headers = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))];
      ws.addRow(headers);
      for (const r of rows) ws.addRow(headers.map((h) => (r as Record<string, unknown>)?.[h] as ExcelJS.CellValue));
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return res.json({ file: publicFile(storeBuffer(req.user!.id, buf, `${base}.xlsx`, OFFICE_MIME.xlsx, 'document')) });
  }
  if (/\.(txt|md)$/.test(name) && b.to === 'docx') {
    const lines = fs.readFileSync(f.storage_path, 'utf8').split(/\r?\n/);
    const blocks = lines.filter((l) => l.trim()).map((l) => {
      const m = /^(#{1,3})\s+(.*)$/.exec(l);
      if (m) return { kind: (`heading${m[1].length}` as 'heading1'), text: m[2], items: [], rows: [] };
      if (/^\s*[-*]\s+/.test(l)) return { kind: 'bullets' as const, text: '', items: [l.replace(/^\s*[-*]\s+/, '')], rows: [] };
      return { kind: 'paragraph' as const, text: l, items: [], rows: [] };
    });
    const buf = await buildDocx({ title: base, subtitle: '', blocks });
    return res.json({ file: publicFile(storeBuffer(req.user!.id, buf, `${base}.docx`, OFFICE_MIME.docx, 'document')) });
  }
  throw badRequest(`Conversion from ${name.split('.').pop()} to ${b.to} is not supported`);
});
