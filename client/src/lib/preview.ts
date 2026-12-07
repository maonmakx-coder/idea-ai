import { transform } from 'sucrase';
import type { ProjectFile } from './api';

/**
 * Builds a self-contained HTML document for the sandboxed preview iframe.
 * - Static sites: inlines local CSS/JS and intercepts page navigation.
 * - React/TS sites: transpiles JSX/TS in the browser (sucrase) and wires modules through an import map.
 */

const REACT_VERSION = '18.3.1';
const BARE: Record<string, string> = {
  react: `https://esm.sh/react@${REACT_VERSION}`,
  'react/': `https://esm.sh/react@${REACT_VERSION}/`,
  'react-dom': `https://esm.sh/react-dom@${REACT_VERSION}`,
  'react-dom/': `https://esm.sh/react-dom@${REACT_VERSION}/`,
};

const esc = (s: string) => s.replace(/<\/script/gi, '<\\/script');

function bridgeScript(mode: 'run' | 'edit') {
  return `<script data-idea-injected>
(function(){
  var send=function(m){try{parent.postMessage(Object.assign({__idea:1},m),'*')}catch(e){}};
  ['log','info','warn','error'].forEach(function(l){var o=console[l];console[l]=function(){try{send({type:'console',level:l,args:[].slice.call(arguments).map(function(a){try{return typeof a==='object'?JSON.stringify(a):String(a)}catch(e){return String(a)}})})}catch(e){};o.apply(console,arguments)}});
  window.addEventListener('error',function(e){send({type:'console',level:'error',args:[e.message+(e.lineno?' (line '+e.lineno+')':'')]})});
  window.addEventListener('unhandledrejection',function(e){send({type:'console',level:'error',args:['Unhandled promise rejection: '+(e.reason&&e.reason.message||e.reason)]})});
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('a[href]');
    if(!a)return;
    var h=a.getAttribute('href');
    if(${mode === 'edit' ? 'true' : 'false'}){e.preventDefault();}
    if(h&&!/^(https?:|mailto:|tel:|#|javascript:)/i.test(h)){e.preventDefault();if(${mode === 'run' ? 'true' : 'false'})send({type:'navigate',path:h});}
  },true);
  ${mode === 'edit' ? EDIT_SCRIPT : ''}
})();
</script>`;
}

const EDIT_SCRIPT = `
  var sel=null;
  var st=document.createElement('style');st.setAttribute('data-idea-injected','');
  st.textContent='[data-idea-hover]{outline:2px dashed #8b5cf6!important;outline-offset:2px}[data-idea-sel]{outline:2px solid #8b5cf6!important;outline-offset:2px}';
  document.head.appendChild(st);
  document.addEventListener('mouseover',function(e){var t=e.target;if(t===document.body||t===document.documentElement)return;t.setAttribute('data-idea-hover','')},true);
  document.addEventListener('mouseout',function(e){e.target.removeAttribute&&e.target.removeAttribute('data-idea-hover')},true);
  document.addEventListener('click',function(e){
    var t=e.target;if(t===document.body||t===document.documentElement)return;
    e.preventDefault();e.stopPropagation();
    if(sel){sel.removeAttribute('data-idea-sel');if(sel.getAttribute('contenteditable')==='true')sel.removeAttribute('contenteditable')}
    sel=t;sel.setAttribute('data-idea-sel','');
    if(!sel.children.length||/^(H[1-6]|P|SPAN|A|BUTTON|LI|LABEL|STRONG|EM|SMALL|TD|TH)$/.test(sel.tagName)){sel.setAttribute('contenteditable','true');sel.focus()}
    var cs=getComputedStyle(sel);
    send({type:'select',tag:sel.tagName.toLowerCase(),text:sel.innerText.slice(0,200),color:cs.color,background:cs.backgroundColor,fontSize:cs.fontSize,src:sel.getAttribute('src')||''});
  },true);
  window.addEventListener('message',function(e){
    var m=e.data||{};if(!m.__ideaCmd)return;
    if(m.cmd==='style'&&sel){sel.style[m.prop]=m.value}
    if(m.cmd==='src'&&sel&&sel.tagName==='IMG'){sel.setAttribute('src',m.value)}
    if(m.cmd==='delete'&&sel){sel.remove();sel=null}
    if(m.cmd==='duplicate'&&sel){sel.after(sel.cloneNode(true))}
    if(m.cmd==='extract'){
      var clone=document.body.cloneNode(true);
      clone.querySelectorAll('[data-idea-injected]').forEach(function(n){n.remove()});
      clone.querySelectorAll('[data-idea-sel],[data-idea-hover],[contenteditable]').forEach(function(n){n.removeAttribute('data-idea-sel');n.removeAttribute('data-idea-hover');n.removeAttribute('contenteditable')});
      clone.querySelectorAll('script[data-idea-type]').forEach(function(n){var t=n.getAttribute('data-idea-type');n.removeAttribute('data-idea-type');if(t==='__none__')n.removeAttribute('type');else n.setAttribute('type',t)});
      send({type:'extracted',html:clone.innerHTML});
    }
  });
`;

