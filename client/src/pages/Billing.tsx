import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CreditCard, ExternalLink, FileDown, Crown, XCircle, RotateCcw, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useUsage } from '../lib/usage';
import { Badge, Button, Card, Empty, PageHeader } from '../components/ui';

interface Payment { id: string; status: 'pending' | 'paid' | 'failed' | 'refunded'; amount: number; currency: string; amount_refunded: number; tax: number; hosted_invoice_url: string | null; invoice_pdf: string | null; receipt_number: string | null; billing_reason: string | null; failure_message: string | null; created_at: number }
interface Sub { id: string; status: string; plan: string; current_period_end: number | null; cancel_at_period_end: number }

export default function Billing() {
  const { tr, fmtDate, lang } = useI18n();
  const toast = useToast();
  const { refresh } = useUsage();
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<{ payments: Payment[]; subscription: Sub | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const load = () => api<{ payments: Payment[]; subscription: Sub | null }>('/billing/history').then(setData).catch(() => {});
  useEffect(() => {
    const sid = params.get('session_id');
    if (params.get('checkout') === 'success' && sid) {
      setVerifying(true);
      // Activation is confirmed server-side with Stripe; retry briefly while the payment settles.
      let tries = 0;
      const check = async () => {
        const r = await api<{ active: boolean; paymentStatus: string }>(`/billing/checkout/verify?session_id=${encodeURIComponent(sid)}`).catch(() => null);
        if (r?.active) {
          toast('success', tr('Payment confirmed — premium is active!', 'تم تأكيد الدفع — تم تفعيل بريميوم!'));
          setVerifying(false);
          setParams({}, { replace: true });
          void load();
          void refresh();
        } else if (++tries < 10) setTimeout(check, 2500);
        else {
          setVerifying(false);
          toast('info', tr('Payment is still processing. Your plan activates automatically once Stripe confirms it.', 'الدفع قيد المعالجة. سيتم تفعيل خطتك تلقائياً بعد تأكيد Stripe.'));
          setParams({}, { replace: true });
        }
      };
      void check();
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const money = (minor: number, cur: string) => new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', { style: 'currency', currency: cur.toUpperCase() }).format(minor / 100);
  const statusTone = { paid: 'success', pending: 'warn', failed: 'danger', refunded: 'default' } as const;
  const statusLabel = (s: Payment['status']) => ({ paid: tr('Paid', 'مدفوع'), pending: tr('Pending', 'معلق'), failed: tr('Failed', 'فشل'), refunded: tr('Refunded', 'مسترد') })[s];
  const sub = data?.subscription;
  const active = sub && ['active', 'trialing'].includes(sub.status) && (!sub.current_period_end || sub.current_period_end > Date.now());

  const action = async (kind: 'cancel' | 'resume' | 'portal') => {
    setBusy(kind);
    try {
      if (kind === 'portal') {
        const r = await api<{ url: string }>('/billing/portal', { method: 'POST' });
        window.location.assign(r.url);
        return;
      }
      if (kind === 'cancel' && !confirm(tr('Cancel your subscription? You keep premium until the end of the current period.', 'إلغاء اشتراكك؟ سيبقى بريميوم فعالاً حتى نهاية الفترة الحالية.'))) return;
      await api(`/billing/${kind}`, { method: 'POST' });
      toast('success', kind === 'cancel' ? tr('Subscription will end at period end', 'سينتهي الاشتراك في نهاية الفترة') : tr('Subscription resumed', 'تم استئناف الاشتراك'));
      void load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page">
      <PageHeader icon={<CreditCard />} title={tr('Billing', 'الفوترة')} subtitle={tr('Manage your subscription, payment methods and invoices.', 'إدارة اشتراكك وطرق الدفع والفواتير.')} />
      {verifying && <div className="notice notice-info row gap-s"><Loader2 className="spin" size={16} />{tr('Confirming your payment with Stripe…', 'جارٍ تأكيد الدفع مع Stripe…')}</div>}
      <Card title={tr('Subscription', 'الاشتراك')}>
        {!data ? <div className="skeleton" style={{ height: 80 }} /> : active && sub ? (
          <div className="stack">
            <div className="row gap-s wrap">
              <Crown className="text-gold" size={20} />
              <strong>{sub.plan === 'yearly' ? tr('Annual plan — $125/year', 'الخطة السنوية — 125$ سنوياً') : tr('Monthly plan — $10/month', 'الخطة الشهرية — 10$ شهرياً')}</strong>
              <Badge tone={sub.cancel_at_period_end ? 'warn' : 'success'}>{sub.cancel_at_period_end ? tr('Cancels at period end', 'يُلغى بنهاية الفترة') : tr('Active', 'فعال')}</Badge>
            </div>
            {sub.current_period_end && <p className="small">{sub.cancel_at_period_end ? tr('Access ends on', 'ينتهي الوصول في') : tr('Renews on', 'يتجدد في')}: <strong>{fmtDate(sub.current_period_end)}</strong></p>}
            <div className="row gap-s wrap">
              <Button variant="secondary" icon={<ExternalLink size={16} />} loading={busy === 'portal'} onClick={() => action('portal')}>{tr('Manage payment methods & invoices', 'إدارة طرق الدفع والفواتير')}</Button>
              {sub.cancel_at_period_end
                ? <Button icon={<RotateCcw size={16} />} loading={busy === 'resume'} onClick={() => action('resume')}>{tr('Resume subscription', 'استئناف الاشتراك')}</Button>
                : <Button variant="danger" icon={<XCircle size={16} />} loading={busy === 'cancel'} onClick={() => action('cancel')}>{tr('Cancel subscription', 'إلغاء الاشتراك')}</Button>}
            </div>
          </div>
        ) : (
          <div className="stack">
            <p>{tr('You are on the free plan (5 AI operations every 12 hours).', 'أنت على الخطة المجانية (5 عمليات كل 12 ساعة).')}</p>
            {sub && <p className="muted small">{tr('Previous subscription status', 'حالة الاشتراك السابق')}: {sub.status}</p>}
            <Link to="/pricing" className="btn btn-primary"><Crown size={16} /><span>{tr('See plans', 'عرض الخطط')}</span></Link>
          </div>
        )}
      </Card>
      <Card title={tr('Billing history', 'سجل الفواتير')}>
        {!data ? null : data.payments.length === 0 ? <Empty title={tr('No payments yet', 'لا توجد مدفوعات')} /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{tr('Date', 'التاريخ')}</th><th>{tr('Invoice', 'الفاتورة')}</th><th>{tr('Amount', 'المبلغ')}</th><th>{tr('Status', 'الحالة')}</th><th /></tr></thead>
              <tbody>
                {data.payments.map((p) => (
                  <tr key={p.id}>
                    <td>{fmtDate(p.created_at)}</td>
                    <td className="mono small">{p.receipt_number ?? p.id.slice(0, 14)}</td>
                    <td>{money(p.amount, p.currency)}{p.tax > 0 && <span className="muted xsmall"> ({tr('incl. tax', 'شامل الضريبة')} {money(p.tax, p.currency)})</span>}{p.amount_refunded > 0 && <div className="xsmall">{tr('Refunded', 'مسترد')}: {money(p.amount_refunded, p.currency)}</div>}</td>
                    <td><Badge tone={statusTone[p.status]}>{statusLabel(p.status)}</Badge>{p.failure_message && <div className="xsmall text-danger">{p.failure_message}</div>}</td>
                    <td className="row gap-xs">
                      {p.hosted_invoice_url && <a className="icon-btn" href={p.hosted_invoice_url} target="_blank" rel="noreferrer" title={tr('Receipt', 'الإيصال')}><ExternalLink size={14} /></a>}
                      {p.invoice_pdf && <a className="icon-btn" href={p.invoice_pdf} target="_blank" rel="noreferrer" title="PDF"><FileDown size={14} /></a>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
