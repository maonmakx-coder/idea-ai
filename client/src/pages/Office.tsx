import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FileSpreadsheet, FileText, Presentation, Sparkles, Download, FileSearch, BarChart3, ArrowLeftRight, Printer, RefreshCw, Plus, Trash2 } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, Pie, PieChart, Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Cell } from 'recharts';
import { api, type Project, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { fileUrl } from '../lib/download';
import { AttachButton, AttachmentChips } from '../components/Attachments';
import { Markdown } from '../components/Markdown';
import { Button, Card, Empty, Field, PageHeader, Tabs } from '../components/ui';

type DocType = 'docx' | 'xlsx' | 'pptx';
interface DocBlock { kind: string; text: string; items: string[]; rows: string[][] }
interface DocContent { title: string; subtitle: string; blocks: DocBlock[] }
interface SheetContent { title: string; sheets: { name: string; columns: { header: string; width: number }[]; rows: string[][]; freezeHeader: boolean }[] }
interface SlideContent { title: string; subtitle: string; theme: { primary: string; accent: string; background: string; text: string }; slides: { layout: string; title: string; bullets: string[]; left: string[]; right: string[]; stats: { label: string; value: string }[]; notes: string }[] }

const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const rtlOf = (s: string) => /[֐-ࣿ]/.test(s);

/** Print-to-PDF of generated HTML (handles Arabic shaping natively in the browser). */
export function printHtml(title: string, body: string) {
  const dir = rtlOf(body) ? 'rtl' : 'ltr';
  const html = `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><title>${esc(title)}</title><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700&family=Inter:wght@400;700&display=swap" rel="stylesheet"><style>
    body{font-family:Inter,Cairo,sans-serif;color:#111827;line-height:1.6;margin:0;padding:32px}
    h1{color:#1e1b4b;text-align:center}h2,h3{color:#4c1d95}table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #d1d5db;padding:6px 8px;text-align:start}th{background:#ede9fe}
    .slide{page-break-after:always;border:1px solid #e5e7eb;border-radius:12px;padding:32px;margin-bottom:16px;min-height:420px}blockquote{border-inline-start:4px solid #8b5cf6;padding-inline-start:12px;color:#4b5563}
    @page{margin:16mm}</style></head><body>${body}</body></html>`;
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0';
  document.body.appendChild(frame);
  frame.srcdoc = html;
  frame.onload = () => {
    setTimeout(() => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      setTimeout(() => frame.remove(), 1000);
    }, 400);
  };
}

function docToHtml(c: DocContent) {
  return `<h1>${esc(c.title)}</h1>${c.subtitle ? `<p style="text-align:center;color:#6b7280">${esc(c.subtitle)}</p>` : ''}` +
    c.blocks.map((b) => {
      switch (b.kind) {
        case 'heading1': return `<h2>${esc(b.text)}</h2>`;
        case 'heading2': case 'heading3': return `<h3>${esc(b.text)}</h3>`;
        case 'quote': return `<blockquote>${esc(b.text)}</blockquote>`;
        case 'bullets': return `<ul>${b.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`;
        case 'numbered': return `<ol>${b.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ol>`;
        case 'table': return `<table>${b.rows.map((r, ri) => `<tr>${r.map((c2) => (ri === 0 ? `<th>${esc(c2)}</th>` : `<td>${esc(c2)}</td>`)).join('')}</tr>`).join('')}</table>`;
        default: return `<p>${esc(b.text)}</p>`;
      }
    }).join('');
}
const sheetToHtml = (c: SheetContent) => c.sheets.map((s) => `<h2>${esc(s.name)}</h2><table><tr>${s.columns.map((h) => `<th>${esc(h.header)}</th>`).join('')}</tr>${s.rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table>`).join('');
const slidesToHtml = (c: SlideContent) => `<div class="slide" style="background:${esc(c.theme.primary)};color:#fff"><h1 style="color:#fff">${esc(c.title)}</h1><p style="text-align:center">${esc(c.subtitle)}</p></div>` +
  c.slides.map((s) => `<div class="slide"><h2>${esc(s.title)}</h2>${s.stats.length ? `<p>${s.stats.map((x) => `<b>${esc(x.value)}</b> ${esc(x.label)}`).join(' · ')}</p>` : ''}<ul>${[...s.bullets, ...s.left, ...s.right].map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>`).join('');

