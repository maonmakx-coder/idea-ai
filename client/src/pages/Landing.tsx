import { Link, Navigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Code2, FileSpreadsheet, Globe, Languages, Monitor, Moon, Palette, Sparkles, Sun, Video, Check } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { Logo } from '../components/Brand';

export default function Landing() {
  const { user } = useAuth();
  const { tr, lang, setLang, dir } = useI18n();
  const { theme, toggle } = useTheme();
  if (user) return <Navigate to="/dashboard" replace />;
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const tools = [
    { icon: <Globe />, t: tr('AI Website Builder', 'منشئ المواقع بالذكاء الاصطناعي'), d: tr('Full websites, landing pages and stores with live preview, visual editing, ZIP, GitHub and publishing.', 'مواقع كاملة وصفحات هبوط ومتاجر مع معاينة مباشرة وتحرير مرئي وتنزيل ZIP، والتصدير إلى GitHub، والنشر.') },
    { icon: <Palette />, t: tr('Graphic Design Studio', 'استوديو التصميم'), d: tr('Images, logos, brand identity, ads, posts, banners, cards and photo editing.', 'صور وشعارات وهوية بصرية وإعلانات ومنشورات وبنرات وبطاقات وتحرير صور.') },
    { icon: <Video />, t: tr('Video Studio', 'استوديو الفيديو'), d: tr('Trim, merge, resize, subtitles in Arabic & English, voice-over, music and shorts.', 'قص ودمج وتغيير المقاس وترجمة عربية وإنجليزية وتعليق صوتي وموسيقى ومقاطع قصيرة.') },
    { icon: <FileSpreadsheet />, t: tr('Office AI', 'مساعد الأوفيس'), d: tr('Word, Excel, PowerPoint, reports, CVs, summaries, data analysis and conversion.', 'وورد وإكسل وباوربوينت وتقارير وسير ذاتية وتلخيص وتحليل بيانات وتحويل ملفات.') },
    { icon: <Monitor />, t: tr('Windows Apps', 'تطبيقات ويندوز'), d: tr('C#/.NET, Python and Electron desktop apps with full source and .exe build pipelines.', 'تطبيقات سطح مكتب C#/.NET وبايثون وElectron مع الكود الكامل وخطوات بناء exe.') },
    { icon: <Code2 />, t: tr('Code Workspace', 'مساحة البرمجة'), d: tr('Generate, explain and fix code with an editor, file manager and live preview.', 'توليد وشرح وإصلاح الكود مع محرر ومدير ملفات ومعاينة مباشرة.') },
  ];
  return (
    <div className="landing">
      <header className="landing-nav">
        <Logo />
        <div className="row gap-s">
          <button className="icon-btn" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}><Languages size={18} /><span className="small">{lang === 'ar' ? 'EN' : 'ع'}</span></button>
          <button className="icon-btn" onClick={toggle}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
          <Link to="/login" className="btn btn-ghost">{tr('Sign in', 'تسجيل الدخول')}</Link>
          <Link to="/register" className="btn btn-primary">{tr('Start free', 'ابدأ مجاناً')}</Link>
        </div>
      </header>
      <section className="hero">
        <div className="hero-glow" />
        <span className="pill"><Sparkles size={14} /> {tr('One unified AI workspace', 'مساحة عمل ذكاء اصطناعي موحدة')}</span>
        <h1>{tr('Turn every idea into reality with', 'حوّل كل فكرة إلى واقع مع')} <span className="grad-text">IDEA AI</span></h1>
        <p className="lead">{tr('Build websites, design graphics, edit videos, create Office documents, develop Windows apps and write code — in Arabic and English.', 'ابنِ المواقع، صمّم الجرافيك، حرّر الفيديو، أنشئ مستندات الأوفيس، طوّر تطبيقات ويندوز واكتب الكود — بالعربية والإنجليزية.')}</p>
        <div className="row gap-s center wrap">
          <Link to="/register" className="btn btn-primary btn-lg">{tr('Create free account', 'أنشئ حساباً مجانياً')}<Arrow size={18} /></Link>
          <a href="#pricing" className="btn btn-secondary btn-lg">{tr('View pricing', 'عرض الأسعار')}</a>
        </div>
        <p className="muted small">{tr('5 free AI operations every 12 hours. No card required.', '5 عمليات ذكاء اصطناعي مجانية كل 12 ساعة. لا حاجة لبطاقة.')}</p>
      </section>
      <section className="grid-3 landing-tools">
        {tools.map((t) => (
          <div className="card tool-card" key={t.t}>
            <div className="tool-icon">{t.icon}</div>
            <h3>{t.t}</h3>
            <p className="muted">{t.d}</p>
          </div>
        ))}
      </section>
      <section id="pricing" className="landing-pricing">
        <h2>{tr('Simple pricing in USD', 'أسعار بسيطة بالدولار الأمريكي')}</h2>
        <div className="grid-3">
          <PlanCard title={tr('Free', 'مجاني')} price="$0" period="" items={[tr('5 AI operations / 12 hours', '5 عمليات / 12 ساعة'), tr('All tools', 'جميع الأدوات'), tr('Project storage', 'حفظ المشاريع')]} />
          <PlanCard highlight title={tr('Monthly', 'شهري')} price="$10" period={tr('/month', '/شهرياً')} items={[tr('Premium usage limits', 'حدود استخدام بريميوم'), tr('Publish websites', 'نشر المواقع'), tr('1080p+ video export', 'تصدير فيديو 1080p+')]} />
          <PlanCard title={tr('Annual', 'سنوي')} price="$125" period={tr('/year', '/سنوياً')} items={[tr('Everything in Monthly', 'كل مزايا الشهري'), tr('Billed once a year', 'دفعة واحدة سنوياً'), tr('Priority features', 'أولوية في المزايا')]} />
        </div>
      </section>
      <footer className="landing-foot muted small">© {new Date().getFullYear()} IDEA AI</footer>
    </div>
  );
}

function PlanCard({ title, price, period, items, highlight }: { title: string; price: string; period: string; items: string[]; highlight?: boolean }) {
  return (
    <div className={`card plan ${highlight ? 'plan-highlight' : ''}`}>
      <h3>{title}</h3>
      <div className="price"><span>{price}</span><small>{period}</small></div>
      <ul className="checks">{items.map((i) => <li key={i}><Check size={16} />{i}</li>)}</ul>
    </div>
  );
}
