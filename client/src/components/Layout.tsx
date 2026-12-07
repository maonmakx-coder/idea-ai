import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell, Code2, CreditCard, FileSpreadsheet, FolderOpen, Globe, Languages, LayoutDashboard, LogOut, Menu, MessageSquare, Monitor, Moon,
  Palette, Settings, Shield, Sun, Video, X, Crown,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { api } from '../lib/api';
import { Logo } from './Brand';
import { UsageMeter } from './UsageMeter';
import { GlobalNotices } from './GlobalNotices';

interface Notification { id: number; title: string; body: string; read: number; created_at: number; type: string }

export function useNav() {
  const { tr } = useI18n();
  return [
    { to: '/dashboard', icon: <LayoutDashboard size={18} />, label: tr('Dashboard', 'لوحة التحكم') },
    { to: '/chat', icon: <MessageSquare size={18} />, label: tr('AI Assistant', 'المساعد الذكي') },
    { to: '/website', icon: <Globe size={18} />, label: tr('Website Builder', 'منشئ المواقع') },
    { to: '/design', icon: <Palette size={18} />, label: tr('Design Studio', 'استوديو التصميم') },
    { to: '/video', icon: <Video size={18} />, label: tr('Video Studio', 'استوديو الفيديو') },
    { to: '/office', icon: <FileSpreadsheet size={18} />, label: tr('Office AI', 'مساعد الأوفيس') },
    { to: '/windows', icon: <Monitor size={18} />, label: tr('Windows Apps', 'تطبيقات ويندوز') },
    { to: '/code', icon: <Code2 size={18} />, label: tr('Code Workspace', 'مساحة البرمجة') },
    { to: '/projects', icon: <FolderOpen size={18} />, label: tr('My Projects', 'مشاريعي') },
  ];
}

export function Layout() {
  const { user, logout } = useAuth();
  const { tr, lang, setLang, fmtDate } = useI18n();
  const { theme, toggle } = useTheme();
  const nav = useNav();
  const navigate = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<{ notifications: Notification[]; unread: number }>({ notifications: [], unread: 0 });

  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const load = () => api<typeof notifs>('/account/notifications', { silent: true }).then(setNotifs).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  return (
    <div className="app">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="sidebar-head">
          <Link to="/dashboard"><Logo /></Link>
          <button className="icon-btn only-mobile" onClick={() => setOpen(false)} aria-label="close menu"><X size={20} /></button>
        </div>
        <nav className="nav">
          {nav.map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              {n.icon}
              <span>{n.label}</span>
            </NavLink>
          ))}
          <div className="nav-sep" />
          <NavLink to="/pricing" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><Crown size={18} /><span>{tr('Plans', 'الخطط')}</span></NavLink>
          <NavLink to="/billing" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><CreditCard size={18} /><span>{tr('Billing', 'الفوترة')}</span></NavLink>
          <NavLink to="/settings" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><Settings size={18} /><span>{tr('Settings', 'الإعدادات')}</span></NavLink>
          {user?.role === 'admin' && (
            <NavLink to="/admin" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}><Shield size={18} /><span>{tr('Admin', 'الإدارة')}</span></NavLink>
          )}
        </nav>
        <div className="sidebar-foot">
          <UsageMeter />
        </div>
      </aside>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}

      <div className="main">
        <header className="topbar">
          <button className="icon-btn only-mobile" onClick={() => setOpen(true)} aria-label="menu"><Menu size={20} /></button>
          <div className="grow" />
          <button className="icon-btn" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title={tr('Language', 'اللغة')}>
            <Languages size={18} />
            <span className="small">{lang === 'ar' ? 'EN' : 'ع'}</span>
          </button>
          <button className="icon-btn" onClick={toggle} title={tr('Theme', 'المظهر')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
          <div className="pop-wrap">
            <button
              className="icon-btn"
              onClick={() => {
                setNotifOpen((o) => !o);
                if (notifs.unread) void api('/account/notifications/read', { method: 'POST', silent: true }).then(() => setNotifs((n) => ({ ...n, unread: 0 })));
              }}
              aria-label={tr('Notifications', 'الإشعارات')}
            >
              <Bell size={18} />
              {notifs.unread > 0 && <span className="dot-count">{notifs.unread}</span>}
            </button>
            {notifOpen && (
              <div className="popover">
                <h4>{tr('Notifications', 'الإشعارات')}</h4>
                {notifs.notifications.length === 0 && <p className="muted small">{tr('No notifications yet', 'لا توجد إشعارات')}</p>}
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
          <button className="icon-btn" onClick={async () => { await logout(); navigate('/'); }} title={tr('Sign out', 'تسجيل الخروج')}><LogOut size={18} className="flip-rtl" /></button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
      <GlobalNotices />
    </div>
  );
}