export default function Office() {
  const { tr } = useI18n();
  const [tab, setTab] = useState<'create' | 'summarize' | 'analyze' | 'convert'>('create');
  return (
    <div className="page wide">
      <PageHeader icon={<FileSpreadsheet />} title={tr('Microsoft Office AI Assistant', 'مساعد مايكروسوفت أوفيس الذكي')} subtitle={tr('Create Word, Excel and PowerPoint files, summarise documents, analyse data and convert formats.', 'أنشئ ملفات وورد وإكسل وباوربوينت، لخّص المستندات، حلّل البيانات وحوّل الصيغ.')} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'create', label: tr('Create', 'إنشاء'), icon: <Sparkles size={15} /> },
        { id: 'summarize', label: tr('Summarise', 'تلخيص'), icon: <FileSearch size={15} /> },
        { id: 'analyze', label: tr('Analyse Excel', 'تحليل إكسل'), icon: <BarChart3 size={15} /> },
        { id: 'convert', label: tr('Convert', 'تحويل'), icon: <ArrowLeftRight size={15} /> },
      ]} />
      <div className="tab-body">
        {tab === 'create' && <Creator />}
        {tab === 'summarize' && <Summarizer />}
        {tab === 'analyze' && <Analyzer />}
        {tab === 'convert' && <Converter />}
      </div>
    </div>
  );
}

const TEMPLATES: Record<DocType, { id: string; en: string; ar: string }[]> = {
  docx: [{ id: 'free', en: 'Custom', ar: 'مخصص' }, { id: 'report', en: 'Business report', ar: 'تقرير أعمال' }, { id: 'cv', en: 'CV / Résumé', ar: 'سيرة ذاتية' }, { id: 'letter', en: 'Formal letter', ar: 'خطاب رسمي' }, { id: 'proposal', en: 'Proposal', ar: 'عرض مشروع' }],
  xlsx: [{ id: 'free', en: 'Custom', ar: 'مخصص' }, { id: 'budget', en: 'Budget', ar: 'ميزانية' }, { id: 'invoice', en: 'Invoice', ar: 'فاتورة' }],
  pptx: [{ id: 'free', en: 'Custom', ar: 'مخصص' }, { id: 'pitch', en: 'Pitch deck', ar: 'عرض استثماري' }, { id: 'training', en: 'Training', ar: 'تدريب' }],
};

