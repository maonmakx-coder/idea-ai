import { Router } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { ZipArchive } from 'archiver';
import { z } from 'zod';
import { parse } from '../validate.js';
import { HttpError, NotConfiguredError } from '../errors.js';
import { config } from '../config.js';
import { runAiOperation } from '../services/quota.js';
import { isPremium } from '../services/subscription.js';
import { publicFile, storePath } from '../services/files.js';
import { generateJSON, langInstruction, S } from '../ai/claude.js';
import { cleanFiles, filesSchema, mergeFiles, type ProjectFile } from '../services/sitefiles.js';
import { getOwnedProject, saveProject, toProject } from './projects.js';

export const windowsRouter = Router();

const STACKS = {
  'csharp-winforms': 'C# .NET 8 Windows Forms app. Files: <Name>.csproj (OutputType WinExe, TargetFramework net8.0-windows, UseWindowsForms true), Program.cs, MainForm.cs, MainForm.Designer.cs (programmatic layout is fine), additional classes.',
  'csharp-wpf': 'C# .NET 8 WPF app with MVVM. Files: <Name>.csproj (OutputType WinExe, net8.0-windows, UseWPF true), App.xaml, App.xaml.cs, MainWindow.xaml, MainWindow.xaml.cs, ViewModels/*.cs, Models/*.cs.',
  'python-tkinter': 'Python 3.11 desktop app using Tkinter (ttk themed widgets). Files: main.py, app/*.py modules, requirements.txt (include pyinstaller), app.spec optional.',
  'python-pyqt': 'Python 3.11 desktop app using PySide6. Files: main.py, app/*.py, requirements.txt (PySide6, pyinstaller).',
  electron: 'Electron desktop app. Files: package.json (scripts: start, dist using electron-builder with win nsis + portable targets, build.appId), main.js (contextIsolation true, nodeIntegration false), preload.js, renderer/index.html, renderer/styles.css, renderer/renderer.js.',
} as const;
type Stack = keyof typeof STACKS;

const FILE = S.obj({ path: S.str(), content: S.str() });
const GEN_SCHEMA = S.obj({
  projectName: S.str('PascalCase, letters/digits only'),
  description: S.str(),
  files: S.arr(FILE),
  buildSteps: S.arr(S.str()),
  runSteps: S.arr(S.str()),
  notes: S.str(),
});

/** Deterministic CI workflows that build a real Windows .exe on GitHub's windows-latest runners. */
function workflowFor(stack: Stack, name: string): ProjectFile {
  const header = `name: Build Windows executable\non:\n  push:\n  workflow_dispatch:\njobs:\n  build:\n    runs-on: windows-latest\n    steps:\n      - uses: actions/checkout@v4\n`;
  let steps = '';
  if (stack.startsWith('csharp')) {
    steps = `      - uses: actions/setup-dotnet@v4\n        with:\n          dotnet-version: '8.0.x'\n      - run: dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o out\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${name}-win-x64\n          path: out/*.exe\n`;
  } else if (stack.startsWith('python')) {
    steps = `      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.11'\n      - run: pip install -r requirements.txt pyinstaller\n      - run: pyinstaller --noconfirm --onefile --windowed --name ${name} main.py\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${name}-win-x64\n          path: dist/*.exe\n`;
  } else {
    steps = `      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n      - run: npm install\n      - run: npx electron-builder --win portable nsis --publish never\n      - uses: actions/upload-artifact@v4\n        with:\n          name: ${name}-win-x64\n          path: dist/*.exe\n`;
  }
  return { path: '.github/workflows/build-windows.yml', content: header + steps };
}

windowsRouter.get('/capabilities', (_req, res) => {
  res.json({ dotnet: config.tools.dotnet, serverBuilds: config.tools.serverBuilds && config.tools.dotnet, stacks: Object.keys(STACKS) });
});

windowsRouter.post('/generate', async (req, res) => {
  const b = parse(
    z.object({ prompt: z.string().trim().min(5).max(8000), stack: z.enum(Object.keys(STACKS) as [Stack, ...Stack[]]), lang: z.enum(['ar', 'en']).default('ar') }),
    req.body,
  );
  const result = await runAiOperation(req, res, { tool: 'windows', action: `generate:${b.stack}` }, (signal) =>
    generateJSON<{ projectName: string; description: string; files: ProjectFile[]; buildSteps: string[]; runSteps: string[]; notes: string }>({
      system: `You are a senior Windows desktop developer. Generate a complete, compiling, well-structured project.\nStack: ${STACKS[b.stack]}\nRules: every file in full, no placeholders; clean modern UI; input validation and error handling; a README.md with features, requirements, build and run instructions. Build steps must be exact commands. ${langInstruction(b.lang)} (code identifiers stay in English; UI strings follow the language).`,
      messages: [{ role: 'user', content: b.prompt }],
      schema: GEN_SCHEMA,
      signal,
    }),
  );
  const name = (result.projectName.replace(/[^A-Za-z0-9]/g, '') || 'IdeaApp').slice(0, 40);
  const files = cleanFiles([...result.files, workflowFor(b.stack, name)]);
  const project = saveProject(req.user!.id, 'windows', name, {
    stack: b.stack,
    prompt: b.prompt,
    description: result.description,
    files,
    buildSteps: result.buildSteps,
    runSteps: result.runSteps,
    notes: result.notes,
  });
  res.json({ project: toProject(project) });
});

