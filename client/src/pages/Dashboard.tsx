import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUp, Clock, Code2, FileSpreadsheet, Film, FolderOpen, Globe, MessageSquare, Monitor, Palette, Sparkles, Video } from 'lucide-react';
import { api, type UploadedFile } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { AttachButton, AttachmentChips } from '../components/Attachments';
import { UsageMeter } from '../components/UsageMeter';
import { Card, Empty } from '../components/ui';

interface Dash {
  projects: { id: string; type: string; subtype?: string | null; title: string; thumbnail: string | null; updated_at: number }[];
  counts: { type: string; n: number }[];
  chats: { id: string; title: string; updated_at: number }[];
}

export const TOOL_META = {
  website: { icon: <Globe size={20} />, to: '/website', color: '#8b5cf6' },
  design: { icon: <Palette size={20} />, to: '/design', color: '#ec4899' },
  video: { icon: <Video size={20} />, to: '/video', color: '#f97316' },
  office: { icon: <FileSpreadsheet size={20} />, to: '/office', color: '#10b981' },
  windows: { icon: <Monitor size={20} />, to: '/windows', color: '#3b82f6' },
  code: { icon: <Code2 size={20} />, to: '/code', color: '#06b6d4' },
} as const;

const AI_VIDEO_LOOK = { icon: <Film size={20} />, to: '/video-generator', color: '#a855f7' };

/** How a saved project looks and where it opens: AI videos open in the AI Video Generator, other videos in the editor. */
export function projectLook(p: { type: string; subtype?: string | null }) {
  if (p.type === 'video' && p.subtype === 'ai-video') return AI_VIDEO_LOOK;
  return TOOL_META[p.type as keyof typeof TOOL_META] ?? { icon: <FolderOpen size={20} />, to: '/projects', color: '#64748b' };
}
export const projectHref = (p: { id: string; type: string; subtype?: string | null }) => `${projectLook(p).to}?project=${p.id}`;

export default function Dashboard() {
  const { user } = useAuth();
  const { tr, fmtDate } = useI18n();
  const nav = useNavigate();
  const [data, setData] = useState<Dash | null>(null);
  const [prompt, setPrompt] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);

  useEffect(() => {
    api<Dash>('/account/dashboard').then(setData).catch(() => {});
  }, []);

  const names: Record<string, string> = {
    website: tr('Website Builder', 'منشئ المواقع'),
    design: tr('Design Studio', 'استوديو التصميم'),
    video: tr('Video Studio', 'استوديو الفيديو'),
    office: tr('Office AI', 'مساعد الأوفيس'),
    windows: tr('Windows Apps', 'تطبيقات ويندوز'),
    code: tr('Code Workspace', 'مساحة البرمجة'),
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    nav('/chat', { state: { prompt, files } });
  };

  return (
    <div className="page">
      <section className="welcome">
        <div>
          <h1>{tr('Hello', 'مرحباً')}, {user?.name.split(' ')[0]} 👋</h1>
          <p className="muted">{tr('Describe your idea and IDEA AI will pick the right tool.', 'صف فكرتك وسيختار IDEA AI الأداة المناسبة.')}</p>
        </div>
      </section>

      <form className="prompt-box" onSubmit={submit}>
        <Sparkles className="prompt-spark" size={20} />
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={tr('What do you want to create today?', 'ماذا تريد أن تصنع اليوم؟')}
          rows={3}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit(e);
            }
          }}
        />
        <AttachmentChips files={files} onRemove={(id) => setFiles((f) => f.filter((x) => x.id !== id))} />
        <div className="prompt-actions">
          <AttachButton onUploaded={(f) => setFiles((s) => [...s, ...f])} />
          <span className="muted xsmall">{tr('Images, videos, documents and code files', 'صور وفيديو ومستندات وملفات برمجية')}</span>
          <div className="grow" />
          <button className="send-btn" type="submit" disabled={!prompt.trim()} aria-label="send"><ArrowUp size={18} /></button>
        </div>
      </form>

      <div className="grid-3 tools-grid">
        {(Object.keys(TOOL_META) as (keyof typeof TOOL_META)[]).map((k) => (
          <Link key={k} to={TOOL_META[k].to} className="card tool-link" style={{ ['--tool' as string]: TOOL_META[k].color }}>
            <div className="tool-icon">{TOOL_META[k].icon}</div>
            <div>
              <h3>{names[k]}</h3>
              <span className="muted small">{data?.counts.find((c) => c.type === k)?.n ?? 0} {tr('projects', 'مشاريع')}</span>
            </div>
          </Link>
        ))}
      </div>

      <div className="grid-dash">
        <Card title={<span className="row gap-s"><Clock size={16} />{tr('Recent projects', 'المشاريع الأخيرة')}</span>} actions={<Link to="/projects" className="small">{tr('View all', 'عرض الكل')}</Link>}>
          {!data ? <div className="skeleton" style={{ height: 120 }} /> : data.projects.length === 0 ? (
            <Empty title={tr('No projects yet', 'لا توجد مشاريع بعد')} text={tr('Start with any tool above.', 'ابدأ بأي أداة من الأعلى.')} />
          ) : (
            <div className="list">
              {data.projects.map((p) => (
                <Link key={p.id} to={projectHref(p)} className="list-item">
                  <span className="tool-dot" style={{ background: projectLook(p).color }}>{projectLook(p).icon}</span>
                  <span className="grow ellipsis">{p.title}</span>
                  <span className="muted xsmall">{fmtDate(p.updated_at)}</span>
                </Link>
              ))}
            </div>
          )}
        </Card>
        <div className="stack">
          <Card title={tr('Your usage', 'استخدامك')}><UsageMeter /></Card>
          <Card title={<span className="row gap-s"><MessageSquare size={16} />{tr('Recent chats', 'المحادثات الأخيرة')}</span>}>
            {data?.chats.length ? (
              <div className="list">
                {data.chats.map((c) => (
                  <Link key={c.id} to={`/chat?session=${c.id}`} className="list-item"><span className="grow ellipsis">{c.title}</span></Link>
                ))}
              </div>
            ) : <p className="muted small">{tr('No chats yet', 'لا توجد محادثات')}</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}
