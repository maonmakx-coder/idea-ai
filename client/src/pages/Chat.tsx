import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeftRight, ArrowUp, Bot, Code2, FileText, Film, FolderOpen, Gem, Globe, ImagePlus, MessageSquare, PanelLeft,
  Plus, Presentation, RefreshCw, Sparkles, Square, Trash2, User as UserIcon, X,
} from 'lucide-react';
import { api, apiEvents, uploadFiles, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useDialogs } from '../lib/dialogs';
import { applyEvent, fromServer, replaceItem, type ChatMsg, type RefAction, type ServerMsg, type ToolRun } from '../lib/chat';
import { ASPECT_LABELS, IMAGE_STYLE_LABELS, setFavorite, type MediaItem } from '../lib/media';
import { AttachButton, AttachmentChips } from '../components/Attachments';
import { Markdown } from '../components/Markdown';
import { RefChip, ToolRunView, type ArtifactHandlers } from '../components/ChatArtifacts';
import { Lightbox } from '../components/Lightbox';
import type { ImageAction } from '../components/ImageGrid';
import { Spinner } from '../components/ui';
import { TOOL_BY_ID, type ToolId } from '../lib/tools';

interface Session {
  id: string;
  title: string;
  updated_at: number;
}
interface ImageOpts {
  n: number;
  aspect: string;
  style: string;
}
interface PickedRef {
  item: MediaItem;
  action: RefAction;
  n?: number;
}
interface SendOpts {
  text: string;
  files: UploadedFile[];
  ref?: PickedRef | null;
  mode?: 'auto' | 'image';
}

const CHAT_ASPECTS = ['1:1', '16:9', '9:16', '3:2', '2:3', '4:3', '3:4'];
const CHAT_STYLES = ['auto', 'realistic', 'cartoon', '3d', 'anime', 'cinematic', 'digital-art', 'watercolor', 'minimal', 'product'];
const OPTS_KEY = 'idea.chat.image';

function loadOpts(): ImageOpts {
  try {
    const o = JSON.parse(localStorage.getItem(OPTS_KEY) ?? '{}') as Partial<ImageOpts>;
    return {
      n: [1, 2, 4].includes(Number(o.n)) ? Number(o.n) : 1,
      aspect: CHAT_ASPECTS.includes(String(o.aspect)) ? String(o.aspect) : '1:1',
      style: CHAT_STYLES.includes(String(o.style)) ? String(o.style) : 'auto',
    };
  } catch {
    return { n: 1, aspect: '1:1', style: 'auto' };
  }
}

