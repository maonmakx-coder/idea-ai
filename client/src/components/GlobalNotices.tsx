import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Crown, Lock, Settings2, Timer } from 'lucide-react';
import { onApiError, type ApiError } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { useToast } from '../lib/toast';
import { formatCountdown, useUsage } from '../lib/usage';
import { Button, Modal } from './ui';

/** Translates API errors into user-facing UI: quota lock modal, configuration notices, upsells, toasts. */
export function GlobalNotices() {
  const { tr } = useI18n();
  const toast = useToast();
  const nav = useNavigate();
  const { msLeft, refresh } = useUsage();
  const [quota, setQuota] = useState<ApiError | null>(null);
  const [config, setConfig] = useState<ApiError | null>(null);
  const [premium, setPremium] = useState<ApiError | null>(null);

  useEffect(
    () =>
      onApiError((e) => {
        if (e.code === 'QUOTA_EXCEEDED') {
          setQuota(e);
          void refresh();
        } else if (e.code === 'NOT_CONFIGURED') setConfig(e);
        else if (e.code === 'PREMIUM_REQUIRED') setPremium(e);
        else if (e.status === 401 && e.code === 'UNAUTHENTICATED') nav('/login');
        else toast('error', e.message);
      }),
    [toast, nav, refresh],
  );

  return (
    <>
      <Modal open={Boolean(quota)} onClose={() => setQuota(null)} title={<span className="row gap-s"><Lock size={18} />{tr('Free operations used', 'تم استخدام العمليات المجانية')}</span>}>
        <p className="lead">
          {quota?.details.plan === 'premium'
            ? quota.message
            : tr(
                'You have used all 5 free AI operations. Your free access will be restored in 12 hours. Subscribe to IDEA AI for premium access.',
                'لقد استخدمت جميع عمليات الذكاء الاصطناعي المجانية الخمس. سيتم استعادة وصولك المجاني خلال 12 ساعة. اشترك في IDEA AI للحصول على وصول بريميوم.',
              )}
        </p>
        {msLeft !== null && msLeft > 0 && (
          <div className="countdown">
            <Timer size={20} />
            <span className="mono">{formatCountdown(msLeft)}</span>
            <span className="muted small">{tr('until your free operations are restored', 'حتى استعادة عملياتك المجانية')}</span>
          </div>
        )}
        <div className="row gap-s end">
          <Button variant="secondary" onClick={() => setQuota(null)}>{tr('Close', 'إغلاق')}</Button>
          <Button icon={<Crown size={16} />} onClick={() => { setQuota(null); nav('/pricing'); }}>{tr('Subscribe now', 'اشترك الآن')}</Button>
        </div>
      </Modal>

      <Modal open={Boolean(config)} onClose={() => setConfig(null)} title={<span className="row gap-s"><Settings2 size={18} />{tr('Service not configured', 'الخدمة غير مهيأة')}</span>}>
        <p>{tr('This feature needs a server configuration before it can work. No result was generated and no operation was counted.', 'هذه الميزة تحتاج إلى إعداد على الخادم قبل أن تعمل. لم يتم إنشاء أي نتيجة ولم تُحتسب أي عملية.')}</p>
        <div className="notice notice-warn" dir="ltr">
          <strong>{String(config?.details.feature ?? '')}</strong>
          <div>{String(config?.details.requirement ?? config?.message ?? '')}</div>
        </div>
        <p className="muted small">{tr('Administrators: see .env.example and README for setup.', 'للمسؤولين: راجع ملف ‎.env.example‎ وملف README للإعداد.')}</p>
        <div className="row end"><Button onClick={() => setConfig(null)}>{tr('OK', 'حسناً')}</Button></div>
      </Modal>

      <Modal open={Boolean(premium)} onClose={() => setPremium(null)} title={<span className="row gap-s"><Crown size={18} className="text-gold" />{tr('Premium feature', 'ميزة بريميوم')}</span>}>
        <p>{premium?.message}</p>
        <div className="row gap-s end">
          <Button variant="secondary" onClick={() => setPremium(null)}>{tr('Not now', 'ليس الآن')}</Button>
          <Button icon={<Crown size={16} />} onClick={() => { setPremium(null); nav('/pricing'); }}>{tr('View plans', 'عرض الخطط')}</Button>
        </div>
      </Modal>
    </>
  );
}
