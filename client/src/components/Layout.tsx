import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, ChevronDown, CreditCard, Crown, FolderOpen, History, Images, Languages, LayoutDashboard, LayoutGrid, LogOut, Menu, MessageSquare, Moon,
  PanelLeftClose, Search, Settings, Shield, Sun, X,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { useStatus } from '../lib/status';
import { api } from '../lib/api';
import { CATEGORIES, TOOLS, toolForPath } from '../lib/tools';
import { prefetchPath } from '../lib/routes';
import { Logo } from './Brand';
import { UsageMeter } from './UsageMeter';
import { GlobalNotices } from './GlobalNotices';
import { CommandPalette } from './CommandPalette';
import { Backdrop } from './Backdrop';
import { Spinner } from './ui';

interface Notification { id: number; title: string; body: string; read: number; created_at: number; type: string }
interface NavEntry { to: string; icon: ReactNode; label: string; color?: string; badge?: string }

/** Main (non-tool) navigation, also used by the dashboard and command palette. */
export function useNav(): NavEntry[] {
  const { tr } = useI18n();
  return [
    { to: '/dashboard', icon: <LayoutDashboard size={18} />, label: tr('Dashboard', 'لوحة التحكم') },
    { to: '/chat', icon: <MessageSquare size={18} />, label: tr('AI Assistant', 'المساعد الذكي'), color: '#8b5cf6' },
    { to: '/tools', icon: <LayoutGrid size={18} />, label: tr('All tools', 'كل الأدوات') },
    { to: '/gallery', icon: <Images size={18} />, label: tr('My gallery', 'معرض أعمالي'), color: '#ec4899' },
    { to: '/projects', icon: <FolderOpen size={18} />, label: tr('My projects', 'مشاريعي') },
    { to: '/history', icon: <History size={18} />, label: tr('Works history', 'سجل الأعمال') },
  ];
}

const PAGE_TITLES: Record<string, [string, string]> = {
  '/dashboard': ['Dashboard', 'لوحة التحكم'],
  '/chat': ['AI Assistant', 'المساعد الذكي'],
  '/tools': ['All tools', 'كل الأدوات'],
  '/gallery': ['My gallery', 'معرض أعمالي'],
  '/projects': ['My projects', 'مشاريعي'],
  '/history': ['Works history', 'سجل الأعمال'],
  '/pricing': ['Plans & pricing', 'الخطط والأسعار'],
  '/billing': ['Billing', 'الفوترة'],
  '/settings': ['Settings', 'الإعدادات'],
  '/admin': ['Admin', 'الإدارة'],
};

const readJSON = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

function RouteFallback() {
  return (
    <>
      <div className="route-progress" />
      <div className="page-loader"><Spinner size={30} /></div>
    </>
  );
}

