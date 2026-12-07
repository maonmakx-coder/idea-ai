import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Monitor, Sparkles, Download, GitBranch as Github, Bug, Hammer, Save, ListChecks, Terminal } from 'lucide-react';
import { api, type Project, type ProjectFile, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { downloadZip, fileUrl } from '../lib/download';
import { FileTree } from '../components/FileTree';
import { CodeEditor } from '../components/CodeEditor';
import { Markdown, CodeBlock } from '../components/Markdown';
import { Badge, Button, Card, Field, Modal, PageHeader } from '../components/ui';
import { GithubModal } from './WebsiteBuilder';

interface WinData { stack: string; prompt: string; description: string; files: ProjectFile[]; buildSteps: string[]; runSteps: string[]; notes: string }

const STACKS = [
  { id: 'csharp-winforms', label: 'C# .NET 8 — Windows Forms' },
  { id: 'csharp-wpf', label: 'C# .NET 8 — WPF (MVVM)' },
  { id: 'python-tkinter', label: 'Python — Tkinter' },
  { id: 'python-pyqt', label: 'Python — PySide6 (Qt)' },
  { id: 'electron', label: 'Electron (JavaScript)' },
];

export default function WindowsDev() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [project, setProject] = useState<Project<WinData> | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [active, setActive] = useState('');
  const [dirty, setDirty] = useState(false);
  const [form, setForm] = useState({ prompt: '', stack: 'csharp-winforms' });
  const [busy, setBusy] = useState<string | null>(null);
  const [fixOpen, setFixOpen] = useState(false);
  const [fix, setFix] = useState({ error: '', instruction: '' });
  const [fixExplanation, setFixExplanation] = useState('');
  const [ghOpen, setGhOpen] = useState(false);
  const [build, setBuild] = useState<{ file?: UploadedFile; log?: string } | null>(null);
  const [caps, setCaps] = useState<{ serverBuilds: boolean } | null>(null);

  useEffect(() => {
    api<{ serverBuilds: boolean }>('/windows/capabilities').then(setCaps).catch(() => {});
  }, []);
  useEffect(() => {
    const id = params.get('project');
    if (!id) { setProject(null); return; }
    api<{ project: Project<WinData> }>(`/projects/${id}`).then((r) => {
      setProject(r.project);
      setFiles(r.project.data.files);
      setActive(r.project.data.files.find((f) => /README/i.test(f.path))?.path ?? r.project.data.files[0]?.path ?? '');
      setDirty(false);
    }).catch(() => setParams({}));
  }, [params, setParams]);

  const generate = async () => {
    setBusy('gen');
    try {
      const r = await api<{ project: Project<WinData> }>('/windows/generate', { body: { ...form, lang }, ai: true });
      setParams({ project: r.project.id });
      toast('success', tr('Project generated', 'تم إنشاء المشروع'));
    } finally { setBusy(null); }
  };
  const save = async () => {
    if (!project) return;
    const r = await api<{ project: Project<WinData> }>(`/projects/${project.id}`, { method: 'PUT', body: { data: { ...project.data, files } } });
    setProject(r.project);
    setDirty(false);
    toast('success', tr('Saved', 'تم الحفظ'));
  };

  if (!project) {
    return (
      <div className="page narrow">
        <PageHeader icon={<Monitor />} title={tr('Windows App Development', 'تطوير تطبيقات ويندوز')} subtitle={tr('Describe a desktop app. Get a complete project, build instructions and an automated .exe build pipeline.', 'صف تطبيق سطح المكتب. احصل على مشروع كامل وتعليمات البناء وخط بناء تلقائي لملف exe.')} />
        <Card>
          <div className="stack">
            <Field label={tr('Technology', 'التقنية')}>
              <select value={form.stack} onChange={(e) => setForm({ ...form, stack: e.target.value })}>{STACKS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
            </Field>
            <Field label={tr('Describe the application', 'صف التطبيق')}>
              <textarea rows={7} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} placeholder={tr('An inventory manager for a small shop: products, stock alerts, sales, SQLite database, export to Excel', 'برنامج إدارة مخزون لمحل صغير: المنتجات، تنبيهات المخزون، المبيعات، قاعدة بيانات SQLite، التصدير إلى إكسل')} />
            </Field>
            <Button icon={<Sparkles size={16} />} loading={busy === 'gen'} disabled={form.prompt.trim().length < 5} onClick={generate}>{tr('Generate application', 'إنشاء التطبيق')}</Button>
          </div>
        </Card>
        <Card title={<span className="row gap-s"><ListChecks size={16} />{tr('How you get a .exe', 'كيف تحصل على ملف exe')}</span>}>
          <ol className="small">
            <li>{tr('Every project includes a GitHub Actions workflow that builds the Windows executable on windows-latest.', 'كل مشروع يتضمن سير عمل GitHub Actions يبني ملف ويندوز التنفيذي على خوادم windows-latest.')}</li>
            <li>{tr('Push the project to GitHub from here, open the Actions tab and download the .exe artifact.', 'ارفع المشروع إلى GitHub من هنا، افتح تبويب Actions ونزّل ملف exe.')}</li>
            <li>{tr('Or build locally with the exact commands shown for your project.', 'أو ابنِه محلياً بالأوامر الدقيقة المعروضة لمشروعك.')}</li>
          </ol>
        </Card>
      </div>
    );
  }

  const cur = files.find((f) => f.path === active);
  const d = project.data;
  return (
    <div className="builder">
      <div className="builder-top">
        <div className="row gap-s grow ellipsis"><Monitor size={18} /><strong>{project.title}</strong><Badge tone="brand">{STACKS.find((s) => s.id === d.stack)?.label}</Badge>{dirty && <Badge tone="warn">{tr('Unsaved', 'غير محفوظ')}</Badge>}</div>
        <div className="row gap-s wrap">
          <Button size="sm" variant="secondary" icon={<Save size={15} />} disabled={!dirty} onClick={save}>{tr('Save', 'حفظ')}</Button>
          <Button size="sm" variant="secondary" icon={<Bug size={15} />} onClick={() => setFixOpen(true)}>{tr('Fix errors', 'إصلاح الأخطاء')}</Button>
          <Button size="sm" variant="secondary" icon={<Download size={15} />} onClick={() => downloadZip(files, project.title)}>ZIP</Button>
          <Button size="sm" variant="secondary" icon={<Github size={15} />} onClick={() => setGhOpen(true)}>GitHub</Button>
          {d.stack.startsWith('csharp') && (
            <Button size="sm" icon={<Hammer size={15} />} loading={busy === 'build'} title={caps?.serverBuilds ? '' : tr('Server builds are not enabled; use GitHub Actions', 'البناء على الخادم غير مفعّل؛ استخدم GitHub Actions')} onClick={async () => {
              setBusy('build');
              try { setBuild(await api<{ file: UploadedFile; log: string }>(`/windows/${project.id}/build`, { method: 'POST' })); }
              catch (e) { const det = (e as { details?: { log?: string } }).details; if (det?.log) setBuild({ log: det.log }); }
              finally { setBusy(null); }
            }}>{tr('Build .exe', 'بناء exe')}</Button>
          )}
        </div>
      </div>
      <div className="win-body">
        <div className="code-split">
          <FileTree files={files} active={active} onOpen={setActive} onChange={(f) => { setFiles(f); setDirty(true); }} />
          {cur ? <CodeEditor path={cur.path} value={cur.content} onChange={(v) => { setFiles(files.map((f) => (f.path === cur.path ? { ...f, content: v } : f))); setDirty(true); }} /> : <div className="pad muted">—</div>}
        </div>
        <aside className="win-side stack">
          <Card title={tr('About', 'نبذة')}><p className="small">{d.description}</p>{d.notes && <p className="muted xsmall">{d.notes}</p>}</Card>
          <Card title={<span className="row gap-s"><Hammer size={15} />{tr('Build steps', 'خطوات البناء')}</span>}>
            <CodeBlock lang="shell" code={d.buildSteps.join('\n')} />
          </Card>
          <Card title={<span className="row gap-s"><Terminal size={15} />{tr('Run', 'التشغيل')}</span>}>
            <CodeBlock lang="shell" code={d.runSteps.join('\n')} />
          </Card>
          {build && (
            <Card title={tr('Build result', 'نتيجة البناء')}>
              {build.file && <a className="btn btn-primary full" href={fileUrl(build.file.id, true)}><Download size={16} />{build.file.name}</a>}
              {build.log && <pre className="log-box" dir="ltr">{build.log}</pre>}
            </Card>
          )}
        </aside>
      </div>
      <Modal open={fixOpen} onClose={() => setFixOpen(false)} title={tr('Debug & fix', 'تصحيح وإصلاح')} wide>
        <div className="stack">
          <Field label={tr('Paste the error or build output', 'الصق الخطأ أو مخرجات البناء')}><textarea rows={8} className="mono small" dir="ltr" value={fix.error} onChange={(e) => setFix({ ...fix, error: e.target.value })} /></Field>
          <Field label={tr('Extra instructions (optional)', 'تعليمات إضافية (اختياري)')}><input value={fix.instruction} onChange={(e) => setFix({ ...fix, instruction: e.target.value })} /></Field>
          <Button icon={<Bug size={16} />} loading={busy === 'fix'} disabled={fix.error.trim().length < 3} onClick={async () => {
            setBusy('fix');
            try {
              const r = await api<{ project: Project<WinData>; explanation: string; changed: string[] }>(`/windows/${project.id}/fix`, { body: { ...fix, files, lang }, ai: true });
              setProject(r.project);
              setFiles(r.project.data.files);
              setDirty(false);
              setFixExplanation(r.explanation + `\n\n**${tr('Changed', 'الملفات المعدلة')}:** ${r.changed.join(', ')}`);
            } finally { setBusy(null); }
          }}>{tr('Find & fix', 'ابحث وأصلح')}</Button>
          {fixExplanation && <Markdown text={fixExplanation} />}
        </div>
      </Modal>
      <GithubModal open={ghOpen} onClose={() => setGhOpen(false)} files={files} defaultRepo={project.title} />
    </div>
  );
}
