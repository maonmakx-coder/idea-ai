import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Crown, CreditCard, Globe2, ShieldCheck, Info } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { useUsage } from '../lib/usage';
import { Badge, Button, Card, PageHeader } from '../components/ui';

interface Plans { currency: string; plans: { id: 'monthly' | 'yearly'; amount: number; interval: string }[]; stripeEnabled: boolean; testMode: boolean; automaticTax: boolean }
const CURRENCIES = ['USD', 'EUR', 'GBP', 'SAR', 'AED', 'EGP', 'KWD', 'QAR', 'BHD', 'OMR', 'JOD', 'MAD', 'TRY', 'INR', 'PKR', 'CAD', 'AUD', 'JPY'];

export default function Pricing() {
  const { tr, lang } = useI18n();
  const toast = useToast();
  const { usage } = useUsage();
  const [params] = useSearchParams();
  const [plans, setPlans] = useState<Plans | null>(null);
  const [rates, setRates] = useState<Record<string, number> | null>(null);
  const [cur, setCur] = useState('USD');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api<Plans>('/billing/plans').then(setPlans).catch(() => {});
    api<{ rates: Record<string, number> | null }>('/billing/fx', { silent: true }).then((r) => setRates(r.rates)).catch(() => {});
    if (params.get('checkout') === 'cancelled') toast('info', tr('Checkout cancelled — you were not charged.', 'تم إلغاء الدفع — لم يتم خصم أي مبلغ.'));
  }, [params, toast, tr]);

  const fmt = (usd: number) => new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', { style: 'currency', currency: 'USD' }).format(usd);
  const approx = useMemo(() => (usd: number) => {
    if (cur === 'USD' || !rates?.[cur]) return null;
    return new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-US', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(usd * rates[cur]);
  }, [cur, rates, lang]);

  const subscribe = async (plan: 'monthly' | 'yearly') => {
    setBusy(plan);
    try {
      const r = await api<{ url: string }>('/billing/checkout', { body: { plan } });
      window.location.assign(r.url);
    } catch {
      setBusy(null);
    }
  };

  const premium = usage?.plan === 'premium';
  const features = [
    tr('AI Website Builder', 'منشئ المواقع بالذكاء الاصطناعي'), tr('AI Graphic Design', 'التصميم الجرافيكي'), tr('AI Video Editing', 'تحرير الفيديو'),
    tr('Microsoft Office AI', 'مساعد الأوفيس'), tr('Windows App Development', 'تطوير تطبيقات ويندوز'), tr('HTML, CSS, JavaScript & Programming AI', 'البرمجة بالذكاء الاصطناعي'),
  ];
  const perks = [tr('Premium AI usage limits', 'حدود استخدام بريميوم'), tr('Publish websites to a live URL', 'نشر المواقع برابط مباشر'), tr('1080p, 1440p & 4K video export', 'تصدير فيديو 1080p و1440p و4K'), tr('Server .exe builds (when enabled)', 'بناء exe على الخادم (عند التفعيل)')];

  return (
    <div className="page">
      <PageHeader icon={<Crown />} title={tr('Subscription plans', 'خطط الاشتراك')} subtitle={tr('All prices in US dollars (USD). Cancel anytime.', 'جميع الأسعار بالدولار الأمريكي (USD). يمكنك الإلغاء في أي وقت.')} />
      {plans?.testMode && <div className="notice notice-warn"><strong>TEST MODE</strong> — {tr('Payments use Stripe test mode. Use card 4242 4242 4242 4242; no real charges.', 'المدفوعات في وضع الاختبار. استخدم البطاقة 4242 4242 4242 4242؛ لا يوجد خصم حقيقي.')}</div>}
      {plans && !plans.stripeEnabled && <div className="notice notice-warn">{tr('Payments are not configured on this server yet (STRIPE_SECRET_KEY). Subscriptions are unavailable.', 'المدفوعات غير مهيأة على هذا الخادم (STRIPE_SECRET_KEY). الاشتراكات غير متاحة حالياً.')}</div>}

      <div className="row gap-s wrap currency-row">
        <Globe2 size={16} />
        <span className="small">{tr('Show approximate price in', 'عرض السعر التقريبي بـ')}</span>
        <select value={cur} onChange={(e) => setCur(e.target.value)}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
        {cur !== 'USD' && !rates && <span className="muted xsmall">{tr('Exchange rates unavailable', 'أسعار الصرف غير متاحة')}</span>}
      </div>

      <div className="grid-3 pricing">
        <Card className="plan">
          <h3>{tr('Free', 'مجاني')}</h3>
          <div className="price"><span>{fmt(0)}</span></div>
          <ul className="checks"><li><Check size={16} />{tr('5 AI operations every 12 hours', '5 عمليات كل 12 ساعة')}</li>{features.map((f) => <li key={f}><Check size={16} />{f}</li>)}</ul>
          {!premium && <Badge>{tr('Current plan', 'خطتك الحالية')}</Badge>}
        </Card>
        {(plans?.plans ?? [{ id: 'monthly', amount: 10, interval: 'month' }, { id: 'yearly', amount: 125, interval: 'year' }]).map((p) => (
          <Card key={p.id} className={`plan ${p.id === 'monthly' ? 'plan-highlight' : ''}`}>
            <div className="row between"><h3>{p.id === 'monthly' ? tr('Monthly', 'شهري') : tr('Annual', 'سنوي')}</h3>{p.id === 'yearly' && <Badge tone="success">{tr('Best value', 'أفضل قيمة')}</Badge>}</div>
            <div className="price"><span>{fmt(p.amount)}</span><small>{p.interval === 'month' ? tr('/ month', '/ شهرياً') : tr('/ year', '/ سنوياً')}</small></div>
            {approx(p.amount) && <div className="muted small">≈ {approx(p.amount)}</div>}
            <p className="muted small">{p.interval === 'month' ? tr('Billed every month, renews automatically.', 'يُدفع شهرياً ويتجدد تلقائياً.') : tr('Billed once every year, renews automatically.', 'يُدفع مرة كل سنة ويتجدد تلقائياً.')}</p>
            <ul className="checks">{features.map((f) => <li key={f}><Check size={16} />{f}</li>)}{perks.map((f) => <li key={f}><Crown size={16} className="text-gold" />{f}</li>)}</ul>
            <Button className="full" icon={<CreditCard size={16} />} loading={busy === p.id} disabled={premium || !plans?.stripeEnabled} onClick={() => subscribe(p.id)}>
              {premium ? tr('Subscribed', 'مشترك') : tr('Subscribe Now', 'اشترك الآن')}
            </Button>
          </Card>
        ))}
      </div>

      <div className="grid-2">
        <Card title={<span className="row gap-s"><ShieldCheck size={16} />{tr('Secure global payments', 'مدفوعات عالمية آمنة')}</span>}>
          <ul className="small">
            <li>{tr('Payments are processed by Stripe Checkout. Card numbers and security codes never touch IDEA AI servers.', 'تتم معالجة المدفوعات عبر Stripe Checkout. أرقام البطاقات ورموز الأمان لا تصل إلى خوادم IDEA AI.')}</li>
            <li>{tr('Visa, Mastercard and other cards; Apple Pay and Google Pay appear automatically on supported devices and countries.', 'فيزا وماستركارد وبطاقات أخرى؛ يظهر Apple Pay و Google Pay تلقائياً على الأجهزة والدول المدعومة.')}</li>
            <li>{tr('Prices are set in USD. Where Stripe supports it for your country, checkout may show and charge the equivalent in your local currency; your bank may apply its own conversion otherwise.', 'الأسعار محددة بالدولار. حيث يدعم Stripe ذلك لبلدك قد تعرض صفحة الدفع المبلغ المعادل بعملتك المحلية؛ وإلا قد يطبق بنكك سعر التحويل الخاص به.')}</li>
            <li>{plans?.automaticTax ? tr('Applicable VAT / sales tax is calculated at checkout based on your billing address.', 'يتم احتساب ضريبة القيمة المضافة / ضريبة المبيعات عند الدفع حسب عنوان الفوترة.') : tr('Taxes: shown at checkout where applicable.', 'الضرائب: تظهر عند الدفع حسب الاقتضاء.')}</li>
            <li>{tr('Availability of payment methods depends on your country and Stripe support.', 'توفر طرق الدفع يعتمد على بلدك ودعم Stripe.')}</li>
          </ul>
          <p className="muted xsmall"><Info size={12} /> {tr('Displayed local-currency amounts are estimates for information only.', 'المبالغ المعروضة بالعملة المحلية تقديرية للعلم فقط.')}</p>
        </Card>
        <Card title={tr('Refund & cancellation policy', 'سياسة الاسترداد والإلغاء')}>
          <ul className="small">
            <li>{tr('Cancel anytime from Billing. You keep premium access until the end of the paid period; no further charges.', 'يمكنك الإلغاء في أي وقت من صفحة الفوترة. يبقى وصولك المميز حتى نهاية الفترة المدفوعة دون رسوم إضافية.')}</li>
            <li>{tr('Refund requests within 7 days of a charge are reviewed by our team; approved refunds return to the original payment method in 5–10 business days.', 'تتم مراجعة طلبات الاسترداد خلال 7 أيام من الدفع؛ تُعاد المبالغ المعتمدة إلى وسيلة الدفع الأصلية خلال 5–10 أيام عمل.')}</li>
            <li>{tr('If a payment fails, your account stays on the free plan and nothing is charged.', 'إذا فشل الدفع يبقى حسابك على الخطة المجانية ولا يتم خصم أي مبلغ.')}</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