function resolvePath(from: string, rel: string) {
  if (rel.startsWith('/')) return rel.replace(/^\/+/, '');
  const parts = from.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

function findFile(files: Map<string, string>, p: string) {
  for (const cand of [p, `${p}.jsx`, `${p}.tsx`, `${p}.js`, `${p}.ts`, `${p}/index.jsx`, `${p}/index.tsx`, `${p}/index.js`]) {
    if (files.has(cand)) return cand;
  }
  return null;
}

const toDataUrl = (code: string, mime = 'text/javascript') => `data:${mime};base64,${btoa(unescape(encodeURIComponent(code)))}`;

export function isReactProject(files: ProjectFile[]) {
  return files.some((f) => /\.(jsx|tsx)$/.test(f.path)) || files.some((f) => f.path === 'package.json' && /"react"/.test(f.content));
}

/** Transpile a module graph into an import map with data: URLs. */
function buildModules(files: Map<string, string>, entry: string) {
  const imports: Record<string, string> = { ...BARE };
  const css: string[] = [];
  const errors: string[] = [];
  const done = new Set<string>();
  const visit = (path: string) => {
    if (done.has(path)) return;
    done.add(path);
    const src = files.get(path) ?? '';
    let code: string;
    try {
      const transforms: ('jsx' | 'typescript')[] = [];
      if (/\.(jsx|tsx|js)$/.test(path)) transforms.push('jsx');
      if (/\.tsx?$/.test(path)) transforms.push('typescript');
      code = transform(src, { transforms, jsxRuntime: 'automatic', production: true, filePath: path }).code;
    } catch (e) {
      errors.push(`${path}: ${(e as Error).message}`);
      code = `console.error(${JSON.stringify(`Compile error in ${path}: ${(e as Error).message}`)})`;
    }
    const rewrite = (spec: string) => {
      if (/^(https?:|data:)/.test(spec)) return spec;
      if (spec.startsWith('.') || spec.startsWith('/')) {
        const resolved = resolvePath(path, spec);
        if (/\.css$/.test(resolved)) return null;
        const found = findFile(files, resolved);
        if (!found) {
          errors.push(`${path}: cannot resolve "${spec}"`);
          return spec;
        }
        visit(found);
        return `@idea/${found}`;
      }
      if (!imports[spec] && !Object.keys(BARE).some((k) => k.endsWith('/') && spec.startsWith(k))) {
        imports[spec] = `https://esm.sh/${spec}?deps=react@${REACT_VERSION},react-dom@${REACT_VERSION}`;
      }
      return spec;
    };
    // CSS imports -> collected styles
    code = code.replace(/import\s+['"]([^'"]+\.css)['"];?/g, (_m, spec: string) => {
      const p = resolvePath(path, spec);
      if (files.has(p)) css.push(files.get(p)!);
      return '';
    });
    code = code.replace(/(import\s[^'"]*?from\s*|import\s*\(\s*|export\s[^'"]*?from\s*|import\s*)(['"])([^'"]+)\2/g, (_m, pre: string, q: string, spec: string) => {
      const r = rewrite(spec);
      return r === null ? '' : `${pre}${q}${r}${q}`;
    });
    imports[`@idea/${path}`] = toDataUrl(code);
  };
  visit(entry);
  return { imports, css, errors };
}

export interface PreviewResult {
  html: string;
  errors: string[];
}

export function buildPreview(projectFiles: ProjectFile[], page = 'index.html', mode: 'run' | 'edit' = 'run'): PreviewResult {
  const files = new Map(projectFiles.map((f) => [f.path.replace(/^\.?\//, ''), f.content]));
  const pagePath = files.has(page) ? page : files.has('index.html') ? 'index.html' : [...files.keys()].find((p) => p.endsWith('.html'));
  const errors: string[] = [];

  // React / module projects: index.html with <script type="module" src="/src/main.jsx">
  let html = pagePath ? files.get(pagePath)! : '';
  const moduleEntry = /<script[^>]*type=["']module["'][^>]*src=["']([^"']+)["'][^>]*><\/script>/i.exec(html);
  const reactEntry =
    moduleEntry?.[1] ??
    (!pagePath ? [...files.keys()].find((p) => /(^|\/)(main|index)\.(jsx|tsx)$/.test(p)) ?? [...files.keys()].find((p) => /App\.(jsx|tsx)$/.test(p)) : undefined);

  if (reactEntry && /\.(jsx|tsx|ts|js)$/.test(reactEntry) && (moduleEntry || isReactProject(projectFiles))) {
    let entry = findFile(files, resolvePath(pagePath ?? 'index.html', reactEntry)) ?? reactEntry;
    // App.jsx without a main: synthesise a mount file
    if (/App\.(jsx|tsx)$/.test(entry) && !moduleEntry) {
      files.set('__main.jsx', `import { createRoot } from 'react-dom/client';\nimport App from './${entry}';\ncreateRoot(document.getElementById('root')).render(<App />);`);
      entry = '__main.jsx';
    }
    const built = buildModules(files, entry);
    errors.push(...built.errors);
    const head = `<script type="importmap">${JSON.stringify({ imports: built.imports })}</script><style>${built.css.join('\n')}</style>${bridgeScript(mode)}`;
    const boot = `<script type="module">import '@idea/${entry}';</script>`;
    if (!html) html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div></body></html>';
    html = html.replace(moduleEntry?.[0] ?? '', '');
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${head}`) : head + html;
    html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${boot}</body>`) : html + boot;
    return { html, errors };
  }

  if (!pagePath) return { html: '<p style="font-family:sans-serif;padding:2rem">No index.html found</p>', errors: ['No HTML entry file'] };

  // Static site: inline local stylesheets and scripts.
  html = html.replace(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi, (tag) => {
    const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
    if (!href || /^(https?:)?\/\//.test(href)) return tag;
    const p = resolvePath(pagePath, href);
    if (!files.has(p)) {
      errors.push(`Missing stylesheet ${href}`);
      return tag;
    }
    return `<style data-idea-src="${p}">${files.get(p)}</style>`;
  });
  if (mode === 'run') {
    html = html.replace(/<script\b([^>]*)src=["']([^"']+)["']([^>]*)><\/script>/gi, (tag, a: string, src: string, b: string) => {
      if (/^(https?:)?\/\//.test(src)) return tag;
      const p = resolvePath(pagePath, src);
      const content = files.get(p);
      if (content === undefined) {
        errors.push(`Missing script ${src}`);
        return tag;
      }
      const code = /\.tsx?$/.test(p) ? transform(content, { transforms: ['typescript'] }).code : content;
      return `<script${a}${b}>${esc(code)}</script>`;
    });
  } else {
    // Visual edit mode: page scripts are disabled so the DOM matches the source.
    html = html.replace(/<script\b([^>]*)>/gi, (tag, attrs: string) => {
      if (/data-idea-injected/.test(attrs)) return tag;
      const t = /type=["']([^"']+)["']/i.exec(attrs)?.[1];
      const cleaned = attrs.replace(/\stype=["'][^"']*["']/i, '');
      return `<script${cleaned} type="text/idea-disabled" data-idea-type="${t ?? '__none__'}">`;
    });
  }
  const bridge = bridgeScript(mode);
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}${bridge}`) : bridge + html;
  return { html, errors };
}

/** Writes visual edits (extracted body HTML) back into the page source. */
export function applyBodyEdit(source: string, bodyHtml: string) {
  // Restore stylesheet <link> tags that were inlined.
  const restored = bodyHtml.replace(/<style data-idea-src="([^"]+)">[\s\S]*?<\/style>/g, (_m, p: string) => `<link rel="stylesheet" href="${p}">`);
  if (/<body[^>]*>[\s\S]*<\/body>/i.test(source)) {
    return source.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, (_m, open: string, close: string) => `${open}${restored}${close}`);
  }
  return restored;
}

/** Python runner using Pyodide (WebAssembly) inside the sandboxed iframe. */
export function buildPythonRunner(code: string) {
  return `<!doctype html><html><body style="font-family:monospace;background:#0b1026;color:#e5e7eb">
${bridgeScript('run')}
<script src="https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js"></script>
<script>
(async function(){
  try{
    console.info('Loading Python runtime…');
    const py = await loadPyodide({stdout:(t)=>console.log(t),stderr:(t)=>console.error(t)});
    const src = ${JSON.stringify(code)};
    try { await py.loadPackagesFromImports(src); } catch(e) {}
    await py.runPythonAsync(src);
    console.info('Process finished');
  }catch(e){console.error(String(e))}
})();
</script></body></html>`;
}

/** Plain JavaScript/TypeScript runner (console output only). */
export function buildScriptRunner(code: string, ts: boolean) {
  let js = code;
  try {
    if (ts) js = transform(code, { transforms: ['typescript'] }).code;
  } catch (e) {
    js = `console.error(${JSON.stringify((e as Error).message)})`;
  }
  return `<!doctype html><html><body>${bridgeScript('run')}<script type="module">${esc(js)}\nconsole.info('Process finished');</script></body></html>`;
}

/** Produces static files ready for publishing (React projects become one bundled index.html). */
export function buildPublishFiles(files: ProjectFile[]): ProjectFile[] {
  if (isReactProject(files)) {
    const { html } = buildPreview(files, 'index.html', 'run');
    return [{ path: 'index.html', content: html.replace(/<script data-idea-injected>[\s\S]*?<\/script>/, '') }];
  }
  return files
    .filter((f) => /\.(html?|css|js|json|svg|txt|xml)$/i.test(f.path))
    .map((f) => (/\.ts$/.test(f.path) ? { path: f.path.replace(/\.ts$/, '.js'), content: transform(f.content, { transforms: ['typescript'] }).code } : f));
}
