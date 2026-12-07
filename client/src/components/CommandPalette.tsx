import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft, CreditCard, Crown, FolderOpen, History, Images, Languages, LayoutDashboard, LayoutGrid, MessageSquare, Moon, Search, Settings } from 'lucide-react';
import { TOOLS } from '../lib/tools';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';

interface Item { id: string; group: string; label: string; hint?: string; icon: ReactNode; grad?: string; keywords: string; run: () => void }

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[ً-ٰٟ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');

/** Ctrl/⌘+K launcher for every tool, page and quick action. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { tr, lang, setLang } = useI18n();
  const { toggle } = useTheme();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
    }
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const go = (to: string) => () => {
      onClose();
      nav(to);
    };
    const G = { tools: tr('AI tools', 'أدوات الذكاء الاصطناعي'), pages: tr('Pages', 'الصفحات'), actions: tr('Actions', 'إجراءات') };
    return [
      ...TOOLS.map((t) => ({ id: t.id, group: G.tools, label: lang === 'ar' ? t.name[1] : t.name[0], hint: lang === 'ar' ? t.tagline[1] : t.tagline[0], icon: t.icon(16), grad: t.grad, keywords: `${t.name.join(' ')} ${t.keywords}`, run: go(t.to) })),
      { id: 'chat', group: G.pages, label: tr('AI Assistant', 'المساعد الذكي'), icon: <MessageSquare size={16} />, keywords: 'chat assistant محادثة مساعد', run: go('/chat') },
      { id: 'dash', group: G.pages, label: tr('Dashboard', 'لوحة التحكم'), icon: <LayoutDashboard size={16} />, keywords: 'dashboard home لوحة رئيسية', run: go('/dashboard') },
      { id: 'tools', group: G.pages, label: tr('All tools', 'كل الأدوات'), icon: <LayoutGrid size={16} />, keywords: 'tools all أدوات', run: go('/tools') },
      { id: 'gallery', group: G.pages, label: tr('My gallery', 'معرض أعمالي'), icon: <Images size={16} />, keywords: 'gallery images معرض صور', run: go('/gallery') },
      { id: 'projects', group: G.pages, label: tr('My projects', 'مشاريعي'), icon: <FolderOpen size={16} />, keywords: 'projects مشاريع', run: go('/projects') },
      { id: 'history', group: G.pages, label: tr('Works history', 'سجل الأعمال'), icon: <History size={16} />, keywords: 'history log سجل', run: go('/history') },
      { id: 'pricing', group: G.pages, label: tr('Plans & pricing', 'الخطط والأسعار'), icon: <Crown size={16} />, keywords: 'pricing plans subscribe اشتراك أسعار خطط', run: go('/pricing') },
      { id: 'billing', group: G.pages, label: tr('Billing', 'الفوترة'), icon: <CreditCard size={16} />, keywords: 'billing payments invoices فوترة مدفوعات', run: go('/billing') },
      { id: 'settings', group: G.pages, label: tr('Settings', 'الإعدادات'), icon: <Settings size={16} />, keywords: 'settings account profile إعدادات حساب', run: go('/settings') },
      { id: 'theme', group: G.actions, label: tr('Toggle dark / light mode', 'تبديل الوضع الليلي / النهاري'), icon: <Moon size={16} />, keywords: 'theme dark light mode مظهر ليلي نهاري', run: () => { onClose(); toggle(); } },
      { id: 'lang', group: G.actions, label: lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية', icon: <Languages size={16} />, keywords: 'language arabic english لغة عربي انجليزي', run: () => { onClose(); setLang(lang === 'ar' ? 'en' : 'ar'); } },
    ];
  }, [lang, tr, nav, onClose, toggle, setLang]);

  const filtered = useMemo(() => {
    const n = norm(q.trim());
    if (!n) return items;
    return items.filter((i) => norm(`${i.label} ${i.keywords}`).includes(n));
  }, [items, q]);

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    list.current?.querySelector('.cmdk-item.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  if (!open) return null;
  let lastGroup = '';
  return createPortal(
    <div className="cmdk-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label={tr('Search', 'بحث')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, filtered.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); filtered[sel]?.run(); }
        }}
      >
        <div className="cmdk-input">
          <Search size={18} className="muted" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('Search tools, pages and actions…', 'ابحث عن أداة أو صفحة أو إجراء…')} dir="auto" />
          <kbd>Esc</kbd>
        </div>
        <div className="cmdk-list" ref={list}>
          {filtered.length === 0 && <p className="muted small" style={{ padding: '1rem' }}>{tr('No results', 'لا توجد نتائج')}</p>}
          {filtered.map((i, idx) => {
            const head = i.group !== lastGroup ? <div className="cmdk-group">{i.group}</div> : null;
            lastGroup = i.group;
            return (
              <div key={i.id}>
                {head}
                <button type="button" className={`cmdk-item ${idx === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(idx)} onClick={i.run} style={{ ['--tool-grad' as string]: i.grad }}>
                  <span className="ci">{i.icon}</span>
                  <span className="grow">
                    {i.label}
                    {i.hint && <small className="ellipsis">{i.hint}</small>}
                  </span>
                  {idx === sel && <CornerDownLeft size={14} className="muted" />}
                </button>
              </div>
            );
          })}
        </div>
        <div className="cmdk-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> {tr('navigate', 'تنقّل')}</span>
          <span><kbd>Enter</kbd> {tr('open', 'فتح')}</span>
          <span><kbd>Ctrl</kbd> <kbd>K</kbd> {tr('toggle', 'فتح/إغلاق')}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
