import type { ReactNode } from 'react';
import {
  Briefcase, Clapperboard, Code2, Eraser, FileSpreadsheet, FileText, FileType2, Film, Gem, Globe, ImagePlus, Monitor,
  Palette, PenLine, Presentation, Bot,
} from 'lucide-react';

export type ToolCategory = 'create' | 'office' | 'dev' | 'write';
export type ToolId =
  | 'website' | 'image' | 'design' | 'logo' | 'remove-bg' | 'video' | 'video-ai'
  | 'office' | 'word' | 'excel' | 'powerpoint' | 'pdf'
  | 'code' | 'dev-assistant' | 'windows' | 'writer';

export interface ToolDef {
  id: ToolId;
  to: string;
  icon: (size?: number) => ReactNode;
  color: string;
  grad: string;
  category: ToolCategory;
  name: [en: string, ar: string];
  /** Compact name for navigation. */
  short: [en: string, ar: string];
  tagline: [en: string, ar: string];
  features: [en: string, ar: string][];
  /** Search keywords for the command palette (both languages). */
  keywords: string;
  /** Which server capability the tool's AI actions need (from /api/status). */
  needs: ('text' | 'images' | 'audio' | 'removeBg' | 'video')[];
  /** Project type saved by this tool, if any. */
  projectType?: string;
}

const ic = (C: typeof Globe) => (size = 20) => <C size={size} />;

