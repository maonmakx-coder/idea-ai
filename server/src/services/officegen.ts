import type Anthropic from '@anthropic-ai/sdk';
import { generateJSON, langInstruction } from '../ai/claude.js';
import { getUserFile, publicFile, storeBuffer } from './files.js';
import { fileToBlocks } from './extract.js';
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
} from './office.js';
import { saveProject, toProject } from '../routes/projects.js';

/** Word / Excel / PowerPoint generation shared by the Office tools and the chat assistant. */

export type OfficeType = 'docx' | 'xlsx' | 'pptx';
export type OfficeContent = DocContent | SheetContent | SlideContent;

export const TEMPLATES: Record<string, string> = {
  free: '',
  report: 'A professional business report: executive summary, background, analysis with a data table, findings, recommendations, conclusion.',
  cv: 'A professional CV/résumé: name & contact line, professional summary, experience (role, company, dates, achievement bullets), education, skills table, languages, certifications. Use realistic placeholders in [brackets] for unknown personal details.',
  letter: 'A formal business letter with sender, date, recipient, subject, body, closing.',
  proposal: 'A business proposal: problem, solution, scope, timeline table, pricing table, terms.',
  budget: 'A budget spreadsheet with categories, monthly columns, SUM formulas for totals and a variance column.',
  invoice: 'An invoice spreadsheet with line items, quantity, unit price, line total formulas, subtotal, tax and grand total formulas.',
  pitch: 'A startup pitch deck: problem, solution, market, product, business model, traction stats, team, ask.',
  training: 'A training/lesson presentation with objectives, sections, key points, a quote, summary.',
};

export interface OfficeRequest {
  type: OfficeType;
  prompt: string;
  template: string;
  lang: 'ar' | 'en';
  fileIds: string[];
}

/** Asks Claude for the structured content of the document (the AI part, run inside a quota operation). */
export async function generateOfficeContent(userId: string, b: OfficeRequest, signal: AbortSignal): Promise<OfficeContent> {
  const files = b.fileIds.map((id) => getUserFile(userId, id));
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const f of files) blocks.push(...(await fileToBlocks(f)));
  const brief = `${TEMPLATES[b.template] ?? ''}\n\nUser request:\n${b.prompt}`;
  const lang = langInstruction(b.lang);
  const messages = [{ role: 'user' as const, content: [...blocks, { type: 'text' as const, text: brief }] }];
  if (b.type === 'docx') {
    return generateJSON<DocContent>({
      system: `You are an expert document writer creating polished Word documents. Produce complete, well-structured, substantive content (no lorem ipsum). Tables: first row is the header. ${lang}`,
      messages,
      schema: DOC_SCHEMA,
      signal,
    });
  }
  if (b.type === 'xlsx') {
    return generateJSON<SheetContent>({
      system: `You are an Excel expert building professional spreadsheets. Use real Excel formulas (SUM, AVERAGE, IF, VLOOKUP/XLOOKUP, ROUND, etc.) where calculations are needed; row 1 is the header so data starts at row 2. Provide realistic sample data when the user gives none. ${lang}`,
      messages,
      schema: SHEET_SCHEMA,
      signal,
    });
  }
  return generateJSON<SlideContent>({
    system: `You are a presentation designer creating clear, persuasive slide decks (8-14 slides). Concise bullets (max 6 per slide, max ~12 words each), varied layouts, speaker notes on every slide, an elegant colour theme. ${lang}`,
    messages,
    schema: SLIDES_SCHEMA,
    signal,
  });
}

export function safeTitle(t: string) {
  return (t || 'document').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60) || 'document';
}

export async function buildOffice(type: OfficeType, content: unknown) {
  if (type === 'docx') return buildDocx(content as DocContent);
  if (type === 'xlsx') return buildXlsx(content as SheetContent);
  return buildPptx(content as SlideContent);
}

/** Builds the real .docx/.xlsx/.pptx file, stores it and saves an Office project for it. */
export async function saveOfficeDocument(userId: string, b: Pick<OfficeRequest, 'type' | 'prompt' | 'lang'>, content: OfficeContent) {
  const built = await buildOffice(b.type, content);
  const file = storeBuffer(userId, built, `${safeTitle(content.title)}.${b.type}`, OFFICE_MIME[b.type], 'document');
  const project = saveProject(userId, 'office', content.title.slice(0, 120) || 'Document', {
    docType: b.type,
    prompt: b.prompt,
    lang: b.lang,
    content,
    fileId: file.id,
  });
  return { project: toProject(project), file: publicFile(file), content };
}