function Creator() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [type, setType] = useState<DocType>('docx');
  const [template, setTemplate] = useState('free');
  const [prompt, setPrompt] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ projectId: string; file: UploadedFile; content: DocContent | SheetContent | SlideContent; type: DocType } | null>(null);
  const [rebuilding, setRebuilding] = useState(false);

  useEffect(() => {
    const id = params.get('project');
    if (!id) return;
    api<{ project: Project<{ docType: DocType; content: DocContent; fileId: string }> }>(`/projects/${id}`).then((r) => {
      if (r.project.type !== 'office') return;
      setType(r.project.data.docType);
      setResult({ projectId: r.project.id, type: r.project.data.docType, content: r.project.data.content, file: { id: r.project.data.fileId, name: `${r.project.title}.${r.project.data.docType}`, url: fileUrl(r.project.data.fileId), kind: 'document', mime: '', size: 0, createdAt: 0 } });
    }).catch(() => {});
  }, [params]);

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api<{ project: Project; file: UploadedFile; content: DocContent }>('/office/generate', { body: { type, prompt, template, lang, fileIds: files.map((f) => f.id) }, ai: true });
      setResult({ projectId: r.project.id, file: r.file, content: r.content, type });
      setParams({ project: r.project.id }, { replace: true });
      toast('success', tr('File created', 'تم إنشاء الملف'));
    } finally {
      setBusy(false);
    }
  };
  const rebuild = async () => {
    if (!result) return;
    setRebuilding(true);
    try {
      const r = await api<{ file: UploadedFile }>('/office/export', { body: { type: result.type, content: result.content, projectId: result.projectId } });
      setResult({ ...result, file: r.file });
      toast('success', tr('File updated with your edits', 'تم تحديث الملف بتعديلاتك'));
    } finally {
      setRebuilding(false);
    }
  };
  const setContent = (c: DocContent | SheetContent | SlideContent) => result && setResult({ ...result, content: c });

  return (
    <div className="grid-side">
      <Card>
        <div className="stack">
          <div className="seg">
            <button className={type === 'docx' ? 'active' : ''} onClick={() => { setType('docx'); setTemplate('free'); }}><FileText size={15} /> Word</button>
            <button className={type === 'xlsx' ? 'active' : ''} onClick={() => { setType('xlsx'); setTemplate('free'); }}><FileSpreadsheet size={15} /> Excel</button>
            <button className={type === 'pptx' ? 'active' : ''} onClick={() => { setType('pptx'); setTemplate('free'); }}><Presentation size={15} /> PowerPoint</button>
          </div>
          <Field label={tr('Template', 'القالب')}>
            <select value={template} onChange={(e) => setTemplate(e.target.value)}>{TEMPLATES[type].map((t) => <option key={t.id} value={t.id}>{lang === 'ar' ? t.ar : t.en}</option>)}</select>
          </Field>
          <Field label={tr('What should it contain?', 'ماذا يجب أن يحتوي؟')}>
            <textarea rows={6} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={type === 'xlsx' ? tr('Monthly sales tracker for 5 products with totals and growth %', 'متتبع مبيعات شهري لخمسة منتجات مع الإجماليات ونسبة النمو') : type === 'pptx' ? tr('10-slide presentation about our new mobile app launch', 'عرض من 10 شرائح عن إطلاق تطبيقنا الجديد') : tr('Annual report for a logistics company in Riyadh', 'تقرير سنوي لشركة لوجستية في الرياض')} />
          </Field>
          <div className="row gap-s"><AttachButton onUploaded={(f) => setFiles((s) => [...s, ...f])} /><span className="muted xsmall">{tr('Optional source files (PDF, Word, Excel, text)', 'ملفات مصدر اختيارية (PDF، وورد، إكسل، نص)')}</span></div>
          <AttachmentChips files={files} onRemove={(id) => setFiles((f) => f.filter((x) => x.id !== id))} />
          <Button icon={<Sparkles size={16} />} loading={busy} disabled={prompt.trim().length < 3} onClick={generate}>{tr('Generate', 'إنشاء')} {type.toUpperCase()}</Button>
        </div>
      </Card>
      <div>
        {!result ? <Empty icon={<FileText size={36} />} title={tr('Your document will appear here — fully editable', 'سيظهر مستندك هنا — قابلاً للتعديل بالكامل')} /> : (
          <Card title={(result.content as { title: string }).title} actions={<>
            <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} loading={rebuilding} onClick={rebuild}>{tr('Apply edits', 'تطبيق التعديلات')}</Button>
            <a className="btn btn-sm btn-primary" href={fileUrl(result.file.id, true)}><Download size={14} />{result.type.toUpperCase()}</a>
            <Button size="sm" variant="secondary" icon={<Printer size={14} />} onClick={() => printHtml((result.content as { title: string }).title, result.type === 'docx' ? docToHtml(result.content as DocContent) : result.type === 'xlsx' ? sheetToHtml(result.content as SheetContent) : slidesToHtml(result.content as SlideContent))}>PDF</Button>
          </>}>
            {result.type === 'docx' && <DocEditor c={result.content as DocContent} onChange={setContent} />}
            {result.type === 'xlsx' && <SheetEditor c={result.content as SheetContent} onChange={setContent} />}
            {result.type === 'pptx' && <SlidesEditor c={result.content as SlideContent} onChange={setContent} />}
          </Card>
        )}
      </div>
    </div>
  );
}