export default function Chat() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const dialogs = useDialogs();
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<string | null>(params.get('session'));
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [projects, setProjects] = useState<{ id: string; title: string; type: string }[]>([]);
  const [projectId, setProjectId] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [imageMode, setImageMode] = useState(false);
  const [imgOpts, setImgOpts] = useState<ImageOpts>(loadOpts);
  const [picked, setPicked] = useState<PickedRef | null>(null);
  const [lightbox, setLightbox] = useState<{ items: MediaItem[]; index: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const bootRef = useRef(false);
  const retries = useRef(new Map<string, SendOpts>());

  useEffect(() => localStorage.setItem(OPTS_KEY, JSON.stringify(imgOpts)), [imgOpts]);

  const loadSessions = useCallback(() => api<{ sessions: Session[] }>('/chat/sessions').then((r) => setSessions(r.sessions)).catch(() => {}), []);
  useEffect(() => {
    void loadSessions();
    api<{ projects: { id: string; title: string; type: string }[] }>('/projects?limit=100', { silent: true }).then((r) => setProjects(r.projects)).catch(() => {});
  }, [loadSessions]);

  useEffect(() => {
    if (!active) return setMessages([]);
    if (streaming) return;
    setLoadingMsgs(true);
    stick.current = true;
    api<{ messages: ServerMsg[] }>(`/chat/sessions/${active}`)
      .then((r) => setMessages(r.messages.map((m) => fromServer(m))))
      .catch(() => setActive(null))
      .finally(() => setLoadingMsgs(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Follow the conversation unless the user scrolled up to read.
  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView({ block: 'end', behavior: streaming ? 'auto' : 'smooth' });
  }, [messages, streaming]);

  const autoGrow = () => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  };
  useEffect(autoGrow, [input]);

  const send = useCallback(
    async (o: SendOpts) => {
      if (!o.text.trim() || streaming) return;
      let sid = active;
      if (!sid) {
        const r = await api<{ session: { id: string } }>('/chat/sessions', { body: {} });
        sid = r.session.id;
        setActive(sid);
        setParams({ session: sid }, { replace: true });
      }
      const stamp = Date.now();
      const ukey = `u${stamp}`;
      const akey = `a${stamp}`;
      const user: ChatMsg = {
        key: ukey,
        role: 'user',
        content: o.text,
        attachments: o.files,
        refs: o.ref ? [{ id: 'ref', type: 'ref', action: o.ref.action, items: [o.ref.item] }] : [],
        status: 'done',
      };
      setMessages((m) => [...m, user, { key: akey, role: 'assistant', content: '', runs: [], status: 'streaming' }]);
      setInput('');
      setFiles([]);
      setPicked(null);
      setStreaming(true);
      stick.current = true;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let opened = false;
      const patch = (fn: (m: ChatMsg) => ChatMsg) => setMessages((ms) => ms.map((m) => (m.key === akey ? fn(m) : m)));
      try {
        await apiEvents(
          `/chat/sessions/${sid}/messages`,
          {
            content: o.text,
            fileIds: o.files.map((f) => f.id),
            projectId: projectId || undefined,
            lang,
            mode: o.mode ?? 'auto',
            ...(o.mode === 'image' ? { image: imgOpts } : {}),
            ...(o.ref ? { ref: { mediaId: o.ref.item.id, action: o.ref.action, ...(o.ref.n ? { n: o.ref.n } : {}) } } : {}),
          },
          (event, data) => {
            opened = true;
            if (event !== 'done') return patch((m) => applyEvent(m, event, data));
            const d = data as { message: ServerMsg; userMessage: ServerMsg };
            setMessages((ms) =>
              ms.map((m) => {
                if (m.key === ukey) return fromServer(d.userMessage, ukey);
                if (m.key !== akey) return m;
                const fin = fromServer(d.message, akey);
                // Keep the live runs (their tiles already show the images) and attach the final artifacts.
                const runs: ToolRun[] = (m.runs ?? []).map((r) => ({ ...r, artifact: fin.runs?.find((x) => x.id === r.id)?.artifact ?? r.artifact }));
                for (const fr of fin.runs ?? []) if (!runs.some((r) => r.id === fr.id)) runs.push(fr);
                return { ...fin, runs: runs.filter((r) => r.artifact) };
              }),
            );
          },
          { signal: ctrl.signal },
        );
        void loadSessions();
      } catch (e) {
        if ((e as Error).name === 'AbortError') {
          patch((m) => ({ ...m, status: 'stopped' }));
        } else if (!opened) {
          // Rejected before anything ran (quota, setup, validation): put the message back in the composer.
          setMessages((ms) => ms.filter((m) => m.key !== ukey && m.key !== akey));
          setInput(o.text);
          setFiles(o.files);
          if (o.ref?.action === 'edit') setPicked(o.ref);
        } else {
          retries.current.set(akey, o);
          patch((m) => ({ ...m, status: 'error', error: (e as Error).message }));
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [active, streaming, projectId, lang, imgOpts, setParams, loadSessions],
  );

  const submit = () => {
    if (uploading) return;
    void send({ text: input, files, ref: picked, mode: picked ? 'auto' : imageMode ? 'image' : 'auto' });
  };

  // Prompt handed over from the dashboard / home prompt box.
  useEffect(() => {
    const st = loc.state as { prompt?: string; files?: UploadedFile[]; mode?: 'image' } | null;
    if (st?.prompt && !bootRef.current) {
      bootRef.current = true;
      setActive(null);
      navigate(loc.pathname, { replace: true, state: null });
      void send({ text: st.prompt, files: st.files ?? [], mode: st.mode });
    }
  }, [loc, navigate, send]);

  const addFiles = async (list: FileList | File[]) => {
    if (!list.length) return;
    setUploading(true);
    try {
      const up = await uploadFiles(list);
      setFiles((s) => [...s, ...up]);
    } catch {
      /* shown by the global notice handler */
    } finally {
      setUploading(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) void addFiles(e.dataTransfer.files);
  };
  const onPaste = (e: ClipboardEvent) => {
    const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (imgs.length) {
      e.preventDefault();
      void addFiles(imgs);
    }
  };

  const onImageAction = (a: ImageAction, item: MediaItem, items: MediaItem[]) => {
    if (a === 'open') setLightbox({ items, index: Math.max(0, items.findIndex((x) => x.id === item.id)) });
    else if (a === 'edit') {
      setLightbox(null);
      setPicked({ item, action: 'edit' });
      setImageMode(false);
      requestAnimationFrame(() => taRef.current?.focus());
    } else if (a === 'enhance') {
      setLightbox(null);
      void send({ text: tr('✨ Enhance this image', '✨ حسّن هذه الصورة'), files: [], ref: { item, action: 'enhance' } });
    } else if (a === 'regenerate') {
      setLightbox(null);
      void send({ text: tr('🔁 Regenerate this image', '🔁 أعد توليد هذه الصورة'), files: [], ref: { item, action: 'regenerate' } });
    } else if (a === 'favorite') {
      setFavorite(item.id, !item.favorite)
        .then((it) => {
          setMessages((ms) => replaceItem(ms, it));
          setLightbox((lb) => (lb ? { ...lb, items: lb.items.map((x) => (x.id === it.id ? it : x)) } : lb));
        })
        .catch(() => {});
    } else if (a === 'copy') {
      void navigator.clipboard?.writeText(item.prompt ?? '');
      toast('success', tr('Prompt copied', 'تم نسخ الوصف'));
    }
  };
  const handlers: ArtifactHandlers = { onImageAction, busy: streaming };

  const retry = (key: string) => {
    const o = retries.current.get(key);
    if (!o) return;
    retries.current.delete(key);
    setMessages((ms) => {
      const i = ms.findIndex((m) => m.key === key);
      return i > 0 ? [...ms.slice(0, i - 1), ...ms.slice(i + 1)] : ms;
    });
    void send(o);
  };

  const newChat = () => {
    setActive(null);
    setParams({});
    setMessages([]);
    setSideOpen(false);
    requestAnimationFrame(() => taRef.current?.focus());
  };

  /** `[[tool:<id>]]` on its own line becomes a button that opens that tool (unknown ids are hidden). */
  const renderExtra = (line: string) => {
    const m = /^\s*\[\[tool:([a-z-]+)\]\]\s*$/.exec(line);
    if (!m) return null;
    const t = TOOL_BY_ID[m[1] as ToolId];
    if (!t) return <></>;
    return (
      <Link to={t.to} className="tool-suggest" style={{ ['--tool' as string]: t.color }}>
        {t.icon(20)}
        <span>{tr('Open', 'افتح')} {lang === 'ar' ? t.name[1] : t.name[0]}</span>
        <ArrowLeftRight size={14} />
      </Link>
    );
  };

  const starters: { icon: ReactNode; color: string; title: string; prompt: string; image?: boolean }[] = [
    { icon: <Sparkles size={16} />, color: '#ec4899', title: tr('Realistic image', 'صورة واقعية'), prompt: tr('Create a realistic image of a lion at sunset', 'أنشئ صورة أسد واقعية عند الغروب') },
    { icon: <Film size={16} />, color: '#a855f7', title: tr('Video', 'فيديو'), prompt: tr('Make a 30-second cinematic video about a lion in the savanna at sunset', 'اعمل فيديو سينمائي مدته 30 ثانية عن أسد في السافانا وقت الغروب') },
    { icon: <Globe size={16} />, color: '#8b5cf6', title: tr('Website', 'موقع إلكتروني'), prompt: tr('Build a professional education website for a coding academy', 'أنشئ موقعًا تعليميًا احترافيًا لأكاديمية برمجة') },
    { icon: <Presentation size={16} />, color: '#ea580c', title: tr('Presentation', 'عرض تقديمي'), prompt: tr('Make a PowerPoint presentation about AI in education', 'اعمل عرض PowerPoint عن الذكاء الاصطناعي في التعليم') },
    { icon: <Gem size={16} />, color: '#f59e0b', title: tr('Logo', 'شعار'), prompt: tr('Design a logo for a café called "Bunn"', 'صمم شعارًا لمقهى اسمه «بُن»') },
    { icon: <FileText size={16} />, color: '#2563eb', title: tr('Word report', 'تقرير Word'), prompt: tr('Write a Word report about solar energy in the Middle East', 'اكتب تقرير Word عن الطاقة الشمسية في الشرق الأوسط') },
    { icon: <Code2 size={16} />, color: '#06b6d4', title: tr('Ask anything', 'اسأل أي شيء'), prompt: tr('Explain the difference between React and Vue with examples', 'اشرح لي الفرق بين React و Vue مع أمثلة') },
  ];

  const lbIsLogo = lightbox?.items[lightbox.index]?.kind === 'logo';
  const placeholder = picked
    ? tr('Describe what to change in this image…', 'صف التعديل المطلوب على هذه الصورة…')
    : imageMode
      ? tr('Describe the image you want…', 'صف الصورة التي تريدها…')
      : tr('Message IDEA AI — e.g. "create an image of…", "build a website for…"', 'اكتب لـ IDEA AI — مثل: «أنشئ صورة…»، «اعمل موقعًا لـ…»');

  return (
    <div className="chat-page">
      {sideOpen && <div className="drawer-scrim only-mobile" onClick={() => setSideOpen(false)} />}
      <aside className={`chat-sessions ${sideOpen ? 'open' : ''}`}>
        <button className="btn btn-primary full" onClick={newChat}>
          <Plus size={16} />
          <span>{tr('New chat', 'محادثة جديدة')}</span>
        </button>
        <div className="list">
          {sessions.length === 0 && <p className="muted xsmall center">{tr('Your chats appear here.', 'تظهر محادثاتك هنا.')}</p>}
          {sessions.map((s) => (
            <div
              key={s.id}
              role="button"
              tabIndex={0}
              className={`list-item ${active === s.id ? 'active' : ''}`}
              onClick={() => {
                setActive(s.id);
                setParams({ session: s.id });
                setSideOpen(false);
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLElement).click()}
            >
              <MessageSquare size={14} />
              <span className="grow ellipsis" dir="auto">{s.title}</span>
              <button
                className="icon-btn"
                aria-label={tr('Delete chat', 'حذف المحادثة')}
                onClick={async (e) => {
                  e.stopPropagation();
                  const ok = await dialogs.confirm({ title: tr('Delete this chat?', 'حذف هذه المحادثة؟'), message: tr('Images and files it created stay in your gallery and projects.', 'تبقى الصور والملفات التي أنشأتها في معرضك ومشاريعك.'), danger: true, confirmLabel: tr('Delete', 'حذف') });
                  if (!ok) return;
                  await api(`/chat/sessions/${s.id}`, { method: 'DELETE' });
                  if (active === s.id) newChat();
                  void loadSessions();
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </aside>

      <section className="chat-main" onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={(e) => e.currentTarget === e.target && setDragOver(false)} onDrop={onDrop}>
        <div className="chat-topbar only-mobile">
          <button className="btn btn-ghost btn-sm" onClick={() => setSideOpen(true)}><PanelLeft size={16} /> {tr('Chats', 'المحادثات')}</button>
          <button className="btn btn-ghost btn-sm" onClick={newChat}><Plus size={16} /> {tr('New', 'جديدة')}</button>
        </div>
        <div
          className="chat-scroll"
          ref={scrollRef}
          onScroll={() => {
            const el = scrollRef.current!;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
          }}
        >
          {loadingMsgs ? (
            <div className="center pad"><Spinner /></div>
          ) : messages.length === 0 ? (
            <div className="chat-empty">
              <div className="chat-hero-orb" aria-hidden><Bot size={30} /></div>
              <h2 className="grad-text">{tr('What shall we create today?', 'ماذا سننشئ اليوم؟')}</h2>
              <p className="muted">{tr('I make real results right here in the chat: images, websites, presentations, documents and logos — ready to preview, download and save.', 'أنشئ لك نتائج حقيقية هنا داخل المحادثة: صورًا ومواقع وعروضًا تقديمية ومستندات وشعارات — جاهزة للمعاينة والتنزيل والحفظ.')}</p>
              <div className="starter-grid">
                {starters.map((s) => (
                  <button
                    key={s.title}
                    type="button"
                    className="starter"
                    style={{ ['--tool' as string]: s.color }}
                    onClick={() => {
                      setInput(s.prompt);
                      requestAnimationFrame(() => taRef.current?.focus());
                    }}
                  >
                    <span className="tool-dot" style={{ background: s.color }}>{s.icon}</span>
                    <span>
                      <strong>{s.title}</strong>
                      <small dir="auto">{s.prompt}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.key} className={`msg msg-${m.role}`}>
                <div className="msg-avatar">{m.role === 'user' ? <UserIcon size={16} /> : <Bot size={16} />}</div>
                <div className="msg-body">
                  {m.role === 'user' ? (
                    <>
                      {m.refs?.map((r) => (r.type === 'ref' ? <RefChip key={r.id} a={r} /> : null))}
                      {m.attachments && m.attachments.length > 0 && <AttachmentChips files={m.attachments} />}
                      <p className="pre-wrap" dir="auto">{m.content}</p>
                    </>
                  ) : (
                    <>
                      {m.content ? (
                        <Markdown text={m.content} renderExtra={renderExtra} />
                      ) : m.status === 'streaming' && !m.runs?.length ? (
                        <span className="typing" aria-label={tr('Thinking…', 'يفكر…')}><i /><i /><i /></span>
                      ) : null}
                      {m.runs?.map((r) => <ToolRunView key={r.id} run={r} live={m.status === 'streaming'} handlers={handlers} />)}
                      {m.status === 'stopped' && <p className="msg-note">{tr('Stopped — this response was not counted.', 'تم الإيقاف — لم تُحتسب هذه الاستجابة.')}</p>}
                      {m.status === 'error' && (
                        <div className="msg-error" role="alert">
                          <AlertTriangle size={16} />
                          <span className="grow" dir="auto">{m.error}</span>
                          {retries.current.has(m.key) && (
                            <button type="button" className="btn btn-secondary btn-sm" disabled={streaming} onClick={() => retry(m.key)}>
                              <RefreshCw size={14} /> {tr('Retry', 'إعادة المحاولة')}
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>

        <form
          className={`chat-input ${dragOver ? 'drag' : ''}`}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {dragOver && <div className="drop-hint">{tr('Drop files to attach', 'أفلت الملفات لإرفاقها')}</div>}
          {picked && (
            <div className="composer-ref">
              <img src={picked.item.thumbUrl ?? picked.item.file.url} alt="" />
              <span className="grow small">{tr('Editing this image — describe the change and send.', 'تعديل هذه الصورة — صف التغيير المطلوب ثم أرسل.')}</span>
              <button type="button" className="icon-btn" onClick={() => setPicked(null)} aria-label={tr('Cancel', 'إلغاء')}><X size={15} /></button>
            </div>
          )}
          <AttachmentChips files={files} onRemove={(id) => setFiles((f) => f.filter((x) => x.id !== id))} />
          <div className={`composer ${imageMode && !picked ? 'image-on' : ''}`}>
            <textarea
              ref={taRef}
              rows={1}
              value={input}
              dir={input ? 'auto' : lang === 'ar' ? 'rtl' : 'ltr'}
              onChange={(e) => setInput(e.target.value)}
              onPaste={onPaste}
              placeholder={placeholder}
              aria-label={tr('Message', 'الرسالة')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="composer-bar">
              <AttachButton onUploaded={(f) => setFiles((s) => [...s, ...f])} />
              <button
                type="button"
                className={`mode-chip ${imageMode ? 'on' : ''}`}
                aria-pressed={imageMode}
                disabled={Boolean(picked)}
                onClick={() => setImageMode((v) => !v)}
                title={tr('Image mode: every message creates images', 'وضع الصور: كل رسالة تنشئ صورًا')}
              >
                <ImagePlus size={15} /> {tr('Image', 'صورة')}
              </button>
              {imageMode && !picked && (
                <div className="img-opts">
                  <div className="seg seg-sm" role="group" aria-label={tr('Number of images', 'عدد الصور')}>
                    {[1, 2, 4].map((n) => (
                      <button key={n} type="button" className={imgOpts.n === n ? 'active' : ''} onClick={() => setImgOpts((o) => ({ ...o, n }))}>{n}</button>
                    ))}
                  </div>
                  <select value={imgOpts.aspect} onChange={(e) => setImgOpts((o) => ({ ...o, aspect: e.target.value }))} aria-label={tr('Size', 'الأبعاد')}>
                    {CHAT_ASPECTS.map((a) => <option key={a} value={a}>{a} · {ASPECT_LABELS[a]?.[lang === 'ar' ? 1 : 0] ?? a}</option>)}
                  </select>
                  <select value={imgOpts.style} onChange={(e) => setImgOpts((o) => ({ ...o, style: e.target.value }))} aria-label={tr('Style', 'النمط')}>
                    {CHAT_STYLES.map((s) => <option key={s} value={s}>{IMAGE_STYLE_LABELS[s]?.[lang === 'ar' ? 1 : 0] ?? s}</option>)}
                  </select>
                </div>
              )}
              {projects.length > 0 && !imageMode && (
                <label className="row gap-xs small muted project-pick">
                  <FolderOpen size={14} />
                  <select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={tr('Project context', 'سياق المشروع')}>
                    <option value="">{tr('No project context', 'بدون سياق مشروع')}</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>[{p.type}] {p.title}</option>)}
                  </select>
                </label>
              )}
              <span className="grow" />
              {uploading && <Spinner size={16} />}
              {streaming ? (
                <button type="button" className="send-btn stop" onClick={() => abortRef.current?.abort()} aria-label={tr('Stop', 'إيقاف')}><Square size={16} /></button>
              ) : (
                <button type="submit" className="send-btn" disabled={!input.trim() || uploading} aria-label={tr('Send', 'إرسال')}><ArrowUp size={18} /></button>
              )}
            </div>
          </div>
          <p className="composer-hint xsmall muted">
            {tr('Each message uses one AI operation. Steps that fail are not charged.', 'كل رسالة تستخدم عملية ذكاء اصطناعي واحدة، والخطوات التي تفشل لا تُحتسب.')}
          </p>
        </form>
      </section>

      <Lightbox
        items={lightbox?.items ?? []}
        index={lightbox ? lightbox.index : null}
        onClose={() => setLightbox(null)}
        onIndex={(i) => setLightbox((lb) => (lb ? { ...lb, index: i } : lb))}
        onAction={(a, it) => onImageAction(a, it, lightbox?.items ?? [it])}
        actions={lbIsLogo ? ['download', 'favorite'] : ['download', 'edit', 'enhance', 'regenerate', 'favorite']}
        busy={streaming}
      />
    </div>
  );
}
