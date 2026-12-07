import { useEffect, useState } from 'react';
import { Shield, Users, CreditCard, DollarSign, RefreshCw, Search, Ban, RotateCcw, Undo2, AlertTriangle, Activity } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { Badge, Button, Card, PageHeader, Tabs } from '../components/ui';

interface Stats {
  users: number; newUsers30: number; activeSubscriptions: { monthly: number; yearly: number; total: number }; mrrUsd: number;
  revenue: { currency: string; net: number; refunded: number; n: number }[]; revenueByMonth: { month: string; currency: string; net: number }[];
  opsLast30: { tool: string; n: number }[]; failedPayments30: number; stripe: { enabled: boolean; testMode: boolean };
}
interface UserRow { id: string; email: string; name: string; role: 'user' | 'admin'; disabled: number; created_at: number; sub_status: string | null; sub_plan: string | null; projects: number }
interface SubRow { id: string; email: string; plan: string; status: string; current_period_end: number | null; cancel_at_period_end: number; updated_at: number }
interface PayRow { id: string; email: string | null; status: 'pending' | 'paid' | 'failed' | 'refunded'; amount: number; amount_refunded: number; currency: string; created_at: number; hosted_invoice_url: string | null; failure_message: string | null }

const tone = (s: string) => (['active', 'trialing', 'paid'].includes(s) ? 'success' : ['past_due', 'pending', 'incomplete', 'unpaid'].includes(s) ? 'warn' : ['failed'].includes(s) ? 'danger' : 'default') as 'success' | 'warn' | 'danger' | 'default';

