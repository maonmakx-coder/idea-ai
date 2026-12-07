import { useEffect, useState } from 'react';
import { Settings as Cog, Save, KeyRound, Activity } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth, type User } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { useToast } from '../lib/toast';
import { UsageMeter } from '../components/UsageMeter';
import { Badge, Button, Card, Field, PageHeader } from '../components/ui';

export default function Settings() {
  const { user, setUser } = useAuth();
  const { tr, lang, setLang, fmtDate } = useI18n();
  const { theme, toggle } = useTheme();
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [pw, setPw] = useState({ current: '', next: '' });
  const [ops, setOps] = useState<{ id: string; tool: string; action: string; status: string; created_at: number }[]>([]);
  const [status, setStatus] = useState<Record<string, Record<string, unknown>> | null>(null);
  useEffect(() => {
    api<{ operations: typeof ops }>('/account/usage/history').then((r) => setOps(r.operations)).catch(() => {});
    api<typeof status>('/status').then(setStatus).catch(() => {});
  }, []);
  return (
    <div className="page">
      <PageHeader icon={<Cog />} title={tr('Profile & settings', 'الملف الشخصي والإعدادات')} />
      <div className="grid-2">
        <Card title={tr('Profile', 'الملف الشخصي')}>
          <div className="stack">
            <Field label={tr('Name', 'الاسم')}><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label={tr('Email', 'البريد')}><input value={user?.email ?? ''} disabled dir="ltr" /></Field>
            <Button icon={<Save size={16} />} onClick={async () => { const r = await api<{ user: User }>('/auth/me', { method: 'PATCH', body: { name, locale: lang } }); setUser(r.user); toast('success', tr('Saved', 'تم الحفظ')); }}>{tr('Save', 'حفظ')}</Button>
          </div>
        </Card>
        <Card title={tr('Preferences', 'التفضيلات')}>
          <div className="stack">
            <Field label={tr('Language', 'اللغة')}>
              <select value={lang} onChange={(e) => { setLang(e.target.value as 'ar' | 'en'); void api('/auth/me', { method: 'PATCH', body: { locale: e.target.value }, silent: true }); }}>
                <option value="ar">العربية (RTL)</option><option value="en">English (LTR)</option>
              </select>
            </Field>
            <Field label={tr('Theme', 'المظهر')}><Button variant="secondary" onClick={toggle}>{theme === 'dark' ? tr('Dark — switch to light', 'داكن — التبديل إلى فاتح') : tr('Light — switch to dark', 'فاتح — التبديل إلى داكن')}</Button></Field>
          </div>
        </Card>
        <Card title={<span className="row gap-s"><KeyRound size={16} />{tr('Password', 'كلمة المرور')}</span>}>
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); await api('/auth/change-password', { body: pw }); setPw({ current: '', next: '' }); toast('success', tr('Password updated; other devices signed out', 'تم تحديث كلمة المرور وتسجيل الخروج من الأجهزة الأخرى')); }}>
            <Field label={tr('Current password', 'كلمة المرور الحالية')}><input type="password" dir="ltr" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} autoComplete="current-password" /></Field>
            <Field label={tr('New password', 'كلمة المرور الجديدة')}><input type="password" dir="ltr" minLength={8} required value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} autoComplete="new-password" /></Field>
            <Button type="submit">{tr('Update password', 'تحديث كلمة المرور')}</Button>
          </form>
        </Card>
        <Card title={<span className="row gap-s"><Activity size={16} />{tr('Usage', 'الاستخدام')}</span>}>
          <UsageMeter />
          <div className="list top-gap">
            {ops.slice(0, 12).map((o) => (
              <div key={o.id} className="list-item small">
                <span className="grow">{o.tool} · {o.action}</span>
                <Badge tone={o.status === 'completed' ? 'success' : o.status === 'pending' ? 'warn' : 'default'}>{o.status}</Badge>
                <span className="muted xsmall">{fmtDate(o.created_at)}</span>
              </div>
            ))}
          </div>
          <p className="muted xsmall">{tr('Only completed operations are counted. Failed or cancelled requests are free.', 'تُحتسب العمليات المكتملة فقط. الطلبات الفاشلة أو الملغاة مجانية.')}</p>
        </Card>
        {status && (
          <Card title={tr('Platform services', 'خدمات المنصة')}>
            <div className="status-grid small">
              {[
                [tr('Text & code AI', 'ذكاء النصوص والكود'), status.ai.text],
                [tr('Image AI', 'ذكاء الصور'), status.ai.images],
                [tr('Speech AI', 'ذكاء الصوت'), status.ai.audio],
                [tr('Background removal', 'إزالة الخلفية'), status.ai.removeBg],
                [tr('Video generation', 'توليد الفيديو'), status.ai.video],
                [tr('Video processing', 'معالجة الفيديو'), status.tools.ffmpeg],
                [tr('Payments', 'المدفوعات'), status.payments.enabled],
                [tr('Google sign-in', 'الدخول عبر Google'), status.auth.google],
              ].map(([k, v]) => <div key={String(k)} className="row between"><span>{String(k)}</span><Badge tone={v ? 'success' : 'default'}>{v ? tr('Available', 'متاح') : tr('Not configured', 'غير مهيأ')}</Badge></div>)}
            </div>
          </Card>
        )}
      </div>
      <p className="muted xsmall">{tr('Member since', 'عضو منذ')} {user && fmtDate(user.createdAt)}</p>
    </div>
  );
}
