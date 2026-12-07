import { Link } from 'react-router-dom';
import { useI18n } from '../lib/i18n';

export default function NotFound() {
  const { tr } = useI18n();
  return (
    <div className="center-screen">
      <div className="stack center-text">
        <h1 className="gradient-text" style={{ fontSize: 72, margin: 0 }}>404</h1>
        <p>{tr('This page does not exist.', 'هذه الصفحة غير موجودة.')}</p>
        <Link className="btn btn-primary" to="/">{tr('Go home', 'العودة للرئيسية')}</Link>
      </div>
    </div>
  );
}
