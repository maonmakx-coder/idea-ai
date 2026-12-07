import JSZip from 'jszip';
import type { ProjectFile } from './api';

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function downloadZip(files: ProjectFile[], name: string) {
  const zip = new JSZip();
  files.forEach((f) => zip.file(f.path, f.content));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  downloadBlob(blob, `${name.replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'project'}.zip`);
}

export async function readZip(file: File): Promise<ProjectFile[]> {
  const zip = await JSZip.loadAsync(file);
  const out: ProjectFile[] = [];
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir || path.includes('__MACOSX') || path.split('/').some((p) => p.startsWith('.') && p !== '.github')) continue;
    if (!/\.(html?|css|m?js|jsx|tsx?|py|cs|sql|json|md|txt|xml|ya?ml|csproj|svg)$/i.test(path)) continue;
    out.push({ path, content: await entry.async('string') });
  }
  return out;
}

export const fileUrl = (id: string, download = false) => `/api/files/${id}${download ? '?download=1' : ''}`;
