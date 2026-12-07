import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderOpen, Trash2, ExternalLink, History } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Button, Empty, Modal, PageHeader, Spinner, Tabs } from '../components/ui';
import { TOOL_META } from './Dashboard';

interface P { id: string; type: keyof typeof TOOL_META; title: string; thumbnail: string | null; publishedSlug: string | null; updatedAt: number }

export default function Projects() {
  const { tr, fmtDate } = useI18n();
  const [type, setType] = useState<'all' | keyof typeof TOOL_META>('all');
  const [items, setItems] = useState<P[] | null>(null);
  const [history, setHistory] = useState<{ id: string; rows: { id: number; created_at: number }[] } | null>(null);
  const load = () => api<{ projects: P[] }>(`/projects?limit=100${type === 'all' ? '' : `&type=${type}`}`).then((r) => setItems(r.projects)).catch(() => setItems([]));
  useEffect(() => { setItems(null); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [type]);
  return (
    <div className="page">
      <PageHeader icon={<FolderOpen />} title={tr('My projects', 'مشاريعي')} subtitle={tr('Everything you created, saved automatically with version history.', 'كل ما أنشأته، محفوظ تلقائياً مع سجل الإصدارات.')} />
      <Tabs value={type} onChange={setType} tabs={[
        { id: 'all', label: tr('All', 'الكل') }, { id: 'website', label: tr('Websites', 'مواقع') }, { id: 'design', label: tr('Designs', 'تصاميم') },
        { id: 'office', label: tr('Office', 'أوفيس') }, { id: 'windows', label: tr('Windows', 'ويندوز') }, { id: 'code', label: tr('Code', 'برمجة') },
      ]} />
      {!items ? <div className="center pad"><Spinner /></div> : items.length === 0 ? <Empty icon={<FolderOpen size={36} />} title={tr('No projects yet', 'لا توجد مشاريع')} /> : (
        <div className="project-grid">
          {items.map((p) => (
            <div key={p.id} className="card project-card">
              <Link to={`${TOOL_META[p.type]?.to}?project=${p.id}`} className="project-thumb" style={{ ['--tool' as string]: TOOL_META[p.type]?.color }}>
                {p.thumbnail ? <img src={p.thumbnail} alt="" /> : TOOL_META[p.type]?.icon}
              </Link>
              <div className="project-meta">
                <Link to={`${TOOL_META[p.type]?.to}?project=${p.id}`} className="ellipsis"><strong>{p.title}</strong></Link>
                <span className="muted xsmall">{fmtDate(p.updatedAt)}</span>
              </div>
              <div className="row gap-xs">
                {p.publishedSlug && <a className="icon-btn" href={`/sites/${p.publishedSlug}/`} target="_blank" rel="noreferrer" title={tr('Open live site', 'فتح الموقع')}><ExternalLink size={14} /></a>}
                <button className="icon-btn" title={tr('History', 'السجل')} onClick={async () => setHistory({ id: p.id, rows: (await api<{ history: { id: number; created_at: number }[] }>(`/projects/${p.id}/history`)).history })}><History size={14} /></button>
                <button className="icon-btn" title={tr('Delete', 'حذف')} onClick={async () => { if (confirm(tr('Delete this project permanently?', 'حذف هذا المشروع نهائياً؟'))) { await api(`/projects/${p.id}`, { method: 'DELETE' }); void load(); } }}><Trash2 size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal open={Boolean(history)} onClose={() => setHistory(null)} title={tr('Version history', 'سجل الإصدارات')}>
        {history?.rows.length ? (
          <div className="list">
            {history.rows.map((h) => (
              <div key={h.id} className="list-item">
                <span className="grow small">{fmtDate(h.created_at)}</span>
                <Button size="sm" variant="secondary" onClick={async () => { await api(`/projects/${history.id}/history/${h.id}/restore`, { method: 'POST' }); setHistory(null); void load(); }}>{tr('Restore', 'استعادة')}</Button>
              </div>
            ))}
          </div>
        ) : <p className="muted">{tr('No earlier versions yet.', 'لا توجد إصدارات سابقة.')}</p>}
      </Modal>
    </div>
  );
}
