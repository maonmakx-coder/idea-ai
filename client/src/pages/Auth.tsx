import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth, type User } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { googleConfigured, googleIdToken } from '../lib/firebase';
import { Logo } from '../components/Brand';
import { Button, Field } from '../components/ui';

export default function Auth({ mode }: { mode: 'login' | 'register' }) {
  const { user, setUser } = useAuth();
  const { tr, lang } = useI18n();
  const toast = useToast();
  const nav = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [gBusy, setGBusy] = useState(false);
  if (user) return <Navigate to="/dashboard" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ user: User }>(`/auth/${mode}`, { body: mode === 'register' ? { ...form, locale: lang } : { email: form.email, password: form.password } });
      setUser(r.user);
      toast('success', mode === 'register' ? tr('Welcome to IDEA AI!', 'مرحباً بك في IDEA AI!') : tr('Signed in', 'تم تسجيل الدخول'));
      nav('/dashboard');
    } catch {
      /* global toast */
    } finally {
      setBusy(false);
    }
  };
  const google = async () => {
    setGBusy(true);
    try {
      const idToken = await googleIdToken();
      const r = await api<{ user: User }>('/auth/google', { body: { idToken } });
      setUser(r.user);
      nav('/dashboard');
    } catch (e) {
      if ((e as { code?: string }).code?.startsWith?.('auth/')) toast('error', tr('Google sign-in was cancelled or failed', 'تم إلغاء تسجيل الدخول عبر Google أو فشل'));
    } finally {
      setGBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card card">
        <Link to="/"><Logo size={40} /></Link>
        <h2>{mode === 'login' ? tr('Welcome back', 'مرحباً بعودتك') : tr('Create your account', 'أنشئ حسابك')}</h2>
        <p className="muted">{mode === 'register' ? tr('Get 5 free AI operations every 12 hours.', 'احصل على 5 عمليات ذكاء اصطناعي مجانية كل 12 ساعة.') : tr('Sign in to continue your projects.', 'سجّل الدخول لمتابعة مشاريعك.')}</p>
        <Button variant="secondary" className="full" onClick={google} loading={gBusy} disabled={!googleConfigured} title={googleConfigured ? '' : tr('Google sign-in is not configured on this server', 'تسجيل الدخول عبر Google غير مهيأ على هذا الخادم')}
          icon={<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>}>
          {tr('Continue with Google', 'المتابعة باستخدام Google')}
        </Button>
        {!googleConfigured && <p className="xsmall muted">{tr('Google sign-in requires Firebase configuration.', 'تسجيل الدخول عبر Google يتطلب إعداد Firebase.')}</p>}
        <div className="divider"><span>{tr('or', 'أو')}</span></div>
        <form onSubmit={submit} className="stack">
          {mode === 'register' && (
            <Field label={tr('Full name', 'الاسم الكامل')}>
              <input required minLength={2} maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" />
            </Field>
          )}
          <Field label={tr('Email', 'البريد الإلكتروني')}>
            <input required type="email" dir="ltr" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" />
          </Field>
          <Field label={tr('Password', 'كلمة المرور')} hint={mode === 'register' ? tr('At least 8 characters', '8 أحرف على الأقل') : undefined}>
            <input required type="password" dir="ltr" minLength={mode === 'register' ? 8 : 1} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} />
          </Field>
          <Button type="submit" loading={busy} className="full">{mode === 'login' ? tr('Sign in', 'تسجيل الدخول') : tr('Create account', 'إنشاء الحساب')}</Button>
        </form>
        <p className="small center-text">
          {mode === 'login' ? (
            <>{tr("Don't have an account?", 'ليس لديك حساب؟')} <Link to="/register">{tr('Sign up', 'سجّل الآن')}</Link></>
          ) : (
            <>{tr('Already have an account?', 'لديك حساب بالفعل؟')} <Link to="/login">{tr('Sign in', 'تسجيل الدخول')}</Link></>
          )}
        </p>
      </div>
    </div>
  );
}
