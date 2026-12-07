import type { UploadedFile } from './api';
import type { MediaItem } from './media';
import type { Slot } from './useImageJob';

/** Chat engine types — mirror the server's chat tools and artifacts. */

export type ChatToolName = 'generate_image' | 'edit_image' | 'create_video' | 'create_website' | 'create_document' | 'create_logo';
export type RefAction = 'edit' | 'regenerate' | 'enhance';

export type ChatArtifact =
  | {
      id: string;
      type: 'images';
      tool: 'generate_image' | 'edit_image';
      action: string;
      prompt: string;
      style: string;
      aspect: string;
      requested: number;
      items: MediaItem[];
      removed?: number;
    }
  | { id: string; type: 'website'; projectId: string; title: string; summary: string; framework: string; kind: string; pages: string[]; fileCount: number }
  | { id: string; type: 'document'; docType: 'docx' | 'xlsx' | 'pptx'; projectId: string; title: string; outline: string[]; count: number; file: UploadedFile }
  | {
      id: string;
      type: 'logos';
      brandName: string;
      tagline: string;
      palette: { name: string; hex: string; usage: string }[];
      typography: { heading: string; body: string };
      items: MediaItem[];
      removed?: number;
    }
  | {
      id: string;
      type: 'video';
      projectId: string;
      jobId: string;
      title: string;
      prompt: string;
      /** Length being made (after the server limit), the limit, and whether the request was longer. */
      seconds: number;
      maxSeconds: number;
      limited: boolean;
      aspect: string;
      style: string;
      engine: 'motion' | 'clips';
      voice: boolean;
      lang: 'ar' | 'en';
      images: number;
    }
  | { id: string; type: 'error'; tool: ChatToolName; code: string; message: string; setup?: boolean }
  | { id: string; type: 'ref'; action: RefAction; items: MediaItem[]; removed?: number };

/** A tool call inside an assistant message: live progress while it runs, then its artifact. */
export interface ToolRun {
  id: string;
  name: ChatToolName;
  input?: Record<string, any>;
  stage?: string;
  slots?: Slot[];
  improvedPrompt?: string;
  startedAt: number;
  artifact?: ChatArtifact;
}

export interface ChatMsg {
  key: string;
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  attachments?: UploadedFile[];
  /** User messages: the image picked from a result card (edit / regenerate / enhance). */
  refs?: ChatArtifact[];
  runs?: ToolRun[];
  status?: 'streaming' | 'done' | 'error' | 'stopped';
  error?: string;
}

export interface ServerMsg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  attachments?: UploadedFile[];
  artifacts?: ChatArtifact[];
  created_at: number;
}

export const IMAGE_TOOLS: ChatToolName[] = ['generate_image', 'edit_image'];

export function toolOf(a: ChatArtifact): ChatToolName {
  switch (a.type) {
    case 'images':
      return a.tool;
    case 'website':
      return 'create_website';
    case 'video':
      return 'create_video';
    case 'document':
      return 'create_document';
    case 'logos':
      return 'create_logo';
    case 'error':
      return a.tool;
    default:
      return 'generate_image';
  }
}

export function fromServer(m: ServerMsg, key = `m${m.id}`): ChatMsg {
  const arts = m.artifacts ?? [];
  return {
    key,
    id: m.id,
    role: m.role,
    content: m.content,
    attachments: m.attachments ?? [],
    refs: m.role === 'user' ? arts.filter((a) => a.type === 'ref') : undefined,
    runs: m.role === 'assistant' ? arts.filter((a) => a.type !== 'ref').map((a) => ({ id: a.id, name: toolOf(a), startedAt: 0, artifact: a })) : undefined,
    status: 'done',
  };
}

function upsertRun(msg: ChatMsg, id: string, patch: Partial<ToolRun>): ChatMsg {
  const runs = msg.runs ?? [];
  const i = runs.findIndex((r) => r.id === id);
  if (i < 0) return { ...msg, runs: [...runs, { id, name: 'generate_image', startedAt: Date.now(), ...patch }] };
  const next = [...runs];
  next[i] = { ...runs[i], ...patch };
  return { ...msg, runs: next };
}

function setSlot(r: ToolRun, index: number, slot: Slot): ToolRun {
  const slots = [...(r.slots ?? [])];
  while (slots.length <= index) slots.push({ index: slots.length, status: 'pending' });
  // A late partial preview never replaces the finished image.
  if (slot.status === 'partial' && slots[index].status === 'done') return r;
  slots[index] = slot;
  return { ...r, slots };
}

function progress(r: ToolRun, event: string, d: Record<string, any>): ToolRun {
  switch (event) {
    case 'stage':
      return { ...r, stage: String(d.stage) };
    case 'prompt':
      return { ...r, improvedPrompt: String(d.prompt) };
    case 'partial':
      return setSlot(r, Number(d.index), { index: Number(d.index), status: 'partial', preview: String(d.dataUrl) });
    case 'image':
      return setSlot(r, Number(d.index), { index: Number(d.index), status: 'done', item: d.item as MediaItem });
    case 'image_error':
      return setSlot(r, Number(d.index), { index: Number(d.index), status: 'error', error: String(d.message ?? '') });
    default:
      return r;
  }
}

/** Applies one streamed event to the assistant message being written. */
export function applyEvent(msg: ChatMsg, event: string, data: any): ChatMsg {
  switch (event) {
    case 'delta':
      return { ...msg, content: msg.content + String(data.text ?? '') };
    case 'rewind':
      return { ...msg, content: msg.content.slice(0, Number(data.length) || 0) };
    case 'tool_pending':
      return upsertRun(msg, data.id, { name: data.name, stage: 'preparing' });
    case 'tool_start': {
      const image = IMAGE_TOOLS.includes(data.name);
      const n = Math.max(1, Number(data.input?.count ?? 1));
      const existing = msg.runs?.find((r) => r.id === data.id);
      return upsertRun(msg, data.id, {
        name: data.name,
        input: data.input,
        stage: 'queued',
        ...(image && !existing?.slots ? { slots: Array.from({ length: n }, (_, index) => ({ index, status: 'pending' as const })) } : {}),
      });
    }
    case 'tool_progress': {
      const run = msg.runs?.find((r) => r.id === data.id);
      if (!run) return msg;
      return upsertRun(msg, data.id, progress(run, String(data.event), data.data ?? {}));
    }
    case 'artifact':
      return upsertRun(msg, data.id, { artifact: data.artifact as ChatArtifact, name: toolOf(data.artifact), stage: 'done' });
    default:
      return msg;
  }
}

/** Updates a gallery item wherever it appears in the conversation (e.g. after toggling favourite). */
export function replaceItem(msgs: ChatMsg[], item: MediaItem): ChatMsg[] {
  const fixArt = (a: ChatArtifact): ChatArtifact =>
    a.type === 'images' || a.type === 'logos' || a.type === 'ref' ? { ...a, items: a.items.map((x) => (x.id === item.id ? item : x)) } : a;
  return msgs.map((m) => ({
    ...m,
    refs: m.refs?.map(fixArt),
    runs: m.runs?.map((r) => ({
      ...r,
      artifact: r.artifact ? fixArt(r.artifact) : r.artifact,
      slots: r.slots?.map((s) => (s.item?.id === item.id ? { ...s, item } : s)),
    })),
  }));
}

/** Aspect "16:9" → width/height ratio. */
export function aspectRatio(aspect?: string) {
  const [w, h] = String(aspect ?? '1:1').replace('-hd', '').split(':').map(Number);
  return w && h ? w / h : 1;
}