function DocEditor({ c, onChange }: { c: DocContent; onChange: (c: DocContent) => void }) {
  const { tr } = useI18n();
  const setBlock = (i: number, b: Partial<DocBlock>) => onChange({ ...c, blocks: c.blocks.map((x, j) => (j === i ? { ...x, ...b } : x)) });
  return (
    <div className="doc-editor" dir="auto">
      <input className="doc-title" value={c.title} onChange={(e) => onChange({ ...c, title: e.target.value })} />
      <input className="doc-subtitle" value={c.subtitle} onChange={(e) => onChange({ ...c, subtitle: e.target.value })} />
      {c.blocks.map((b, i) => (
        <div key={i} className={`doc-block kind-${b.kind}`}>
          <div className="doc-block-tools">
            <select value={b.kind} onChange={(e) => setBlock(i, { kind: e.target.value })}>
              {['heading1', 'heading2', 'heading3', 'paragraph', 'bullets', 'numbered', 'table', 'quote'].map((k) => <option key={k}>{k}</option>)}
            </select>
            <button className="icon-btn" onClick={() => onChange({ ...c, blocks: [...c.blocks.slice(0, i + 1), { kind: 'paragraph', text: '', items: [], rows: [] }, ...c.blocks.slice(i + 1)] })}><Plus size={13} /></button>
            <button className="icon-btn" onClick={() => onChange({ ...c, blocks: c.blocks.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
          </div>
          {['bullets', 'numbered'].includes(b.kind) ? (
            <textarea rows={Math.max(2, b.items.length)} value={b.items.join('\n')} onChange={(e) => setBlock(i, { items: e.target.value.split('\n') })} />
          ) : b.kind === 'table' ? (
            <textarea className="mono small" rows={Math.max(2, b.rows.length)} value={b.rows.map((r) => r.join(' | ')).join('\n')} onChange={(e) => setBlock(i, { rows: e.target.value.split('\n').map((l) => l.split('|').map((x) => x.trim())) })} title={tr('One row per line, cells separated by |', 'صف في كل سطر والخلايا مفصولة بـ |')} />
          ) : (
            <textarea rows={b.kind.startsWith('heading') ? 1 : Math.min(8, Math.ceil(b.text.length / 90) + 1)} value={b.text} onChange={(e) => setBlock(i, { text: e.target.value })} />
          )}
        </div>
      ))}
    </div>
  );
}

function SheetEditor({ c, onChange }: { c: SheetContent; onChange: (c: SheetContent) => void }) {
  const [si, setSi] = useState(0);
  const s = c.sheets[si];
  if (!s) return null;
  const setSheet = (patch: Partial<SheetContent['sheets'][0]>) => onChange({ ...c, sheets: c.sheets.map((x, j) => (j === si ? { ...x, ...patch } : x)) });
  const col = (n: number) => { let s2 = ''; n++; while (n) { const m = (n - 1) % 26; s2 = String.fromCharCode(65 + m) + s2; n = Math.floor((n - 1) / 26); } return s2; };
  return (
    <div>
      <div className="row gap-s wrap">{c.sheets.map((x, j) => <button key={j} className={`chip ${j === si ? 'active' : ''}`} onClick={() => setSi(j)}>{x.name}</button>)}</div>
      <div className="sheet-wrap" dir="ltr">
        <table className="sheet">
          <thead>
            <tr><th />{s.columns.map((_, j) => <th key={j}>{col(j)}</th>)}</tr>
            <tr><th>1</th>{s.columns.map((h, j) => <th key={j}><input value={h.header} onChange={(e) => setSheet({ columns: s.columns.map((x, k) => (k === j ? { ...x, header: e.target.value } : x)) })} /></th>)}</tr>
          </thead>
          <tbody>
            {s.rows.map((r, ri) => (
              <tr key={ri}>
                <th>{ri + 2}</th>
                {s.columns.map((_, ci) => (
                  <td key={ci} className={String(r[ci] ?? '').startsWith('=') ? 'formula' : ''}>
                    <input value={r[ci] ?? ''} onChange={(e) => setSheet({ rows: s.rows.map((row, k) => (k === ri ? s.columns.map((__, m) => (m === ci ? e.target.value : row[m] ?? '')) : row)) })} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => setSheet({ rows: [...s.rows, s.columns.map(() => '')] })}>Row</Button>
    </div>
  );
}

function SlidesEditor({ c, onChange }: { c: SlideContent; onChange: (c: SlideContent) => void }) {
  const set = (i: number, patch: Partial<SlideContent['slides'][0]>) => onChange({ ...c, slides: c.slides.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="slides-grid">
      <div className="slide-thumb cover" style={{ background: c.theme.primary }}>
        <input value={c.title} onChange={(e) => onChange({ ...c, title: e.target.value })} />
        <input value={c.subtitle} onChange={(e) => onChange({ ...c, subtitle: e.target.value })} />
      </div>
      {c.slides.map((s, i) => (
        <div key={i} className="slide-thumb" style={{ borderTopColor: c.theme.accent }}>
          <span className="xsmall muted">{i + 1} · {s.layout}</span>
          <input className="slide-title" style={{ color: c.theme.primary }} value={s.title} onChange={(e) => set(i, { title: e.target.value })} />
          {s.stats.length > 0 && <div className="row gap-s wrap small">{s.stats.map((st, k) => <span key={k}><b>{st.value}</b> {st.label}</span>)}</div>}
          <textarea rows={4} value={[...s.bullets, ...s.left, ...s.right].join('\n')} onChange={(e) => set(i, { bullets: e.target.value.split('\n'), left: s.layout === 'two-column' ? e.target.value.split('\n').slice(0, Math.ceil(e.target.value.split('\n').length / 2)) : [], right: s.layout === 'two-column' ? e.target.value.split('\n').slice(Math.ceil(e.target.value.split('\n').length / 2)) : [] })} />
          <details><summary className="xsmall muted">Notes</summary><textarea rows={2} value={s.notes} onChange={(e) => set(i, { notes: e.target.value })} /></details>
        </div>
      ))}
    </div>
  );
}

function Summarizer() {
  const { tr, lang } = useI18n();
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [length, setLength] = useState('medium');
  const [focus, setFocus] = useState('');
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');
  return (
    <div className="grid-side">
      <Card>
        <div className="stack">
          <AttachButton accept=".pdf,.docx,.txt,.md,.csv,.xlsx,.html" multiple={false} label={tr('Upload PDF / Word', 'رفع PDF / وورد')} onUploaded={(f) => setFile(f[0])} />
          {file && <AttachmentChips files={[file]} />}
          <Field label={tr('Length', 'الطول')}>
            <select value={length} onChange={(e) => setLength(e.target.value)}>
              <option value="short">{tr('Short (bullets)', 'قصير (نقاط)')}</option><option value="medium">{tr('Medium', 'متوسط')}</option><option value="detailed">{tr('Detailed', 'مفصل')}</option>
            </select>
          </Field>
          <Field label={tr('Focus (optional)', 'التركيز (اختياري)')}><input value={focus} onChange={(e) => setFocus(e.target.value)} /></Field>
          <Button icon={<FileSearch size={16} />} loading={busy} disabled={!file} onClick={async () => {
            setBusy(true);
            try { setSummary((await api<{ summary: string }>('/office/summarize', { body: { fileId: file!.id, length, focus, lang }, ai: true })).summary); } finally { setBusy(false); }
          }}>{tr('Summarise', 'لخّص')}</Button>
        </div>
      </Card>
      <Card>{summary ? <><Markdown text={summary} /><div className="row gap-s"><Button size="sm" variant="secondary" icon={<Printer size={14} />} onClick={() => printHtml('Summary', `<div>${esc(summary).replace(/\n/g, '<br>')}</div>`)}>PDF</Button></div></> : <Empty icon={<FileSearch size={36} />} title={tr('Summary will appear here', 'سيظهر الملخص هنا')} />}</Card>
    </div>
  );
}

const COLORS = ['#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4'];
interface Analysis { summary: string; insights: string[]; charts: { type: string; title: string; sheet: string; xColumn: string; yColumns: string[] }[]; formulas: { description: string; formula: string }[] }
type Sheets = { name: string; rows: (string | number | null)[][]; totalRows: number }[];

function Analyzer() {
  const { tr, lang } = useI18n();
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [sheets, setSheets] = useState<Sheets | null>(null);
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [manual, setManual] = useState({ type: 'bar', x: '', y: '' });

  const load = async (f: UploadedFile) => {
    setFile(f);
    setAnalysis(null);
    setSheets((await api<{ sheets: Sheets }>('/office/parse-sheet', { body: { fileId: f.id } })).sheets);
  };
  const dataFor = (sheetName: string) => {
    const s = sheets?.find((x) => x.name === sheetName) ?? sheets?.[0];
    if (!s || !s.rows.length) return { data: [] as Record<string, unknown>[], headers: [] as string[] };
    const headers = s.rows[0].map((h, i) => String(h ?? `col${i + 1}`));
    const data = s.rows.slice(1, 500).map((r) => Object.fromEntries(headers.map((h, i) => [h, typeof r[i] === 'string' && r[i] !== '' && !isNaN(Number(r[i])) ? Number(r[i]) : r[i]])));
    return { data, headers };
  };
  const charts = [...(analysis?.charts ?? []), ...(manual.x && manual.y ? [{ type: manual.type, title: `${manual.y} / ${manual.x}`, sheet: sheets?.[0]?.name ?? '', xColumn: manual.x, yColumns: [manual.y] }] : [])];
  const headers = sheets ? dataFor(sheets[0]?.name).headers : [];

  return (
    <div className="stack">
      <Card>
        <div className="row gap-s wrap">
          <AttachButton accept=".xlsx,.csv" multiple={false} label={tr('Upload Excel / CSV', 'رفع إكسل / CSV')} onUploaded={(f) => load(f[0])} />
          {file && <AttachmentChips files={[file]} />}
          <input className="grow" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={tr('Ask a question about the data (optional)', 'اطرح سؤالاً عن البيانات (اختياري)')} />
          <Button icon={<Sparkles size={16} />} loading={busy} disabled={!file} onClick={async () => {
            setBusy(true);
            try { setAnalysis((await api<{ analysis: Analysis }>('/office/analyze', { body: { fileId: file!.id, question, lang }, ai: true })).analysis); } finally { setBusy(false); }
          }}>{tr('Analyse with AI', 'حلّل بالذكاء الاصطناعي')}</Button>
        </div>
      </Card>
      {sheets && (
        <Card title={tr('Build a chart', 'أنشئ رسماً بيانياً')}>
          <div className="row gap-s wrap">
            <select value={manual.type} onChange={(e) => setManual({ ...manual, type: e.target.value })}>{['bar', 'line', 'area', 'pie'].map((t) => <option key={t}>{t}</option>)}</select>
            <select value={manual.x} onChange={(e) => setManual({ ...manual, x: e.target.value })}><option value="">X</option>{headers.map((h) => <option key={h}>{h}</option>)}</select>
            <select value={manual.y} onChange={(e) => setManual({ ...manual, y: e.target.value })}><option value="">Y</option>{headers.map((h) => <option key={h}>{h}</option>)}</select>
          </div>
        </Card>
      )}
      {analysis && (
        <Card title={tr('AI analysis', 'تحليل الذكاء الاصطناعي')}>
          <p>{analysis.summary}</p>
          <ul>{analysis.insights.map((i, k) => <li key={k}>{i}</li>)}</ul>
          {analysis.formulas.length > 0 && (
            <div className="table-wrap"><table><tbody>{analysis.formulas.map((f, k) => <tr key={k}><td>{f.description}</td><td dir="ltr"><code>{f.formula}</code></td></tr>)}</tbody></table></div>
          )}
        </Card>
      )}
      <div className="grid-2">
        {charts.map((ch, i) => {
          const { data } = dataFor(ch.sheet);
          return (
            <Card key={i} title={ch.title}>
              <div style={{ width: '100%', height: 280 }} dir="ltr">
                <ResponsiveContainer>
                  {ch.type === 'pie' ? (
                    <PieChart><Tooltip /><Legend /><Pie data={data} dataKey={ch.yColumns[0]} nameKey={ch.xColumn} outerRadius={100}>{data.map((_, k) => <Cell key={k} fill={COLORS[k % COLORS.length]} />)}</Pie></PieChart>
                  ) : ch.type === 'line' ? (
                    <LineChart data={data}><CartesianGrid strokeDasharray="3 3" opacity={0.3} /><XAxis dataKey={ch.xColumn} /><YAxis /><Tooltip /><Legend />{ch.yColumns.map((y, k) => <Line key={y} dataKey={y} stroke={COLORS[k % COLORS.length]} strokeWidth={2} dot={false} />)}</LineChart>
                  ) : ch.type === 'area' ? (
                    <AreaChart data={data}><CartesianGrid strokeDasharray="3 3" opacity={0.3} /><XAxis dataKey={ch.xColumn} /><YAxis /><Tooltip /><Legend />{ch.yColumns.map((y, k) => <Area key={y} dataKey={y} stroke={COLORS[k % COLORS.length]} fill={COLORS[k % COLORS.length]} fillOpacity={0.25} />)}</AreaChart>
                  ) : (
                    <BarChart data={data}><CartesianGrid strokeDasharray="3 3" opacity={0.3} /><XAxis dataKey={ch.xColumn} /><YAxis /><Tooltip /><Legend />{ch.yColumns.map((y, k) => <Bar key={y} dataKey={y} fill={COLORS[k % COLORS.length]} radius={[4, 4, 0, 0]} />)}</BarChart>
                  )}
                </ResponsiveContainer>
              </div>
            </Card>
          );
        })}
      </div>
      {sheets && !analysis && charts.length === 0 && (
        <Card title={`${sheets[0]?.name} (${sheets[0]?.totalRows} ${tr('rows', 'صف')})`}>
          <div className="sheet-wrap" dir="ltr"><table className="sheet"><tbody>{sheets[0]?.rows.slice(0, 30).map((r, i) => <tr key={i}>{r.map((c, j) => (i === 0 ? <th key={j}>{String(c ?? '')}</th> : <td key={j}>{String(c ?? '')}</td>))}</tr>)}</tbody></table></div>
        </Card>
      )}
    </div>
  );
}

function Converter() {
  const { tr } = useI18n();
  const [file, setFile] = useState<UploadedFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<UploadedFile | null>(null);
  const ext = file?.name.split('.').pop()?.toLowerCase() ?? '';
  const targets: Record<string, string[]> = { docx: ['pdf', 'html', 'txt'], xlsx: ['csv', 'json', 'pdf'], csv: ['xlsx', 'json', 'pdf'], json: ['xlsx'], txt: ['docx'], md: ['docx'] };
  const convert = async (to: string) => {
    if (!file) return;
    setBusy(true);
    setOut(null);
    try {
      if (to === 'pdf') {
        const r = await api<{ html: string }>('/office/convert', { body: { fileId: file.id, to: 'html' } });
        printHtml(file.name, r.html);
      } else if (to === 'html') {
        const r = await api<{ html: string }>('/office/convert', { body: { fileId: file.id, to } });
        const blob = new Blob([`<!doctype html><meta charset="utf-8">${r.html}`], { type: 'text/html' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name.replace(/\.[^.]+$/, '.html'); a.click();
      } else {
        setOut((await api<{ file: UploadedFile }>('/office/convert', { body: { fileId: file.id, to } })).file);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <div className="stack">
        <p className="muted small">{tr('Supported: Word → PDF/HTML/TXT, Excel/CSV → CSV/JSON/XLSX/PDF, JSON → XLSX, TXT/Markdown → Word. Conversions do not use AI operations.', 'المدعوم: وورد ← PDF/HTML/TXT، إكسل/CSV ← CSV/JSON/XLSX/PDF، JSON ← XLSX، نص/ماركداون ← وورد. التحويل لا يستهلك عمليات ذكاء اصطناعي.')}</p>
        <AttachButton accept=".docx,.xlsx,.csv,.json,.txt,.md" multiple={false} label={tr('Choose file', 'اختر ملفاً')} onUploaded={(f) => { setFile(f[0]); setOut(null); }} />
        {file && <AttachmentChips files={[file]} />}
        {file && (targets[ext] ? (
          <div className="row gap-s wrap">{targets[ext].map((t) => <Button key={t} variant="secondary" loading={busy} onClick={() => convert(t)}>→ {t.toUpperCase()}</Button>)}</div>
        ) : <p className="text-danger small">{tr('This file type cannot be converted', 'لا يمكن تحويل هذا النوع')}</p>)}
        {out && <a className="btn btn-primary" href={fileUrl(out.id, true)}><Download size={16} />{out.name}</a>}
      </div>
    </Card>
  );
}