export default function Admin() {
  const { tr, fmtDate, lang } = useI18n();
  const toast = useToast();
  const [tab, setTab] = useState<'overview' | 'users' | 'subs' | 'payments'>('overview');
  const [stats, setStats] = useState<Stats | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [q, setQ] = useState('');
  const [subs, setSubs] = useState<SubRow[]>([]);
  const [pays, setPays] = useState<PayRow[]>([]);
  const [payFilter, setPayFilter] = useState('');
  const money = (minor: number, cur = 'usd') => new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', { style: 'currency', currency: cur.toUpperCase() }).format(minor / 100);

  const loadUsers = () => api<{ users: UserRow[] }>(`/admin/users?q=${encodeURIComponent(q)}`).then((r) => setUsers(r.users));
  const loadSubs = () => api<{ subscriptions: SubRow[] }>('/admin/subscriptions').then((r) => setSubs(r.subscriptions));
  const loadPays = () => api<{ payments: PayRow[] }>(`/admin/payments${payFilter ? `?status=${payFilter}` : ''}`).then((r) => setPays(r.payments));
  useEffect(() => { api<Stats>('/admin/stats').then(setStats).catch(() => {}); }, []);
  useEffect(() => {
    if (tab === 'users') void loadUsers();
    if (tab === 'subs') void loadSubs();
    if (tab === 'payments') void loadPays();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, payFilter]);

  const months = stats ? Object.values(stats.revenueByMonth.filter((r) => r.currency === 'usd').reduce<Record<string, { month: string; usd: number }>>((a, r) => { a[r.month] = { month: r.month, usd: r.net / 100 }; return a; }, {})) : [];

  return (
    <div className="page">
      <PageHeader icon={<Shield />} title={tr('Admin dashboard', 'لوحة الإدارة')} actions={stats?.stripe.testMode ? <Badge tone="warn">Stripe TEST MODE</Badge> : undefined} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'overview', label: tr('Overview', 'نظرة عامة'), icon: <Activity size={15} /> },
        { id: 'users', label: tr('Users', 'المستخدمون'), icon: <Users size={15} /> },
        { id: 'subs', label: tr('Subscriptions', 'الاشتراكات'), icon: <CreditCard size={15} /> },
        { id: 'payments', label: tr('Payments & refunds', 'المدفوعات والاسترداد'), icon: <DollarSign size={15} /> },
      ]} />

      {tab === 'overview' && stats && (
        <>
          <div className="grid-4">
            <div className="card stat"><span className="muted small">{tr('Users', 'المستخدمون')}</span><strong>{stats.users}</strong><span className="xsmall muted">+{stats.newUsers30} {tr('in 30 days', 'خلال 30 يوماً')}</span></div>
            <div className="card stat"><span className="muted small">{tr('Active subscriptions', 'الاشتراكات الفعالة')}</span><strong>{stats.activeSubscriptions.total}</strong><span className="xsmall muted">{stats.activeSubscriptions.monthly} {tr('monthly', 'شهري')} · {stats.activeSubscriptions.yearly} {tr('annual', 'سنوي')}</span></div>
            <div className="card stat"><span className="muted small">MRR</span><strong>{money(Math.round(stats.mrrUsd * 100))}</strong><span className="xsmall muted">{tr('Annual plans spread over 12 months', 'الاشتراكات السنوية موزعة على 12 شهراً')}</span></div>
            <div className="card stat"><span className="muted small">{tr('Failed payments (30d)', 'مدفوعات فاشلة (30 يوماً)')}</span><strong className={stats.failedPayments30 ? 'text-danger' : ''}>{stats.failedPayments30}</strong></div>
          </div>
          <div className="grid-2">
            <Card title={tr('Net revenue by month (USD)', 'صافي الإيرادات شهرياً (دولار)')}>
              <div style={{ height: 260 }}>
                <ResponsiveContainer><BarChart data={months}><CartesianGrid strokeDasharray="3 3" stroke="var(--border)" /><XAxis dataKey="month" stroke="var(--muted)" /><YAxis stroke="var(--muted)" /><Tooltip /><Bar dataKey="usd" fill="#8b5cf6" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer>
              </div>
            </Card>
            <Card title={tr('Revenue totals', 'إجمالي الإيرادات')}>
              {stats.revenue.length === 0 ? <p className="muted">{tr('No payments yet', 'لا توجد مدفوعات')}</p> : stats.revenue.map((r) => (
                <div key={r.currency} className="row between small list-item"><span>{r.currency.toUpperCase()} · {r.n} {tr('payments', 'دفعة')}</span><span><strong>{money(r.net, r.currency)}</strong> {r.refunded > 0 && <span className="muted xsmall">({tr('refunded', 'مسترد')} {money(r.refunded, r.currency)})</span>}</span></div>
              ))}
              <h4 className="top-gap">{tr('AI operations (30 days)', 'عمليات الذكاء الاصطناعي (30 يوماً)')}</h4>
              {stats.opsLast30.map((o) => <div key={o.tool} className="row between small"><span>{o.tool}</span><strong>{o.n}</strong></div>)}
            </Card>
          </div>
        </>
      )}

      {tab === 'users' && (
        <Card>
          <form className="row gap-s" onSubmit={(e) => { e.preventDefault(); void loadUsers(); }}>
            <input className="grow" placeholder={tr('Search by email or name', 'ابحث بالبريد أو الاسم')} value={q} onChange={(e) => setQ(e.target.value)} />
            <Button type="submit" variant="secondary" icon={<Search size={16} />}>{tr('Search', 'بحث')}</Button>
          </form>
          <div className="table-wrap top-gap">
            <table>
              <thead><tr><th>{tr('User', 'المستخدم')}</th><th>{tr('Role', 'الدور')}</th><th>{tr('Plan', 'الخطة')}</th><th>{tr('Projects', 'المشاريع')}</th><th>{tr('Joined', 'انضم')}</th><th /></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className={u.disabled ? 'dim' : ''}>
                    <td><strong>{u.name}</strong><div className="xsmall muted" dir="ltr">{u.email}</div></td>
                    <td>
                      <select value={u.role} onChange={async (e) => { await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { role: e.target.value } }); void loadUsers(); }}>
                        <option value="user">user</option><option value="admin">admin</option>
                      </select>
                    </td>
                    <td>{u.sub_status ? <Badge tone={tone(u.sub_status)}>{u.sub_plan} · {u.sub_status}</Badge> : <span className="muted small">free</span>}</td>
                    <td>{u.projects}</td>
                    <td className="small">{fmtDate(u.created_at)}</td>
                    <td className="row gap-xs">
                      <button className="icon-btn" title={tr('Reset free quota', 'إعادة تعيين الحصة')} onClick={async () => { await api(`/admin/users/${u.id}/reset-quota`, { method: 'POST' }); toast('success', tr('Quota reset', 'تمت إعادة التعيين')); }}><RotateCcw size={14} /></button>
                      <button className="icon-btn" title={u.disabled ? tr('Enable', 'تفعيل') : tr('Disable', 'تعطيل')} onClick={async () => { await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { disabled: !u.disabled } }); void loadUsers(); }}><Ban size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'subs' && (
        <Card>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{tr('Customer', 'العميل')}</th><th>{tr('Plan', 'الخطة')}</th><th>{tr('Status', 'الحالة')}</th><th>{tr('Period end', 'نهاية الفترة')}</th><th /></tr></thead>
              <tbody>
                {subs.map((s) => (
                  <tr key={s.id}>
                    <td dir="ltr" className="small">{s.email}<div className="mono xsmall muted">{s.id}</div></td>
                    <td>{s.plan}</td>
                    <td><Badge tone={tone(s.status)}>{s.status}</Badge>{s.cancel_at_period_end ? <div className="xsmall muted">{tr('cancels at period end', 'يُلغى بنهاية الفترة')}</div> : null}</td>
                    <td className="small">{s.current_period_end ? fmtDate(s.current_period_end) : '—'}</td>
                    <td className="row gap-xs">
                      <button className="icon-btn" title={tr('Sync from Stripe', 'مزامنة من Stripe')} onClick={async () => { await api(`/admin/subscriptions/${s.id}/sync`, { method: 'POST' }); void loadSubs(); }}><RefreshCw size={14} /></button>
                      {['active', 'trialing', 'past_due'].includes(s.status) && (
                        <button className="icon-btn" title={tr('Cancel', 'إلغاء')} onClick={async () => {
                          const now = confirm(tr('OK = cancel immediately. Cancel = cancel at period end.', 'موافق = إلغاء فوري. إلغاء = الإلغاء بنهاية الفترة.'));
                          await api(`/admin/subscriptions/${s.id}/cancel`, { body: { immediately: now } });
                          void loadSubs();
                        }}><Ban size={14} /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {tab === 'payments' && (
        <Card actions={
          <select value={payFilter} onChange={(e) => setPayFilter(e.target.value)}>
            <option value="">{tr('All statuses', 'كل الحالات')}</option>
            <option value="pending">Pending</option><option value="paid">Paid</option><option value="failed">Failed</option><option value="refunded">Refunded</option>
          </select>
        } title={tr('Payments', 'المدفوعات')}>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{tr('Date', 'التاريخ')}</th><th>{tr('Customer', 'العميل')}</th><th>{tr('Amount', 'المبلغ')}</th><th>{tr('Status', 'الحالة')}</th><th /></tr></thead>
              <tbody>
                {pays.map((p) => (
                  <tr key={p.id}>
                    <td className="small">{fmtDate(p.created_at)}</td>
                    <td dir="ltr" className="small">{p.email ?? '—'}</td>
                    <td>{money(p.amount, p.currency)}{p.amount_refunded > 0 && <div className="xsmall muted">-{money(p.amount_refunded, p.currency)}</div>}</td>
                    <td><Badge tone={tone(p.status)}>{p.status}</Badge>{p.failure_message && <div className="xsmall text-danger"><AlertTriangle size={11} /> {p.failure_message}</div>}</td>
                    <td className="row gap-xs">
                      {p.status === 'paid' && (
                        <Button size="sm" variant="secondary" icon={<Undo2 size={14} />} onClick={async () => {
                          const v = prompt(tr(`Refund amount in ${p.currency.toUpperCase()} (empty = full remaining amount)`, `مبلغ الاسترداد بـ ${p.currency.toUpperCase()} (فارغ = كامل المبلغ المتبقي)`), '');
                          if (v === null) return;
                          const amount = v.trim() ? Math.round(Number(v) * 100) : undefined;
                          if (amount !== undefined && (!Number.isFinite(amount) || amount <= 0)) { toast('error', tr('Invalid amount', 'مبلغ غير صالح')); return; }
                          await api(`/admin/payments/${p.id}/refund`, { body: { amount } });
                          toast('success', tr('Refund issued', 'تم إصدار الاسترداد'));
                          void loadPays();
                        }}>{tr('Refund', 'استرداد')}</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
