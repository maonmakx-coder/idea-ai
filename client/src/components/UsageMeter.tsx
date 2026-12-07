import { Link } from 'react-router-dom';
import { Crown, Timer, Zap } from 'lucide-react';
import { formatCountdown, useUsage } from '../lib/usage';
import { useI18n } from '../lib/i18n';

export function UsageMeter({ compact }: { compact?: boolean }) {
  const { usage, msLeft } = useUsage();
  const { tr, fmtNum } = useI18n();
  if (!usage) return null;
  const pct = Math.min(100, (usage.used / usage.limit) * 100);
  const locked = usage.remaining <= 0;
  return (
    <div className={`usage-meter ${locked ? 'locked' : ''} ${compact ? 'compact' : ''}`}>
      <div className="row between">
        <span className="row gap-s">
          {usage.plan === 'premium' ? <Crown size={14} className="text-gold" /> : <Zap size={14} />}
          <strong>
            {usage.plan === 'premium' ? tr('Premium', 'بريميوم') : tr('Free plan', 'الخطة المجانية')}
          </strong>
        </span>
        <span className="mono">
          {fmtNum(usage.remaining)} / {fmtNum(usage.limit)}
        </span>
      </div>
      <div className="meter">
        <div className="meter-fill" style={{ width: `${100 - pct}%` }} />
      </div>
      <div className="row between small muted">
        <span>{tr('AI operations left', 'عمليات ذكاء اصطناعي متبقية')}</span>
        {msLeft !== null && msLeft > 0 && (
          <span className="row gap-xs mono" title={tr('Time until your operations reset', 'الوقت المتبقي لاستعادة العمليات')}>
            <Timer size={12} />
            {formatCountdown(msLeft)}
          </span>
        )}
      </div>
      {usage.plan === 'free' && !compact && (
        <Link to="/pricing" className="btn btn-primary btn-sm full">
          <Crown size={14} />
          <span>{tr('Upgrade to Premium', 'الترقية إلى بريميوم')}</span>
        </Link>
      )}
    </div>
  );
}