const FIX_SCHEMA = S.obj({
  explanation: S.str('root cause and what was changed'),
  changedFiles: S.arr(FILE),
  deletedPaths: S.arr(S.str()),
});

windowsRouter.post('/:id/fix', async (req, res) => {
  const b = parse(
    z.object({ error: z.string().trim().min(3).max(20000), instruction: z.string().max(4000).default(''), files: filesSchema.optional(), lang: z.enum(['ar', 'en']).default('ar') }),
    req.body,
  );
  const p = getOwnedProject(req.user!.id, req.params.id);
  const data = JSON.parse(p.data) as { stack: Stack; files: ProjectFile[] };
  const files = b.files ?? data.files;
  const listing = files.map((f) => `<file path="${f.path}">\n${f.content}\n</file>`).join('\n');
  const r = await runAiOperation(req, res, { tool: 'windows', action: 'fix' }, (signal) =>
    generateJSON<{ explanation: string; changedFiles: ProjectFile[]; deletedPaths: string[] }>({
      system: `You debug Windows desktop projects (${STACKS[data.stack]}). Find the root cause of the error and fix it. Return changed files in full. ${langInstruction(b.lang)}`,
      messages: [{ role: 'user', content: `${listing}\n\nError / build output:\n${b.error}\n\n${b.instruction}` }],
      schema: FIX_SCHEMA,
      signal,
    }),
  );
  const merged = mergeFiles(files, r.changedFiles, r.deletedPaths);
  const saved = saveProject(req.user!.id, 'windows', p.title, { ...data, files: merged }, p.id);
  res.json({ project: toProject(saved), explanation: r.explanation, changed: r.changedFiles.map((f) => f.path) });
});

/**
 * Optional server-side .exe build for C# projects. Disabled unless the operator sets
 * ENABLE_SERVER_BUILDS=true on an isolated build host with the .NET SDK installed,
 * because compiling generated projects executes MSBuild logic.
 */
windowsRouter.post('/:id/build', async (req, res) => {
  const p = getOwnedProject(req.user!.id, req.params.id);
  const data = JSON.parse(p.data) as { stack: Stack; files: ProjectFile[] };
  if (!isPremium(req.user!.id)) throw new HttpError(402, 'PREMIUM_REQUIRED', 'Server-side .exe builds require an active subscription.');
  if (!data.stack.startsWith('csharp')) {
    throw new HttpError(400, 'UNSUPPORTED', 'Server builds support C#/.NET projects. Python and Electron executables are built by the included GitHub Actions workflow.');
  }
  if (!config.tools.serverBuilds || !config.tools.dotnet) {
    throw new NotConfiguredError('Server-side .exe build', 'install the .NET 8 SDK on an isolated build server and set ENABLE_SERVER_BUILDS=true. Alternatively push to GitHub: the included workflow builds the .exe');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-build-'));
  try {
    for (const f of data.files) {
      const target = path.join(dir, f.path);
      if (!target.startsWith(dir)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content);
    }
    const log = await new Promise<string>((resolve, reject) => {
      execFile(
        'dotnet',
        ['publish', '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-p:PublishSingleFile=true', '-p:EnableWindowsTargeting=true', '-o', path.join(dir, 'out')],
        { cwd: dir, timeout: 10 * 60_000, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } },
        (err, stdout, stderr) => (err ? reject(new HttpError(422, 'BUILD_FAILED', 'Build failed', { log: (stdout + stderr).slice(-20000) })) : resolve(stdout)),
      );
    });
    const zipPath = path.join(os.tmpdir(), `idea-exe-${crypto.randomUUID()}.zip`);
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(zipPath);
      const zip = new ZipArchive({ zlib: { level: 9 } });
      out.on('close', () => resolve());
      zip.on('error', reject);
      zip.pipe(out);
      zip.directory(path.join(dir, 'out'), false);
      void zip.finalize();
    });
    const row = storePath(req.user!.id, zipPath, `${p.title}-win-x64.zip`, 'application/zip', 'build');
    res.json({ file: publicFile(row), log: log.slice(-8000) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
