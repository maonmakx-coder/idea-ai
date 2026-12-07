import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Code2, Download, Eye, GitBranch as Github, Globe, MousePointerClick, Rocket, Save, Send, Sparkles, Trash2, Copy, Check, Upload } from 'lucide-react';
import { api, type Project, type ProjectFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { applyBodyEdit, buildPreview, buildPublishFiles, isReactProject } from '../lib/preview';
import { downloadZip, readZip } from '../lib/download';
import { PreviewFrame, type IdeaMessage } from '../components/PreviewFrame';
import { FileTree } from '../components/FileTree';
import { CodeEditor } from '../components/CodeEditor';
import { Markdown } from '../components/Markdown';
import { Button, Field, Modal, PageHeader, Tabs } from '../components/ui';

interface SiteData {
  framework: 'html' | 'react';
  kind: string;
  prompt: string;
  lang: string;
  files: ProjectFile[];
  chat?: { role: string; content: string }[];
}

export default function WebsiteBuilder() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [project, setProject] = useState<Project<SiteData> | null>(null);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<'preview' | 'code' | 'visual'>('preview');
  const [page, setPage] = useState('index.html');
  const [activeFile, setActiveFile] = useState('index.html');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ prompt: '', kind: 'website', framework: 'html' });
  const [instruction, setInstruction] = useState('');
  const [publishOpen, setPublishOpen] = useState(false);
  const [ghOpen, setGhOpen] = useState(false);
  const [selected, setSelected] = useState<IdeaMessage | null>(null);
  const visualRef = useRef<HTMLIFrameElement>(null);
  const projectId = params.get('project');

  useEffect(() => {
    if (!projectId) {
      setProject(null);
      setFiles([]);
      return;
    }
    api<{ project: Project<SiteData> }>(`/projects/${projectId}`).then((r) => {
      setProject(r.project);
      setFiles(r.project.data.files ?? []);
      setDirty(false);
      setPage('index.html');
      setActiveFile(r.project.data.files?.[0]?.path ?? 'index.html');
    }).catch(() => setParams({}));
  }, [projectId, setParams]);

  const react = isReactProject(files);
  const pages = useMemo(() => files.filter((f) => /\.html?$/.test(f.path)).map((f) => f.path), [files]);
  const preview = useMemo(() => (files.length ? buildPreview(files, page, 'run') : null), [files, page]);
  const visual = useMemo(() => (files.length && tab === 'visual' && !react ? buildPreview(files, page, 'edit') : null), [files, page, tab, react]);

  const updateFiles = (f: ProjectFile[]) => {
    setFiles(f);
    setDirty(true);
  };

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api<{ project: Project<SiteData>; summary: string }>('/website/generate', { body: { ...form, lang }, ai: true });
      toast('success', tr('Website generated!', 'تم إنشاء الموقع!'));
      setParams({ project: r.project.id });
    } catch {
      /* handled globally */
    } finally {
      setBusy(false);
    }
  };

  const refine = async () => {
    if (!project || !instruction.trim()) return;
    setBusy(true);
    try {
      const r = await api<{ project: Project<SiteData>; summary: string; changed: string[] }>(`/website/${project.id}/refine`, { body: { instruction, lang, files }, ai: true });
      setProject(r.project);
      setFiles(r.project.data.files);
      setDirty(false);
      setInstruction('');
      toast('success', tr(`Updated ${r.changed.length} file(s)`, `تم تحديث ${r.changed.length} ملف`));
    } catch {
      /* global */
    } finally {
      setBusy(false);
    }
  };

  const save = useCallback(async () => {
    if (!project) return;
    setSaving(true);
    try {
      const r = await api<{ project: Project<SiteData> }>(`/projects/${project.id}`, { method: 'PUT', body: { data: { ...project.data, files } } });
      setProject(r.project);
      setDirty(false);
      toast('success', tr('Saved', 'تم الحفظ'));
    } finally {
      setSaving(false);
    }
  }, [project, files, toast, tr]);

  const onPreviewMessage = useCallback((m: IdeaMessage) => {
    if (m.type === 'navigate') {
      const target = String(m.path).replace(/^\.?\//, '').split('#')[0].split('?')[0];
      const found = [target, `${target}.html`, `${target}/index.html`].find((p) => pages.includes(p));
      if (found) setPage(found);
    }
  }, [pages]);

  const onVisualMessage = useCallback((m: IdeaMessage) => {
    if (m.type === 'select') setSelected(m);
    if (m.type === 'extracted') {
      setFiles((fs) => fs.map((f) => (f.path === page ? { ...f, content: applyBodyEdit(f.content, String(m.html)) } : f)));
      setDirty(true);
      toast('success', tr('Visual edits applied to the source', 'تم تطبيق التعديلات المرئية على الكود'));
    }
  }, [page, toast, tr]);

  const cmd = (c: Record<string, unknown>) => visualRef.current?.contentWindow?.postMessage({ __ideaCmd: 1, ...c }, '*');

  if (!project) {
    return (
      <div className="page narrow">
        <PageHeader icon={<Globe />} title={tr('AI Website Builder', 'منشئ المواقع بالذكاء الاصطناعي')} subtitle={tr('Describe the site you want. IDEA AI writes complete, responsive code you can preview, edit, download and publish.', 'صف الموقع الذي تريده. يكتب IDEA AI كوداً كاملاً متجاوباً يمكنك معاينته وتعديله وتنزيله ونشره.')} />
        <div className="card stack">
          <Field label={tr('Describe your website', 'صف موقعك')}>
            <textarea rows={6} value={form.prompt} onChange={(e) => setForm({ ...form, prompt: e.target.value })} placeholder={tr('e.g. A modern website for a dental clinic in Dubai with services, doctors, booking form and testimonials', 'مثال: موقع حديث لعيادة أسنان في دبي يتضمن الخدمات والأطباء ونموذج حجز وآراء العملاء')} />
          </Field>
          <div className="grid-2">
            <Field label={tr('Type', 'النوع')}>
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="website">{tr('Multi-page website', 'موقع متعدد الصفحات')}</option>
                <option value="landing">{tr('Landing page', 'صفحة هبوط')}</option>
                <option value="store">{tr('Online store', 'متجر إلكتروني')}</option>
              </select>
            </Field>
            <Field label={tr('Technology', 'التقنية')}>
              <select value={form.framework} onChange={(e) => setForm({ ...form, framework: e.target.value })}>
                <option value="html">HTML + CSS + JavaScript</option>
                <option value="react">React + Vite</option>
              </select>
            </Field>
          </div>
          <div className="row gap-s wrap">
            <Button icon={<Sparkles size={16} />} loading={busy} disabled={form.prompt.trim().length < 5} onClick={generate}>
              {busy ? tr('Building your website… (can take a minute)', 'جارٍ بناء موقعك… (قد يستغرق دقيقة)') : tr('Generate website', 'إنشاء الموقع')}
            </Button>
            <ImportZip onImport={async (fs, name) => {
              const r = await api<{ project: Project }>('/projects', { body: { type: 'website', title: name, data: { framework: isReactProject(fs) ? 'react' : 'html', kind: 'website', prompt: '', lang, files: fs } } });
              setParams({ project: r.project.id });
            }} />
          </div>
          <p className="muted xsmall">{tr('Uses 1 AI operation. Failed generations are not counted.', 'يستهلك عملية ذكاء اصطناعي واحدة. لا تُحتسب المحاولات الفاشلة.')}</p>
        </div>
      </div>
    );
  }

  const current = files.find((f) => f.path === activeFile);

  return (
    <div className="builder">
      <div className="builder-top">
        <div className="row gap-s grow ellipsis">
          <Globe size={18} />
          <strong className="ellipsis">{project.title}</strong>
          {dirty && <span className="badge badge-warn">{tr('Unsaved', 'غير محفوظ')}</span>}
          {project.publishedSlug && <a className="badge badge-success" href={`/sites/${project.publishedSlug}/`} target="_blank" rel="noreferrer">{tr('Live', 'منشور')}</a>}
        </div>
        <Tabs value={tab} onChange={setTab} tabs={[
          { id: 'preview', label: tr('Preview', 'معاينة'), icon: <Eye size={15} /> },
          { id: 'code', label: tr('Code', 'الكود'), icon: <Code2 size={15} /> },
          { id: 'visual', label: tr('Visual edit', 'تحرير مرئي'), icon: <MousePointerClick size={15} /> },
        ]} />
        <div className="row gap-s">
          <Button size="sm" variant="secondary" icon={<Save size={15} />} loading={saving} disabled={!dirty} onClick={save}>{tr('Save', 'حفظ')}</Button>
          <Button size="sm" variant="secondary" icon={<Download size={15} />} onClick={() => downloadZip(files, project.title)}>ZIP</Button>
          <Button size="sm" variant="secondary" icon={<Github size={15} />} onClick={() => setGhOpen(true)}>GitHub</Button>
          <Button size="sm" icon={<Rocket size={15} />} onClick={() => setPublishOpen(true)}>{tr('Publish', 'نشر')}</Button>
        </div>
      </div>
      <div className="builder-body">
        <aside className="builder-side">
          <div className="side-chat">
            {(project.data.chat ?? []).slice(-12).map((m, i) => (
              <div key={i} className={`mini-msg ${m.role}`}><Markdown text={m.content} /></div>
            ))}
          </div>
          <div className="side-input">
            <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={tr('Ask for changes: "add a pricing section", "make the header sticky"…', 'اطلب تعديلات: "أضف قسم الأسعار"، "اجعل الهيدر ثابتاً"…')}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void refine(); } }} />
            <Button icon={<Send size={15} className="flip-rtl" />} loading={busy} disabled={!instruction.trim()} onClick={refine} className="full">{tr('Apply with AI', 'تطبيق بالذكاء الاصطناعي')}</Button>
          </div>
          {pages.length > 1 && (
            <div className="side-pages">
              <span className="muted xsmall">{tr('Pages', 'الصفحات')}</span>
              {pages.map((p) => <button key={p} className={`chip ${page === p ? 'active' : ''}`} onClick={() => setPage(p)}>{p}</button>)}
            </div>
          )}
        </aside>
        <section className="builder-main">
          {tab === 'preview' && preview && <PreviewFrame html={preview.html} onMessage={onPreviewMessage} toolbar={<span className="muted small mono">{page}</span>} />}
          {tab === 'code' && (
            <div className="code-split">
              <FileTree files={files} active={activeFile} onOpen={setActiveFile} onChange={updateFiles} />
              {current ? <CodeEditor path={current.path} value={current.content} onChange={(v) => updateFiles(files.map((f) => (f.path === current.path ? { ...f, content: v } : f)))} /> : <div className="pad muted">{tr('Select a file', 'اختر ملفاً')}</div>}
            </div>
          )}
          {tab === 'visual' && (react ? (
            <div className="pad muted">{tr('Visual editing is available for HTML projects. For React projects use the Code tab or AI instructions.', 'التحرير المرئي متاح لمشاريع HTML. لمشاريع React استخدم تبويب الكود أو تعليمات الذكاء الاصطناعي.')}</div>
          ) : visual && (
            <div className="visual-split">
              <PreviewFrame html={visual.html} frameRef={visualRef} onMessage={onVisualMessage} showConsole={false}
                toolbar={<Button size="sm" icon={<Check size={14} />} onClick={() => cmd({ cmd: 'extract' })}>{tr('Apply edits to code', 'تطبيق التعديلات على الكود')}</Button>} />
              <div className="inspector">
                <h4>{tr('Inspector', 'الخصائص')}</h4>
                {!selected ? <p className="muted small">{tr('Click any element in the page. Text becomes editable directly.', 'انقر على أي عنصر في الصفحة. يصبح النص قابلاً للتحرير مباشرة.')}</p> : (
                  <div className="stack">
                    <span className="badge">&lt;{String(selected.tag)}&gt;</span>
                    <Field label={tr('Text colour', 'لون النص')}><input type="color" onChange={(e) => cmd({ cmd: 'style', prop: 'color', value: e.target.value })} /></Field>
                    <Field label={tr('Background', 'الخلفية')}><input type="color" onChange={(e) => cmd({ cmd: 'style', prop: 'background', value: e.target.value })} /></Field>
                    <Field label={tr('Font size (px)', 'حجم الخط')}><input type="number" min={8} max={120} defaultValue={parseInt(String(selected.fontSize)) || 16} onChange={(e) => cmd({ cmd: 'style', prop: 'fontSize', value: `${e.target.value}px` })} /></Field>
                    <Field label={tr('Padding', 'الحشوة')}><input type="range" min={0} max={80} defaultValue={0} onChange={(e) => cmd({ cmd: 'style', prop: 'padding', value: `${e.target.value}px` })} /></Field>
                    <Field label={tr('Corner radius', 'استدارة الزوايا')}><input type="range" min={0} max={60} defaultValue={0} onChange={(e) => cmd({ cmd: 'style', prop: 'borderRadius', value: `${e.target.value}px` })} /></Field>
                    {selected.tag === 'img' && <Field label={tr('Image URL', 'رابط الصورة')}><input dir="ltr" defaultValue={String(selected.src)} onBlur={(e) => cmd({ cmd: 'src', value: e.target.value })} /></Field>}
                    <div className="row gap-s">
                      <Button size="sm" variant="secondary" icon={<Copy size={14} />} onClick={() => cmd({ cmd: 'duplicate' })}>{tr('Duplicate', 'تكرار')}</Button>
                      <Button size="sm" variant="danger" icon={<Trash2 size={14} />} onClick={() => { cmd({ cmd: 'delete' }); setSelected(null); }}>{tr('Delete', 'حذف')}</Button>
                    </div>
                    <p className="muted xsmall">{tr('Remember to press "Apply edits to code", then Save.', 'لا تنسَ الضغط على "تطبيق التعديلات على الكود" ثم حفظ.')}</p>
                  </div>
                )}
              </div>
            </div>
          ))}
          {preview && preview.errors.length > 0 && tab === 'preview' && <div className="notice notice-warn small" dir="ltr">{preview.errors.slice(0, 3).join(' • ')}</div>}
        </section>
      </div>
      <PublishModal open={publishOpen} onClose={() => setPublishOpen(false)} project={project} files={files} onPublished={(slug) => setProject({ ...project, publishedSlug: slug })} />
      <GithubModal open={ghOpen} onClose={() => setGhOpen(false)} files={files} defaultRepo={project.title} />
    </div>
  );
}