export const TOOLS: ToolDef[] = [
  {
    id: 'website', to: '/website', icon: ic(Globe), color: '#8b5cf6', grad: 'linear-gradient(135deg,#a78bfa,#6366f1)', category: 'create',
    short: ['Website Builder', 'منشئ المواقع'],
    name: ['AI Website Builder', 'منشئ المواقع بالذكاء الاصطناعي'],
    tagline: ['Describe a site and get real, editable code with a live preview.', 'صف موقعك واحصل على كود حقيقي قابل للتعديل مع معاينة مباشرة.'],
    features: [['Live preview on every device', 'معاينة مباشرة على كل الأجهزة'], ['Visual + code editing', 'تحرير مرئي وبالكود'], ['ZIP, GitHub & publishing', 'ZIP و GitHub والنشر']],
    keywords: 'website site landing store web html react موقع صفحة متجر', needs: ['text'], projectType: 'website',
  },
  {
    id: 'image', to: '/image', icon: ic(ImagePlus), color: '#ec4899', grad: 'linear-gradient(135deg,#f472b6,#8b5cf6)', category: 'create',
    short: ['Image Generator', 'مولّد الصور'],
    name: ['AI Image Generator', 'مولّد الصور بالذكاء الاصطناعي'],
    tagline: ['Real AI images from text: 1–4 at once, any style and size.', 'صور حقيقية بالذكاء الاصطناعي من النص: حتى 4 صور بأي نمط ومقاس.'],
    features: [['Realistic, 3D, anime, cinematic…', 'واقعي، ثلاثي الأبعاد، أنمي، سينمائي…'], ['Edit with a new description', 'تعديل بوصف جديد'], ['HD download & gallery', 'تنزيل عالي الجودة ومعرض']],
    keywords: 'image picture photo art draw generate صورة صور رسم توليد', needs: ['images'],
  },
  {
    id: 'design', to: '/design', icon: ic(Palette), color: '#f43f5e', grad: 'linear-gradient(135deg,#fb7185,#ec4899)', category: 'create',
    short: ['Graphic Design', 'التصميم الجرافيكي'],
    name: ['AI Graphic Design', 'التصميم الجرافيكي بالذكاء الاصطناعي'],
    tagline: ['A real canvas: layers, text, shapes, templates and export.', 'مساحة تصميم حقيقية: طبقات ونصوص وأشكال وقوالب وتصدير.'],
    features: [['Move & resize layers', 'تحريك العناصر وتغيير حجمها'], ['Undo / redo & templates', 'تراجع وإعادة وقوالب'], ['PNG, JPG, SVG, PDF', 'PNG و JPG و SVG و PDF']],
    keywords: 'design poster social post banner canvas تصميم بوستر منشور بانر', needs: ['text'], projectType: 'design',
  },
  {
    id: 'logo', to: '/logo', icon: ic(Gem), color: '#f59e0b', grad: 'linear-gradient(135deg,#fbbf24,#ef4444)', category: 'create',
    short: ['Logo Maker', 'صانع الشعارات'],
    name: ['AI Logo Generator', 'مولّد الشعارات بالذكاء الاصطناعي'],
    tagline: ['Vector logo concepts with a matching brand palette.', 'شعارات متجهة مع لوحة ألوان متناسقة للهوية.'],
    features: [['4 vector concepts', '4 مقترحات متجهة'], ['Brand colors & fonts', 'ألوان وخطوط الهوية'], ['SVG & PNG download', 'تنزيل SVG و PNG']],
    keywords: 'logo brand identity شعار هوية علامة', needs: ['text'],
  },
  {
    id: 'remove-bg', to: '/remove-bg', icon: ic(Eraser), color: '#14b8a6', grad: 'linear-gradient(135deg,#2dd4bf,#22d3ee)', category: 'create',
    short: ['Background Remover', 'إزالة الخلفية'],
    name: ['AI Background Remover', 'إزالة الخلفية بالذكاء الاصطناعي'],
    tagline: ['Cut out any subject, then place it on a new background.', 'افصل أي عنصر عن خلفيته ثم ضعه على خلفية جديدة.'],
    features: [['Before / after slider', 'مقارنة قبل وبعد'], ['Color, gradient or image backdrop', 'خلفية لون أو تدرج أو صورة'], ['Transparent PNG', 'PNG شفاف']],
    keywords: 'background remove cutout transparent خلفية إزالة قص شفاف', needs: ['removeBg'],
  },
  {
    id: 'video', to: '/video', icon: ic(Clapperboard), color: '#f97316', grad: 'linear-gradient(135deg,#fb923c,#ef4444)', category: 'create',
    short: ['Video Editor', 'محرر الفيديو'],
    name: ['AI Video Editor', 'محرر الفيديو بالذكاء الاصطناعي'],
    tagline: ['Trim, merge, transitions, effects, subtitles and voice-over.', 'قص ودمج وانتقالات وتأثيرات وترجمة وتعليق صوتي.'],
    features: [['Timeline with transitions', 'خط زمني مع انتقالات'], ['Auto subtitles AR/EN', 'ترجمة تلقائية عربي/إنجليزي'], ['MP4 up to 4K', 'MP4 حتى 4K']],
    keywords: 'video edit trim merge subtitles فيديو تحرير قص دمج ترجمة مونتاج', needs: [], projectType: 'video',
  },
  {
    id: 'video-ai', to: '/video-generator', icon: ic(Film), color: '#a855f7', grad: 'linear-gradient(135deg,#ef4444,#a855f7)', category: 'create',
    short: ['AI Video', 'فيديو بالذكاء الاصطناعي'],
    name: ['AI Video Generator', 'مولّد الفيديو بالذكاء الاصطناعي'],
    tagline: ['Text or images to video, scene by scene, with voice and captions.', 'من النص أو الصور إلى فيديو مشهداً بمشهد مع صوت وترجمة.'],
    features: [['Script → scenes → video', 'سيناريو ← مشاهد ← فيديو'], ['Voice-over, music, captions', 'تعليق صوتي وموسيقى وترجمة'], ['Long videos by scenes', 'فيديوهات طويلة بالمشاهد']],
    keywords: 'video generate text to video ad animation فيديو توليد إعلان تحريك', needs: ['text'], projectType: 'video',
  },
  {
    id: 'office', to: '/office', icon: ic(Briefcase), color: '#10b981', grad: 'linear-gradient(135deg,#34d399,#059669)', category: 'office',
    short: ['Office Assistant', 'مساعد الأوفيس'],
    name: ['AI Office Assistant', 'مساعد الأوفيس بالذكاء الاصطناعي'],
    tagline: ['Documents, sheets, decks, summaries and conversions in one place.', 'مستندات وجداول وعروض وتلخيص وتحويل في مكان واحد.'],
    features: [['Templates for every task', 'قوالب لكل مهمة'], ['Summaries & analysis', 'تلخيص وتحليل'], ['File conversion', 'تحويل الملفات']],
    keywords: 'office documents files summarize convert أوفيس مستندات تلخيص تحويل', needs: ['text'], projectType: 'office',
  },
  {
    id: 'word', to: '/word', icon: ic(FileText), color: '#3b82f6', grad: 'linear-gradient(135deg,#60a5fa,#1d4ed8)', category: 'office',
    short: ['Word Assistant', 'مساعد Word'],
    name: ['AI Word Assistant', 'مساعد Word بالذكاء الاصطناعي'],
    tagline: ['Reports, letters, CVs and proposals as real DOCX files.', 'تقارير وخطابات وسير ذاتية ومقترحات كملفات DOCX حقيقية.'],
    features: [['Editable blocks', 'أقسام قابلة للتعديل'], ['RTL Arabic layout', 'تنسيق عربي من اليمين'], ['DOCX & PDF', 'DOCX و PDF']],
    keywords: 'word docx document report letter cv وورد مستند تقرير خطاب سيرة', needs: ['text'], projectType: 'office',
  },
  {
    id: 'excel', to: '/excel', icon: ic(FileSpreadsheet), color: '#22c55e', grad: 'linear-gradient(135deg,#4ade80,#15803d)', category: 'office',
    short: ['Excel Assistant', 'مساعد Excel'],
    name: ['AI Excel Assistant', 'مساعد Excel بالذكاء الاصطناعي'],
    tagline: ['Sheets with real formulas, plus analysis of your own data.', 'جداول بمعادلات حقيقية وتحليل بياناتك بالرسوم.'],
    features: [['Formulas & formatting', 'معادلات وتنسيق'], ['Upload & analyze', 'رفع وتحليل'], ['XLSX & CSV', 'XLSX و CSV']],
    keywords: 'excel xlsx sheet spreadsheet formula chart إكسل جدول معادلات بيانات', needs: ['text'], projectType: 'office',
  },
  {
    id: 'powerpoint', to: '/powerpoint', icon: ic(Presentation), color: '#f97316', grad: 'linear-gradient(135deg,#fb923c,#c2410c)', category: 'office',
    short: ['PowerPoint Creator', 'عروض PowerPoint'],
    name: ['AI PowerPoint Creator', 'منشئ عروض PowerPoint بالذكاء الاصطناعي'],
    tagline: ['Complete slide decks with layouts, themes and speaker notes.', 'عروض تقديمية كاملة بتخطيطات وثيمات وملاحظات المتحدث.'],
    features: [['Slide-by-slide editor', 'محرر لكل شريحة'], ['Brand themes', 'ثيمات وألوان'], ['PPTX & PDF', 'PPTX و PDF']],
    keywords: 'powerpoint pptx slides deck presentation عرض تقديمي شرائح باوربوينت', needs: ['text'], projectType: 'office',
  },
  {
    id: 'pdf', to: '/pdf', icon: ic(FileType2), color: '#ef4444', grad: 'linear-gradient(135deg,#f87171,#b91c1c)', category: 'office',
    short: ['PDF Assistant', 'مساعد PDF'],
    name: ['AI PDF Assistant', 'مساعد PDF بالذكاء الاصطناعي'],
    tagline: ['Ask questions, summarize, extract and build PDFs.', 'اسأل وألخص واستخرج وأنشئ ملفات PDF.'],
    features: [['Chat with your PDF', 'محادثة مع ملف PDF'], ['Summaries & key points', 'ملخصات ونقاط رئيسية'], ['Images → PDF', 'صور ← PDF']],
    keywords: 'pdf ask summarize extract merge بي دي اف ملخص سؤال', needs: ['text'],
  },
  {
    id: 'code', to: '/code', icon: ic(Code2), color: '#06b6d4', grad: 'linear-gradient(135deg,#22d3ee,#3b82f6)', category: 'dev',
    short: ['Code Generator', 'مولّد الأكواد'],
    name: ['AI Code Generator', 'مولّد الأكواد بالذكاء الاصطناعي'],
    tagline: ['Generate full multi-file projects and run them live.', 'أنشئ مشاريع كاملة متعددة الملفات وشغّلها مباشرة.'],
    features: [['HTML, React, Node, Python, C#…', 'HTML و React و Node و Python و C#…'], ['Live preview & console', 'معاينة حية وطرفية'], ['Files & ZIP', 'ملفات و ZIP']],
    keywords: 'code generate program script كود برمجة توليد سكربت', needs: ['text'], projectType: 'code',
  },
  {
    id: 'dev-assistant', to: '/dev-assistant', icon: ic(Bot), color: '#6366f1', grad: 'linear-gradient(135deg,#818cf8,#06b6d4)', category: 'dev',
    short: ['Programming Assistant', 'مساعد البرمجة'],
    name: ['AI Programming Assistant', 'مساعد البرمجة بالذكاء الاصطناعي'],
    tagline: ['Explain, fix, review, convert, test and document code.', 'اشرح وأصلح وراجع وحوّل واختبر ووثّق الكود.'],
    features: [['Bug fixing & review', 'إصلاح الأخطاء ومراجعة'], ['Convert between languages', 'تحويل بين اللغات'], ['Unit tests & docs', 'اختبارات وتوثيق']],
    keywords: 'debug fix review explain refactor tests مساعد برمجة إصلاح شرح مراجعة', needs: ['text'],
  },
  {
    id: 'windows', to: '/windows', icon: ic(Monitor), color: '#3b82f6', grad: 'linear-gradient(135deg,#60a5fa,#06b6d4)', category: 'dev',
    short: ['Windows Apps', 'تطبيقات ويندوز'],
    name: ['AI Windows App Builder', 'منشئ تطبيقات ويندوز بالذكاء الاصطناعي'],
    tagline: ['Desktop apps in C#/.NET, Python or Electron with build steps.', 'تطبيقات سطح مكتب بـ C#/.NET أو Python أو Electron مع خطوات البناء.'],
    features: [['Full source code', 'كود مصدري كامل'], ['Debug & fix', 'تصحيح وإصلاح'], ['.exe via GitHub Actions', 'ملف exe عبر GitHub Actions']],
    keywords: 'windows desktop app exe wpf winforms electron ويندوز تطبيق سطح مكتب', needs: ['text'], projectType: 'windows',
  },
  {
    id: 'writer', to: '/writer', icon: ic(PenLine), color: '#a855f7', grad: 'linear-gradient(135deg,#c084fc,#ec4899)', category: 'write',
    short: ['Content Writer', 'كاتب المحتوى'],
    name: ['AI Content Writer', 'كاتب المحتوى بالذكاء الاصطناعي'],
    tagline: ['Articles, ads, posts, emails and product copy in your tone.', 'مقالات وإعلانات ومنشورات ورسائل ووصف منتجات بأسلوبك.'],
    features: [['20+ content types', 'أكثر من 20 نوع محتوى'], ['Tone & length control', 'التحكم بالأسلوب والطول'], ['Rewrite & improve', 'إعادة صياغة وتحسين']],
    keywords: 'write article blog post ad caption email seo كتابة مقال منشور إعلان محتوى', needs: ['text'], projectType: 'content',
  },
];

export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t])) as Record<ToolId, ToolDef>;

export const CATEGORIES: { id: ToolCategory; name: [string, string] }[] = [
  { id: 'create', name: ['Create', 'إنشاء وتصميم'] },
  { id: 'office', name: ['Office & documents', 'الأوفيس والمستندات'] },
  { id: 'dev', name: ['Development', 'البرمجة والتطوير'] },
  { id: 'write', name: ['Writing', 'الكتابة'] },
];

/** Project types (as stored by the server) -> the tool that opens them. */
export const PROJECT_TOOL: Record<string, ToolId> = {
  website: 'website', design: 'design', video: 'video', office: 'office', windows: 'windows', code: 'code', content: 'writer',
};

export const toolForPath = (path: string) => TOOLS.find((t) => path === t.to || path.startsWith(`${t.to}/`));
