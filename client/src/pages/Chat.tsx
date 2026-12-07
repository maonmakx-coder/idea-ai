import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowUp, Bot, FolderOpen, Plus, Square, Trash2, User as UserIcon, MessageSquare, ArrowLeftRight } from 'lucide-react';
import { api, apiStream, type UploadedFile } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { AttachButton, AttachmentChips } from '../components/Attachments';
import { Markdown } from '../components/Markdown';
import { Empty, Spinner } from '../components/ui';
import { TOOL_META } from './Dashboard';
import { useNav } from '../components/Layout';

interface Msg { id?: number; role: 'user' | 'assistant'; content: string; attachments?: UploadedFile[] }
interface Session { id: string; title: string; updated_at: number }

export default function Chat() {
  const { tr, lang } = useI18n();
  const navItems = useNav();
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const navigate = useNavigate();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<string | null>(params.get('session'));
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [projects, setProjects] = useState<{ id: string; title: string; type: string }[]>([]);
  const [projectId, setProjectId] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const bootRef = useRef(false);

  const loadSessions = useCallback(() => api<{ sessions: Session[] }>('/chat/sessions').then((r) => setSessions(r.sessions)).catch(() => {}), []);
  useEffect(() => {
    void loadSessions();
    api<{ projects: { id: string; title: string; type: string }[] }>('/projects?limit=100').then((r) => setProjects(r.projects)).catch(() => {});
  }, [loadSessions]);

  useEffect(() => {
    if (!active) return setMessages([]);
    if (streaming) return;
    setLoadingMsgs(true);
    api<{ messages: Msg[] }>(`/chat/sessions/${active}`)
      .then((r) => setMessages(r.messages))
      .catch(() => setActive(null))
      .finally(() => setLoadingMsgs(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const send = useCallback(
    async (text: string, attach: UploadedFile[]) => {
      if (!text.trim() || streaming) return;
      let sid = active;
      if (!sid) {
        const r = await api<{ session: { id: string } }>('/chat/sessions', { body: {} });
        sid = r.session.id;
        setActive(sid);
        setParams({ session: sid }, { replace: true });
      }
      setMessages((m) => [...m, { role: 'user', content: text, attachments: attach }, { role: 'assistant', content: '' }]);
      setInput('');
      setFiles([]);
      setStreaming(true);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        await apiStream(
          `/chat/sessions/${sid}/messages`,
          { content: text, fileIds: attach.map((f) => f.id), projectId: projectId || undefined, lang },
          {
            signal: ctrl.signal,
            onDelta: (t) => setMessages((m) => {
              const copy = [...m];
              copy[copy.length - 1] = { ...copy[copy.length - 1], content: copy[copy.length - 1].content + t };
              return copy;
            }),
          },
        );
        void loadSessions();
      } catch (e) {
        if ((e as Error).name === 'AbortError') {
          setMessages((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { ...copy[copy.length - 1], content: copy[copy.length - 1].content + `\n\n_${tr('Stopped — this response was not counted.', 'تم الإيقاف — لم تُحتسب هذه الاستجابة.')}_` };
            return copy;
          });
        } else {
          setMessages((m) => (m[m.length - 1]?.content === '' ? m.slice(0, -2) : m));
          setInput(text);
          setFiles(attach);
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
    },
    [active, streaming, projectId, lang, setParams, loadSessions, tr],
  );

  // Prompt handed over from the dashboard prompt box.
  useEffect(() => {
    const st = loc.state as { prompt?: string; files?: UploadedFile[] } | null;
    if (st?.prompt && !bootRef.current) {
      bootRef.current = true;
      setActive(null);
      navigate(loc.pathname, { replace: true, state: null });
      void send(st.prompt, st.files ?? []);
    }
  }, [loc, navigate, send]);

  const toolLabel = (id: string) => navItems.find((n) => n.to === `/${id}`)?.label ?? id;
  const renderExtra = (line: string) => {
    const m = /^\s*\[\[tool:(website|design|video|office|windows|code)\]\]\s*$/.exec(line);
    if (!m) return null;
    const meta = TOOL_META[m[1] as keyof typeof TOOL_META];
    return (
      <Link to={meta.to} className="tool-suggest" style={{ ['--tool' as string]: meta.color }}>
        {meta.icon}
        <span>{tr('Open', 'افتح')} {toolLabel(m[1])}</span>
        <ArrowLeftRight size={14} />
      </Link>
    );
  };

  return (
    <div className="chat-page">
      <aside className="chat-sessions">
        <button className="btn btn-primary full" onClick={() => { setActive(null); setParams({}); setMessages([]); }}>
          <Plus size={16} /><span>{tr('New chat', 'محادثة جديدة')}</span>
        </button>
        <div className="list">
          {sessions.map((s) => (
            <div key={s.id} className={`list-item ${active === s.id ? 'active' : ''}`} onClick={() => { setActive(s.id); setParams({ session: s.id }); }}>
              <MessageSquare size={14} />
              <span className="grow ellipsis">{s.title}</span>
              <button className="icon-btn" aria-label="delete" onClick={async (e) => {
                e.stopPropagation();
                if (!confirm(tr('Delete this chat?', 'حذف هذه المحادثة؟'))) return;
                await api(`/chat/sessions/${s.id}`, { method: 'DELETE' });
                if (active === s.id) { setActive(null); setParams({}); }
                void loadSessions();
              }}><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      </aside>
      <section className="chat-main">
        <div className="chat-scroll">
          {loadingMsgs ? <div className="center pad"><Spinner /></div> : messages.length === 0 ? (
            <Empty icon={<Bot size={40} />} title={tr('How can I help you today?', 'كيف يمكنني مساعدتك اليوم؟')} text={tr('Ask anything, attach files, or continue one of your projects. I will recommend the right tool and explain each step.', 'اسأل أي شيء، أرفق ملفات، أو تابع أحد مشاريعك. سأرشح لك الأداة المناسبة وأشرح كل خطوة.')} />
          ) : (
            messages.map((m, i) => (
              <div key={i} className={`msg msg-${m.role}`}>
                <div className="msg-avatar">{m.role === 'user' ? <UserIcon size={16} /> : <Bot size={16} />}</div>
                <div className="msg-body">
                  {m.attachments && <AttachmentChips files={m.attachments} />}
                  {m.role === 'assistant' ? (m.content ? <Markdown text={m.content} renderExtra={renderExtra} /> : <span className="typing"><i /><i /><i /></span>) : <p className="pre-wrap">{m.content}</p>}
                </div>
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>
        <form className="chat-input" onSubmit={(e) => { e.preventDefault(); void send(input, files); }}>
          <AttachmentChips files={files} onRemove={(id) => setFiles((f) => f.filter((x) => x.id !== id))} />
          <textarea
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={tr('Message IDEA AI…', 'اكتب رسالتك إلى IDEA AI…')}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input, files); } }}
          />
          <div className="row gap-s">
            <AttachButton onUploaded={(f) => setFiles((s) => [...s, ...f])} />
            <label className="row gap-xs small muted project-pick">
              <FolderOpen size={14} />
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{tr('No project context', 'بدون سياق مشروع')}</option>
                {projects.map((p) => <option key={p.id} value={p.id}>[{p.type}] {p.title}</option>)}
              </select>
            </label>
            <div className="grow" />
            {streaming ? (
              <button type="button" className="send-btn stop" onClick={() => abortRef.current?.abort()} aria-label="stop"><Square size={16} /></button>
            ) : (
              <button type="submit" className="send-btn" disabled={!input.trim()} aria-label="send"><ArrowUp size={18} /></button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