function ImportZip({ onImport }: { onImport: (files: ProjectFile[], name: string) => Promise<void> }) {
  const { tr } = useI18n();
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="secondary" icon={<Upload size={16} />} onClick={() => ref.current?.click()}>{tr('Import ZIP', 'استيراد ZIP')}</Button>
      <input ref={ref} type="file" accept=".zip" hidden onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const files = await readZip(f);
        if (files.length) await onImport(files, f.name.replace(/\.zip$/i, ''));
      }} />
    </>
  );
}

function PublishModal({ open, onClose, project, files, onPublished }: { open: boolean; onClose: () => void; project: Project; files: ProjectFile[]; onPublished: (slug: string) => void }) {
  const { tr } = useI18n();
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setSlug(project.publishedSlug ?? '');
      setUrl(project.publishedSlug ? `${location.origin}/sites/${project.publishedSlug}/` : null);
    }
  }, [open, project.publishedSlug]);
  const publish = async () => {
    setBusy(true);
    try {
      const r = await api<{ url: string; slug: string }>(`/website/${project.id}/publish`, { body: { files: buildPublishFiles(files), ...(slug ? { slug } : {}) } });
      setUrl(r.url);
      onPublished(r.slug);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={tr('Publish website', 'نشر الموقع')}>
      <div className="stack">
        <p className="muted small">{tr('Your site will be hosted at a public URL. Publishing is a premium feature.', 'سيتم استضافة موقعك على رابط عام. النشر ميزة بريميوم.')}</p>
        <Field label={tr('Address (optional)', 'العنوان (اختياري)')} hint={tr('lowercase letters, numbers and dashes', 'حروف إنجليزية صغيرة وأرقام وشرطات')}>
          <input dir="ltr" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} placeholder="my-site" />
        </Field>
        {url && <div className="notice notice-success" dir="ltr"><a href={url} target="_blank" rel="noreferrer">{url}</a></div>}
        <div className="row gap-s end">
          {project.publishedSlug && <Button variant="ghost" onClick={async () => { await api(`/website/${project.id}/unpublish`, { method: 'POST' }); setUrl(null); onPublished(''); }}>{tr('Unpublish', 'إلغاء النشر')}</Button>}
          <Button icon={<Rocket size={16} />} loading={busy} onClick={publish}>{project.publishedSlug ? tr('Update live site', 'تحديث الموقع المنشور') : tr('Publish', 'نشر')}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function GithubModal({ open, onClose, files, defaultRepo }: { open: boolean; onClose: () => void; files: ProjectFile[]; defaultRepo: string }) {
  const { tr } = useI18n();
  const [f, setF] = useState({ token: '', repo: '', private: true });
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setF((s) => ({ ...s, repo: defaultRepo.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'idea-ai-project' }));
      setUrl(null);
    }
  }, [open, defaultRepo]);
  return (
    <Modal open={open} onClose={onClose} title={<span className="row gap-s"><Github size={18} />{tr('Export to GitHub', 'التصدير إلى GitHub')}</span>}>
      <div className="stack">
        <Field label={tr('GitHub personal access token', 'رمز الوصول الشخصي في GitHub')} hint={tr('Needs "repo" scope (classic) or Contents: read & write. Used once, never stored.', 'يحتاج صلاحية repo أو Contents: read & write. يُستخدم مرة واحدة ولا يُخزّن.')}>
          <input type="password" dir="ltr" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} autoComplete="off" />
        </Field>
        <Field label={tr('Repository name', 'اسم المستودع')}><input dir="ltr" value={f.repo} onChange={(e) => setF({ ...f, repo: e.target.value })} /></Field>
        <label className="row gap-s"><input type="checkbox" checked={f.private} onChange={(e) => setF({ ...f, private: e.target.checked })} />{tr('Private repository', 'مستودع خاص')}</label>
        {url && <div className="notice notice-success" dir="ltr"><a href={url} target="_blank" rel="noreferrer">{url}</a></div>}
        <div className="row end">
          <Button icon={<Github size={16} />} loading={busy} disabled={f.token.length < 20 || !f.repo} onClick={async () => {
            setBusy(true);
            try {
              const r = await api<{ url: string }>('/github/export', { body: { ...f, files } });
              setUrl(r.url);
            } finally {
              setBusy(false);
            }
          }}>{tr('Push to GitHub', 'رفع إلى GitHub')}</Button>
        </div>
      </div>
    </Modal>
  );
}
