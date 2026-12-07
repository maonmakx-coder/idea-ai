/** Canned structured outputs for the mocked Claude API (tests and local end-to-end runs only). */

export const SITE_JSON = {
  title: 'أكاديمية المستقبل',
  summary: 'موقع تعليمي متعدد الصفحات.',
  files: [
    { path: 'index.html', content: '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>أكاديمية</title><link rel="stylesheet" href="css/styles.css"></head><body><h1>أكاديمية المستقبل</h1><a href="about.html">من نحن</a></body></html>' },
    { path: 'about.html', content: '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>من نحن</title></head><body><h1>من نحن</h1></body></html>' },
    { path: 'css/styles.css', content: 'body{font-family:sans-serif}' },
  ],
};
export const SLIDES_JSON = {
  title: 'الذكاء الاصطناعي',
  subtitle: 'مقدمة',
  theme: { primary: '#1E3A8A', accent: '#8B5CF6', background: '#FFFFFF', text: '#111827' },
  slides: [
    { layout: 'title', title: 'الذكاء الاصطناعي', bullets: [], left: [], right: [], stats: [], notes: 'افتتاح' },
    { layout: 'bullets', title: 'التطبيقات', bullets: ['الصحة', 'التعليم'], left: [], right: [], stats: [], notes: 'أمثلة' },
  ],
};
export const BRAND_JSON = {
  brandName: 'Qahwa',
  tagline: 'Fresh every day',
  logos: [
    { name: 'Bean', concept: 'A coffee bean circle', svg: '<svg viewBox="0 0 512 512"><circle cx="256" cy="256" r="200" fill="#92400e"/><script>alert(1)</script><text x="256" y="280" text-anchor="middle" font-size="64" fill="#fff">Qahwa</text></svg>' },
    { name: 'Cup', concept: 'A steaming cup', svg: '<svg viewBox="0 0 512 512" onload="alert(1)"><rect x="140" y="200" width="200" height="180" rx="30" fill="#b45309"/></svg>' },
  ],
  palette: [{ name: 'Roast', hex: '#92400E', usage: 'primary' }],
  typography: { heading: 'Cairo', body: 'Tajawal' },
  voice: 'warm',
  guidelines: ['Keep clear space'],
};

const MOCK_CAMERAS = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left', 'pan-up', 'static'];

/**
 * Canned storyboard answers for the video planner. Reads the scene count and length that the real
 * planner prompt asks for, so long videos (outline + acts) are planned like the real thing.
 */
export function mockVideoPlan(system: string) {
  const ar = system.includes('Modern Standard Arabic');
  const n = Number(/exactly (\d+) scenes/.exec(system)?.[1] ?? 3);
  const secs = Number(/seconds: about ([\d.]+)/.exec(system)?.[1] ?? 6);
  const title = ar ? 'رحلة الأسد' : 'The Lion’s Journey';
  const logline = ar ? 'أسد شاب يعبر السافانا بحثًا عن موطن جديد.' : 'A young lion crosses the savanna in search of a new home.';
  const styleNote = 'Cinematic wildlife documentary look, golden-hour light, warm amber palette; the lion is a young male with a short dark mane and a scar over his left eye.';
  if (/First outline the film/.test(system)) {
    const acts = Number(/and (\d+) acts/.exec(system)?.[1] ?? 2);
    const per = Math.max(1, Math.round(n / acts));
    return { title, logline, styleNote, acts: Array.from({ length: acts }, (_, i) => ({ title: `Act ${i + 1}`, summary: `Part ${i + 1} of the journey.`, scenes: per })) };
  }
  const act = Number(/scenes for act (\d+)/.exec(system)?.[1] ?? 0);
  // Like the real planner, keep each narration within the word limit the prompt gives.
  const maxWords = Number(/at most (\d+) words/.exec(system)?.[1] ?? 12);
  const story = ar
    ? 'يعبر الأسد الشاب السافانا الذهبية بحثًا عن موطن جديد مع غروب الشمس الدافئ'.split(' ')
    : 'the young lion crosses the golden savanna in search of a new home at sunset'.split(' ');
  const scenes = Array.from({ length: n }, (_, i) => {
    const k = act ? `${act}.${i + 1}` : String(i + 1);
    const words = [ar ? 'المشهد' : 'Scene', k, ...story].slice(0, Math.max(3, maxWords));
    return {
      narration: `${words.join(' ')}.`,
      visual: `Scene ${k}: a young lion walking through tall golden grass at sunset, wide cinematic shot`,
      camera: MOCK_CAMERAS[i % MOCK_CAMERAS.length],
      transition: i % 4 === 3 ? 'fadeblack' : i % 4 === 1 ? 'dissolve' : 'fade',
      caption: i === 0 && act <= 1 ? (ar ? 'رحلة الأسد' : 'The Lion’s Journey') : '',
      seconds: secs,
    };
  });
  return act ? { scenes } : { title, logline, styleNote, scenes };
}