export function Layout() {
  const { user, logout } = useAuth();
  const { tr, lang, setLang, fmtDate } = useI18n();
  const { theme, toggle } = useTheme();
  const { status } = useStatus();
  const main = useNav();
  const navigate = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [mini, setMini] = useState(() => readJSON('idea.sidebar.mini', false));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readJSON('idea.sidebar.groups', {}));
  const [palette, setPalette] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<{ notifications: Notification[]; unread: number }>({ notifications: [], unread: 0 });
  const navRef = useRef<HTMLElement>(null);
  const indRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => localStorage.setItem('idea.sidebar.mini', JSON.stringify(mini)), [mini]);
  useEffect(() => localStorage.setItem('idea.sidebar.groups', JSON.stringify(collapsed)), [collapsed]);
  useEffect(() => {
    document.body.classList.toggle('modal-open', open);
    return () => document.body.classList.remove('modal-open');
  }, [open]);

  useEffect(() => {
    const load = () => api<typeof notifs>('/account/notifications', { silent: true }).then(setNotifs).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  // Ctrl/⌘+K opens the command palette from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close the notifications popover on outside click / Escape.
  useEffect(() => {
    if (!notifOpen) return;
    const onDown = (e: PointerEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setNotifOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setNotifOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [notifOpen]);

  // Sliding active indicator behind the current nav item.
  const placeIndicator = useCallback(() => {
    const nav = navRef.current;
    const ind = indRef.current;
    if (!nav || !ind) return;
    const active = nav.querySelector<HTMLElement>('.nav-item.active');
    if (!active || active.offsetParent === null || active.getBoundingClientRect().height < 4) {
      ind.style.opacity = '0';
      return;
    }
    ind.style.opacity = '1';
    ind.style.height = `${active.offsetHeight}px`;
    ind.style.transform = `translateY(${active.offsetTop}px)`;
  }, []);
  useLayoutEffect(() => {
    placeIndicator();
  }, [placeIndicator, loc.pathname, collapsed, mini, lang]);
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const ro = new ResizeObserver(() => placeIndicator());
    ro.observe(nav);
    nav.addEventListener('transitionend', placeIndicator);
    return () => {
      ro.disconnect();
      nav.removeEventListener('transitionend', placeIndicator);
    };
  }, [placeIndicator]);

  const tool = toolForPath(loc.pathname);
  const pageTitle = tool ? (lang === 'ar' ? tool.name[1] : tool.name[0]) : PAGE_TITLES[loc.pathname] ? tr(...PAGE_TITLES[loc.pathname]) : '';
  const aiOn = status?.ai.text;

  const item = (n: NavEntry) => (
    <NavLink
      key={n.to}
      to={n.to}
      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
      style={n.color ? ({ '--nav-c': n.color } as CSSProperties) : undefined}
      onMouseEnter={() => prefetchPath(n.to)}
      onFocus={() => prefetchPath(n.to)}
      title={mini ? n.label : undefined}
    >
      {n.icon}
      <span>{n.label}</span>
      {n.badge && <em className="nav-badge">{n.badge}</em>}
    </NavLink>
  );

  return (
    <div className={`app ${mini ? 'mini' : ''}`}>
      <Backdrop />
      <aside className={`sidebar ${open ? 'open' : ''}`} aria-label={tr('Main navigation', 'التنقل الرئيسي')}>
        <div className="sidebar-head">
          <Link to="/dashboard" aria-label="IDEA AI"><Logo /></Link>
          <button className="icon-btn only-mobile" onClick={() => setOpen(false)} aria-label={tr('Close menu', 'إغلاق القائمة')}><X size={20} /></button>
        </div>
        <button type="button" className="side-search" onClick={() => setPalette(true)} title={tr('Search (Ctrl+K)', 'بحث (Ctrl+K)')}>
          <Search size={16} />
          <span>{tr('Search tools…', 'ابحث عن أداة…')}</span>
          <span className="kbd">Ctrl K</span>
        </button>
        <nav className="nav" ref={navRef}>
          <span className="nav-ind" ref={indRef} aria-hidden />
          {main.map(item)}
          {CATEGORIES.map((c) => {
            const tools = TOOLS.filter((t) => t.category === c.id);
            const isCollapsed = Boolean(collapsed[c.id]);
            return (
              <div key={c.id} className={`nav-group ${isCollapsed ? 'collapsed' : ''}`}>
                <button type="button" className="nav-group-head" aria-expanded={!isCollapsed} onClick={() => setCollapsed((s) => ({ ...s, [c.id]: !isCollapsed }))}>
                  {lang === 'ar' ? c.name[1] : c.name[0]}
                  <ChevronDown size={13} />
                </button>
                <div className="nav-group-body">
                  <div>
                    {tools.map((t) => item({ to: t.to, icon: t.icon(18), label: lang === 'ar' ? t.short[1] : t.short[0], color: t.color, badge: t.id === 'image' || t.id === 'video-ai' ? tr('New', 'جديد') : undefined }))}
                  </div>
                </div>
              </div>
            );
          })}
          <div className="nav-sep" />
          {item({ to: '/pricing', icon: <Crown size={18} />, label: tr('Plans', 'الخطط'), color: '#f59e0b' })}
          {item({ to: '/billing', icon: <CreditCard size={18} />, label: tr('Billing', 'الفوترة') })}
          {item({ to: '/settings', icon: <Settings size={18} />, label: tr('Settings', 'الإعدادات') })}
          {user?.role === 'admin' && item({ to: '/admin', icon: <Shield size={18} />, label: tr('Admin', 'الإدارة') })}
        </nav>
        <div className="sidebar-foot">
          <UsageMeter />
          <button className="icon-btn collapse-btn only-desktop" onClick={() => setMini((m) => !m)} aria-label={mini ? tr('Expand sidebar', 'توسيع القائمة') : tr('Collapse sidebar', 'طي القائمة')} title={mini ? tr('Expand sidebar', 'توسيع القائمة') : tr('Collapse sidebar', 'طي القائمة')}>
            <PanelLeftClose size={18} className="flip-rtl" />
          </button>
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}

      <div className="main">
        <header className="topbar">
          <button className="icon-btn only-mobile" onClick={() => setOpen(true)} aria-label={tr('Open menu', 'فتح القائمة')}><Menu size={20} /></button>
          {pageTitle && (
            <div className="topbar-title" style={tool ? ({ '--nav-c': tool.color } as CSSProperties) : undefined}>
              <span className="dot" />
              <span className="ellipsis">{pageTitle}</span>
            </div>
          )}
          {status && (
            <Link to="/settings#services" className={`ai-status ${aiOn ? '' : 'off'}`} title={aiOn ? tr('AI services connected', 'خدمات الذكاء الاصطناعي متصلة') : tr('AI provider not configured on the server', 'مزود الذكاء الاصطناعي غير مُعدّ على الخادم')}>
              <i />
              {aiOn ? tr('AI online', 'الذكاء الاصطناعي متصل') : tr('AI setup needed', 'يلزم إعداد الذكاء الاصطناعي')}
            </Link>
          )}
          <div className="grow" />
          <button className="icon-btn only-mobile" onClick={() => setPalette(true)} aria-label={tr('Search', 'بحث')}><Search size={18} /></button>
          <button className="icon-btn" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title={tr('Language', 'اللغة')} aria-label={tr('Language', 'اللغة')}>
            <Languages size={18} />
            <span className="small">{lang === 'ar' ? 'EN' : 'ع'}</span>
          </button>
          <button className="icon-btn theme-btn" onClick={toggle} title={tr('Theme', 'المظهر')} aria-label={tr('Theme', 'المظهر')}>
            <span key={theme} className="swap-in">{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</span>
          </button>
          <div className="pop-wrap" ref={popRef}>
            <button
              className={`icon-btn ${notifOpen ? 'active' : ''}`}
              onClick={() => {
                setNotifOpen((o) => !o);
                if (notifs.unread) void api('/account/notifications/read', { method: 'POST', silent: true }).then(() => setNotifs((n) => ({ ...n, unread: 0 })));
              }}
              aria-label={tr('Notifications', 'الإشعارات')}
              aria-expanded={notifOpen}
            >
              <Bell size={18} className={notifs.unread > 0 ? 'ring' : ''} />
              {notifs.unread > 0 && <span className="dot-count">{notifs.unread}</span>}
            </button>
            {notifOpen && (
              <div className="popover" role="dialog" aria-label={tr('Notifications', 'الإشعارات')}>
                <h4>{tr('Notifications', 'الإشعارات')}</h4>
                {notifs.notifications.length === 0 && <p className="muted small" style={{ padding: '0.4rem' }}>{tr('No notifications yet', 'لا توجد إشعارات')}</p>}
                {notifs.notifications.map((n) => (
                  <div key={n.id} className="notif">
                    <strong>{n.title}</strong>
                    <p className="small">{n.body}</p>
                    <span className="muted xsmall">{fmtDate(n.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <Link to="/settings" className="avatar" title={user?.email}>
            {user?.avatarUrl ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" /> : (user?.name?.[0] ?? '?').toUpperCase()}
          </Link>
          <button className="icon-btn" onClick={async () => { await logout(); navigate('/'); }} title={tr('Sign out', 'تسجيل الخروج')} aria-label={tr('Sign out', 'تسجيل الخروج')}><LogOut size={18} className="flip-rtl" /></button>
        </header>
        <main className="content">
          <div className="route-view" key={loc.pathname}>
            <Suspense fallback={<RouteFallback />}>
              <Outlet />
            </Suspense>
          </div>
        </main>
      </div>

      <nav className="bottom-bar" aria-label={tr('Quick navigation', 'تنقل سريع')}>
        <NavLink to="/dashboard"><LayoutDashboard size={19} />{tr('Home', 'الرئيسية')}</NavLink>
        <NavLink to="/chat"><MessageSquare size={19} />{tr('Assistant', 'المساعد')}</NavLink>
        <NavLink to="/tools"><LayoutGrid size={19} />{tr('Tools', 'الأدوات')}</NavLink>
        <NavLink to="/gallery"><Images size={19} />{tr('Gallery', 'المعرض')}</NavLink>
        <button type="button" onClick={() => setOpen(true)}><Menu size={19} />{tr('Menu', 'القائمة')}</button>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <GlobalNotices />
    </div>
  );
}
