import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, File, FilePlus, Folder, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import type { ProjectFile } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface Node {
  name: string;
  path: string;
  children?: Node[];
}

function buildTree(files: ProjectFile[], folders: string[]): Node[] {
  const root: Node = { name: '', path: '', children: [] };
  const ensure = (parts: string[]) => {
    let cur = root;
    let acc = '';
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p;
      let next = cur.children!.find((c) => c.name === p && c.children);
      if (!next) {
        next = { name: p, path: acc, children: [] };
        cur.children!.push(next);
      }
      cur = next;
    }
    return cur;
  };
  folders.forEach((f) => ensure(f.split('/').filter(Boolean)));
  for (const f of files) {
    const parts = f.path.split('/');
    const dir = ensure(parts.slice(0, -1));
    dir.children!.push({ name: parts[parts.length - 1], path: f.path });
  }
  const sort = (n: Node[]) => {
    n.sort((a, b) => (a.children ? 0 : 1) - (b.children ? 0 : 1) || a.name.localeCompare(b.name));
    n.forEach((c) => c.children && sort(c.children));
  };
  sort(root.children!);
  return root.children!;
}

export function FileTree({
  files,
  active,
  onOpen,
  onChange,
  folders = [],
  onFoldersChange,
}: {
  files: ProjectFile[];
  active: string;
  onOpen: (path: string) => void;
  onChange: (files: ProjectFile[]) => void;
  folders?: string[];
  onFoldersChange?: (f: string[]) => void;
}) {
  const { tr } = useI18n();
  const tree = useMemo(() => buildTree(files, folders), [files, folders]);
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const valid = (p: string) => /^[\w\-./ ]+$/.test(p) && !p.includes('..') && !p.startsWith('/');
  const newFile = (dir = '') => {
    const name = prompt(tr('New file name (e.g. src/utils.js)', 'اسم الملف الجديد (مثال: src/utils.js)'), dir ? `${dir}/` : '');
    if (!name || !valid(name)) return;
    if (files.some((f) => f.path === name)) return alert(tr('File exists', 'الملف موجود'));
    onChange([...files, { path: name, content: '' }]);
    onOpen(name);
  };
  const newFolder = () => {
    const name = prompt(tr('Folder name', 'اسم المجلد'));
    if (!name || !valid(name)) return;
    onFoldersChange?.([...folders, name.replace(/\/$/, '')]);
  };
  const rename = (path: string, isDir: boolean) => {
    const next = prompt(tr('New path', 'المسار الجديد'), path);
    if (!next || next === path || !valid(next)) return;
    if (isDir) {
      onChange(files.map((f) => (f.path.startsWith(`${path}/`) ? { ...f, path: next + f.path.slice(path.length) } : f)));
      onFoldersChange?.(folders.map((f) => (f === path ? next : f)));
    } else onChange(files.map((f) => (f.path === path ? { ...f, path: next } : f)));
  };
  const remove = (path: string, isDir: boolean) => {
    if (!confirm(tr(`Delete ${path}?`, `حذف ${path}؟`))) return;
    if (isDir) {
      onChange(files.filter((f) => !f.path.startsWith(`${path}/`)));
      onFoldersChange?.(folders.filter((f) => f !== path && !f.startsWith(`${path}/`)));
    } else onChange(files.filter((f) => f.path !== path));
  };

  const render = (nodes: Node[], depth: number) =>
    nodes.map((n) => (
      <div key={n.path}>
        <div
          className={`tree-row ${active === n.path ? 'active' : ''}`}
          style={{ paddingInlineStart: 8 + depth * 14 }}
          onClick={() => (n.children ? setClosed((s) => { const c = new Set(s); if (c.has(n.path)) c.delete(n.path); else c.add(n.path); return c; }) : onOpen(n.path))}
        >
          {n.children ? (closed.has(n.path) ? <ChevronRight size={14} className="flip-rtl" /> : <ChevronDown size={14} />) : <span style={{ width: 14 }} />}
          {n.children ? <Folder size={14} /> : <File size={14} />}
          <span className="tree-name">{n.name}</span>
          <span className="tree-actions" onClick={(e) => e.stopPropagation()}>
            {n.children && <button className="icon-btn" title={tr('New file', 'ملف جديد')} onClick={() => newFile(n.path)}><FilePlus size={12} /></button>}
            <button className="icon-btn" title={tr('Rename', 'إعادة تسمية')} onClick={() => rename(n.path, Boolean(n.children))}><Pencil size={12} /></button>
            <button className="icon-btn" title={tr('Delete', 'حذف')} onClick={() => remove(n.path, Boolean(n.children))}><Trash2 size={12} /></button>
          </span>
        </div>
        {n.children && !closed.has(n.path) && render(n.children, depth + 1)}
      </div>
    ));

  return (
    <div className="file-tree" dir="ltr">
      <div className="tree-head">
        <span>{tr('Files', 'الملفات')}</span>
        <div className="row">
          <button className="icon-btn" title={tr('New file', 'ملف جديد')} onClick={() => newFile()}><FilePlus size={15} /></button>
          {onFoldersChange && <button className="icon-btn" title={tr('New folder', 'مجلد جديد')} onClick={newFolder}><FolderPlus size={15} /></button>}
        </div>
      </div>
      {render(tree, 0)}
    </div>
  );
}
