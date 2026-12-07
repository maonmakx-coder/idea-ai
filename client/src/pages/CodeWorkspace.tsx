import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Code2, Play, Sparkles, BookOpen, Bug, Download, Save, GitBranch as Github, FolderPlus, X, Upload } from 'lucide-react';
import { api, type Project, type ProjectFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { buildPreview, buildPythonRunner, buildScriptRunner } from '../lib/preview';
import { downloadZip, readZip } from '../lib/download';
import { FileTree } from '../components/FileTree';
import { CodeEditor } from '../components/CodeEditor';
import { PreviewFrame } from '../components/PreviewFrame';
import { Markdown } from '../components/Markdown';
import { Badge, Button } from '../components/ui';
import { GithubModal } from './WebsiteBuilder';

const LANGS = ['html', 'css', 'javascript', 'typescript', 'react', 'node', 'python', 'csharp', 'sql'] as const;
type CodeLang = (typeof LANGS)[number];

const STARTERS: Record<string, ProjectFile[]> = {
  html: [
    { path: 'index.html', content: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>IDEA AI</title>\n  <link rel="stylesheet" href="styles.css">\n</head>\n<body>\n  <h1>Hello, IDEA AI 👋</h1>\n  <button id="btn">Click me</button>\n  <script src="main.js"></script>\n</body>\n</html>\n' },
    { path: 'styles.css', content: 'body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #0b1026; color: #fff; }\nbutton { padding: .7rem 1.2rem; border-radius: 10px; border: 0; background: #8b5cf6; color: #fff; cursor: pointer; }\n' },
    { path: 'main.js', content: "document.getElementById('btn').addEventListener('click', () => {\n  console.log('Clicked at', new Date().toLocaleTimeString());\n});\n" },
  ],
  react: [
    { path: 'index.html', content: '<!doctype html>\n<html>\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>React</title></head>\n<body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body>\n</html>\n' },
    { path: 'src/main.jsx', content: "import { createRoot } from 'react-dom/client';\nimport App from './App.jsx';\nimport './styles.css';\n\ncreateRoot(document.getElementById('root')).render(<App />);\n" },
    { path: 'src/App.jsx', content: "import { useState } from 'react';\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <main>\n      <h1>React + IDEA AI</h1>\n      <button onClick={() => setCount((c) => c + 1)}>Count: {count}</button>\n    </main>\n  );\n}\n" },
    { path: 'src/styles.css', content: 'main { font-family: system-ui; text-align: center; padding: 3rem; }\nbutton { font-size: 1.1rem; padding: .6rem 1.2rem; }\n' },
  ],
  python: [{ path: 'main.py', content: 'def greet(name: str) -> str:\n    return f"Hello, {name}!"\n\nfor n in ["IDEA", "AI"]:\n    print(greet(n))\n' }],
  javascript: [{ path: 'main.js', content: "const nums = [1, 2, 3, 4, 5];\nconsole.log('Sum:', nums.reduce((a, b) => a + b, 0));\n" }],
  typescript: [{ path: 'main.ts', content: "interface User { name: string; age: number }\nconst users: User[] = [{ name: 'Sara', age: 28 }, { name: 'Omar', age: 34 }];\nconsole.log(users.map((u) => `${u.name} (${u.age})`).join(', '));\n" }],
  node: [{ path: 'server.js', content: "import http from 'node:http';\n\nconst server = http.createServer((req, res) => {\n  res.writeHead(200, { 'Content-Type': 'application/json' });\n  res.end(JSON.stringify({ ok: true, path: req.url }));\n});\n\nserver.listen(3000, () => console.log('http://localhost:3000'));\n" }, { path: 'package.json', content: '{\n  "name": "idea-node-app",\n  "type": "module",\n  "scripts": { "start": "node server.js" }\n}\n' }],
  csharp: [{ path: 'Program.cs', content: 'using System;\n\nConsole.WriteLine("Hello from C#!");\n' }, { path: 'App.csproj', content: '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n    <TargetFramework>net8.0</TargetFramework>\n    <ImplicitUsings>enable</ImplicitUsings>\n    <Nullable>enable</Nullable>\n  </PropertyGroup>\n</Project>\n' }],
  sql: [{ path: 'schema.sql', content: 'CREATE TABLE customers (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL,\n  email TEXT UNIQUE\n);\n\nSELECT * FROM customers;\n' }],
  css: [{ path: 'index.html', content: '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body><div class="card">CSS playground</div></body></html>\n' }, { path: 'styles.css', content: '.card { margin: 3rem auto; max-width: 320px; padding: 2rem; border-radius: 16px; background: linear-gradient(135deg,#8b5cf6,#3b82f6); color: white; font: 600 1.2rem system-ui; text-align: center; }\n' }],
};

export default function CodeWorkspace() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [language, setLanguage] = useState<CodeLang>('html');
  const [files, setFiles] = useState<ProjectFile[]>(STARTERS.html);
  const [folders, setFolders] = useState<string[]>([]);
  const [active, setActive] = useState('index.html');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [title, setTitle] = useState('My code project');
  const [prompt, setPrompt] = useState('');
  const [errorText, setErrorText] = useState('');
  const [panel, setPanel] = useState<'preview' | 'ai'>('preview');
  const [aiOut, setAiOut] = useState('');
  const [issues, setIssues] = useState<{ line: number; severity: string; message: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [runNonce, setRunNonce] = useState(0);
  const [ghOpen, setGhOpen] = useState(false);

  useEffect(() => {
    const id = params.get('project');
    if (!id) return;
    api<{ project: Project<{ language: CodeLang; files: ProjectFile[]; folders?: string[] }> }>(`/projects/${id}`).then((r) => {
      if (r.project.type !== 'code') return;
      setProjectId(r.project.id);
      setTitle(r.project.title);
      setLanguage(r.project.data.language ?? 'html');
      setFiles(r.project.data.files ?? []);
      setFolders(r.project.data.folders ?? []);
      setActive(r.project.data.files?.[0]?.path ?? '');
    }).catch(() => {});
  }, [params]);

  const cur = files.find((f) => f.path === active);
  const runnable = useMemo(() => {
    void runNonce;
    if (['html', 'css', 'react'].includes(language) || files.some((f) => f.path.endsWith('.html'))) return buildPreview(files).html;
    if (!cur) return null;
    if (/\.py$/.test(cur.path)) return buildPythonRunner(cur.content);
    if (/\.(m?js|ts)$/.test(cur.path) && language !== 'node') return buildScriptRunner(cur.content, cur.path.endsWith('.ts'));
    return null;
    // runNonce forces re-run
  }, [files, cur, language, runNonce]);

  const call = useCallback(async (kind: 'generate' | 'explain' | 'fix') => {
    setBusy(kind);
    setPanel('ai');
    try {
      if (kind === 'generate') {
        const r = await api<{ files: ProjectFile[]; explanation: string }>('/code/generate', { body: { prompt, language, files, lang }, ai: true });
        const map = new Map(files.map((f) => [f.path, f]));
        r.files.forEach((f) => map.set(f.path, f));
        setFiles([...map.values()]);
        if (r.files[0]) setActive(r.files[0].path);
        setAiOut(r.explanation);
        setIssues([]);
      } else if (kind === 'explain' && cur) {
        const r = await api<{ explanation: string }>('/code/explain', { body: { code: cur.content, language, lang }, ai: true });
        setAiOut(r.explanation);
      } else if (kind === 'fix' && cur) {
        const r = await api<{ code: string; issues: typeof issues; explanation: string }>('/code/fix', { body: { code: cur.content, language, error: errorText, path: cur.path, lang }, ai: true });
        setFiles(files.map((f) => (f.path === cur.path ? { ...f, content: r.code } : f)));
        setIssues(r.issues);
        setAiOut(r.explanation);
      }
    } finally {
      setBusy(null);
    }
  }, [prompt, language, files, lang, cur, errorText]);

  const save = async () => {
    const body = { type: 'code', title, data: { language, files, folders } };
    const r = projectId ? await api<{ project: Project }>(`/projects/${projectId}`, { method: 'PUT', body }) : await api<{ project: Project }>('/projects', { body });
    setProjectId(r.project.id);
    setParams({ project: r.project.id }, { replace: true });
    toast('success', tr('Saved', 'تم الحفظ'));
  };

  return (
    <div className="builder">
      <div className="builder-top">
        <div className="row gap-s grow">
          <Code2 size={18} />
          <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} />
          <select value={language} onChange={(e) => {
            const l = e.target.value as CodeLang;
            setLanguage(l);
            if (!projectId && confirm(tr('Load a starter template for this language?', 'تحميل قالب بداية لهذه اللغة؟'))) {
              const s = STARTERS[l] ?? STARTERS.javascript;
              setFiles(s);
              setActive(s[0].path);
            }
          }}>{LANGS.map((l) => <option key={l} value={l}>{l}</option>)}</select>
        </div>
        <div className="row gap-s wrap">
          <Button size="sm" variant="secondary" icon={<Play size={15} />} onClick={() => { setPanel('preview'); setRunNonce((n) => n + 1); }}>{tr('Run', 'تشغيل')}</Button>
          <Button size="sm" variant="secondary" icon={<Save size={15} />} onClick={save}>{tr('Save', 'حفظ')}</Button>
          <Button size="sm" variant="secondary" icon={<Download size={15} />} onClick={() => downloadZip(files, title)}>ZIP</Button>
          <label className="btn btn-sm btn-ghost"><Upload size={15} /><span>{tr('Import', 'استيراد')}</span><input type="file" accept=".zip" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) { const fs = await readZip(f); if (fs.length) { setFiles(fs); setActive(fs[0].path); } } }} /></label>
          <Button size="sm" variant="secondary" icon={<Github size={15} />} onClick={() => setGhOpen(true)}>GitHub</Button>
        </div>
      </div>
      <div className="ws-body">
        <FileTree files={files} active={active} onOpen={setActive} onChange={setFiles} folders={folders} onFoldersChange={setFolders} />
        <div className="ws-editor">
          <div className="ws-ai-bar">
            <input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr('Ask AI to write or change code…', 'اطلب من الذكاء الاصطناعي كتابة أو تعديل الكود…')} onKeyDown={(e) => e.key === 'Enter' && prompt.trim() && void call('generate')} />
            <Button size="sm" icon={<Sparkles size={14} />} loading={busy === 'generate'} disabled={prompt.trim().length < 3} onClick={() => call('generate')}>{tr('Generate', 'توليد')}</Button>
            <Button size="sm" variant="secondary" icon={<BookOpen size={14} />} loading={busy === 'explain'} disabled={!cur} onClick={() => call('explain')}>{tr('Explain', 'اشرح')}</Button>
            <Button size="sm" variant="secondary" icon={<Bug size={14} />} loading={busy === 'fix'} disabled={!cur} onClick={() => call('fix')}>{tr('Fix', 'أصلح')}</Button>
          </div>
          {issues.length > 0 && (
            <div className="issues">
              {issues.map((i, k) => <div key={k} className={`issue issue-${i.severity}`}><Badge tone={i.severity === 'error' ? 'danger' : i.severity === 'warning' ? 'warn' : 'default'}>{i.line ? `L${i.line}` : i.severity}</Badge> {i.message}</div>)}
              <button className="icon-btn" onClick={() => setIssues([])}><X size={14} /></button>
            </div>
          )}
          {cur ? <CodeEditor path={cur.path} value={cur.content} onChange={(v) => setFiles(files.map((f) => (f.path === cur.path ? { ...f, content: v } : f)))} /> : <div className="pad muted"><FolderPlus /> {tr('Create a file to start', 'أنشئ ملفاً للبدء')}</div>}
          <textarea className="error-input mono small" dir="ltr" rows={2} value={errorText} onChange={(e) => setErrorText(e.target.value)} placeholder={tr('Optional: paste an error message for "Fix"', 'اختياري: الصق رسالة الخطأ لاستخدامها مع "أصلح"')} />
        </div>
        <div className="ws-right">
          <div className="seg">
            <button className={panel === 'preview' ? 'active' : ''} onClick={() => setPanel('preview')}>{tr('Preview / Console', 'المعاينة / الطرفية')}</button>
            <button className={panel === 'ai' ? 'active' : ''} onClick={() => setPanel('ai')}>{tr('AI output', 'مخرجات الذكاء')}</button>
          </div>
          {panel === 'preview' ? (
            runnable ? <PreviewFrame key={runNonce} html={runnable} /> : (
              <div className="pad muted small">
                {language === 'csharp' ? tr('C# runs with the .NET SDK: dotnet run', 'يعمل C# باستخدام ‎.NET SDK: dotnet run') : language === 'node' ? tr('Node.js servers run locally: npm start', 'خوادم Node.js تعمل محلياً: npm start') : language === 'sql' ? tr('Run SQL in your database client (SQLite, PostgreSQL, SQL Server…).', 'شغّل SQL في عميل قاعدة البيانات.') : tr('Nothing to run for this file.', 'لا يوجد ما يمكن تشغيله لهذا الملف.')}
                <p className="xsmall">{tr('In-browser execution: HTML/CSS/JS, React, TypeScript, Python (WebAssembly).', 'التشغيل داخل المتصفح: HTML/CSS/JS و React و TypeScript و Python (WebAssembly).')}</p>
              </div>
            )
          ) : <div className="ai-out">{busy ? <div className="pad muted">…</div> : aiOut ? <Markdown text={aiOut} /> : <p className="muted pad small">{tr('Explanations and fixes appear here.', 'تظهر الشروحات والإصلاحات هنا.')}</p>}</div>}
        </div>
      </div>
      <GithubModal open={ghOpen} onClose={() => setGhOpen(false)} files={files} defaultRepo={title} />
    </div>
  );
}
