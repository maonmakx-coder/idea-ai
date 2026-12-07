/**
 * Lightweight, deterministic intent detection for chat messages (Arabic + English).
 * The assistant model decides which tool to use; this is a safety net so a clear
 * "create an image of…" request always produces a real image, never only a description.
 */

/** Removes Arabic diacritics/tatweel and unifies letter variants so spelling differences still match. */
export function normalizeArabic(s: string) {
  return s
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const AR_QUESTION = /^(?:كيف|ليش|لماذا|لم|ما هو|ما هي|ماهو|ماهي|ما الفرق|اشرح|وضح|ما معني|متي|اين|هل تعرف)(?:\s|$)|(?:^|\s)(?:اكتب|صف|وصف|برومبت|prompt|كود|برمجه|بايثون)(?:\s|$)/;
const AR_VERB = '(?:انشي|انشا|انشاء|اصنع|اصنعي|اعمل|اعملي|اعمللي|سوي|سويلي|سوو|ارسم|ارسمي|ارسملي|صمم|صممي|ولد|توليد|كون|جهز|حضر|ابي|ابغي|اريد|ابا|عايز|عاوز|بدي|ممكن|اعطني|اعطيني|هات|ارني|ورني|اظهر|اطلع|اعرض|نفذ)';
const AR_NOUN = '(?:صوره|صور|رسمه|رسمات|رسومات|لوحه|لوحات|خلفيه|خلفيات|بوستر|ملصق|بورتريه|بورتريت|صوره فوتوغرافيه)';
const AR_FILLER = '(?:\\s+(?:لي|لنا|ل|يا|من فضلك|لو سمحت|فضلا|عن|ل[ـ]?))*';
const AR_COUNT = '(?:\\s+(?:\\d+|واحده|اثنين|اثنتين|ثلاث|اربع|اربعه))?';

const AR_CREATE = new RegExp(`(?:^|\\s)${AR_VERB}${AR_FILLER}${AR_COUNT}\\s+${AR_NOUN}(?:\\s|$)`);
const AR_DRAW = /(?:^|\s)ارسم(?:لي|ي)?\s+\S/;
const AR_NOUN_FIRST = new RegExp(`^(?:من فضلك\\s+|لو سمحت\\s+)?${AR_NOUN}\\s+\\S`);

const EN_QUESTION = /^(?:how|why|what|explain|describe|write|which|when|where|who)\b|\b(?:prompt|code|python|css|html|javascript|script)\b/;
const EN_CREATE =
  /\b(?:generate|create|make|draw|paint|render|produce|design|give me|show me|i want|i need|i'd like)\b[^.?!\n]{0,48}?\b(?:image|picture|photo|photograph|illustration|drawing|painting|wallpaper|portrait|artwork|poster|render)s?\b/;
const EN_DRAW = /^(?:please\s+|can you\s+|could you\s+)?draw\b/;
const EN_NOUN_FIRST = /^(?:an?\s+)?(?:image|picture|photo|illustration|drawing|painting|portrait)\s+of\b/;

/** True when the message clearly asks to create a new image. */
export function detectImageIntent(text: string): boolean {
  const t = text.trim();
  if (t.length < 4 || t.length > 1500) return false;
  const ar = normalizeArabic(t);
  const en = t.toLowerCase();
  const short = t.split(/\s+/).length <= 14;
  if (/[؀-ۿ]/.test(ar)) {
    if (AR_QUESTION.test(ar)) return false;
    if (AR_CREATE.test(ar) || AR_DRAW.test(ar)) return true;
    if (short && AR_NOUN_FIRST.test(ar)) return true;
  }
  if (EN_QUESTION.test(en)) return false;
  return EN_CREATE.test(en) || EN_DRAW.test(en) || (short && EN_NOUN_FIRST.test(en));
}

const AR_EDIT = /^(?:من فضلك\s+|لو سمحت\s+)?(?:اجعل|اجعلها|اجعله|خلي|خليها|خليه|حول|حولها|حوله|غير|غيري|عدل|عدلي|اضف|ضيف|احذف|امسح|ازل|شيل|بدل|لون|حسن|كبر|وضح|اعد)\S*/;
const EN_EDIT = /^(?:please\s+|can you\s+|could you\s+)?(?:make (?:it|this|her|him|them)|turn (?:it|this)|change|add|remove|replace|convert|transform|edit|enhance|improve|upscale|recolou?r|put)\b/;

/** True when the message asks to change an attached image. */
export function detectEditIntent(text: string): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 1500) return false;
  const ar = normalizeArabic(t);
  if (/[؀-ۿ]/.test(ar) && AR_EDIT.test(ar)) return true;
  return EN_EDIT.test(t.toLowerCase());
}

// ---------------- video ----------------

const AR_VIDEO_NOUN = '(?:فيديو|فديو|فيدو|فيديوهات|مقطع فيديو|مقطع|مقاطع|فيلم|افلام|كليب|ريلز|ريل|شورتس|شورت|انيميشن|رسوم متحركه)';
const AR_VIDEO_CREATE = new RegExp(`(?:^|\\s)${AR_VERB}${AR_FILLER}${AR_COUNT}\\s+${AR_VIDEO_NOUN}(?:\\s|$)`);
const AR_VIDEO_FIRST = /^(?:من فضلك\s+|لو سمحت\s+)?(?:فيديو|فديو|مقطع فيديو|فيلم قصير|فيلم|اعلان فيديو)\s+(?:عن|ل|لـ|مدته|مدتها|طوله|يشرح|يوضح|يعرض|اعلاني|تعليمي|ترويجي|قصير|سينمائي|واقعي|كرتوني|\S+)/;
/** Editing words that mean "work on an existing video" rather than "make a new one". */
const AR_VIDEO_EDIT = /(?:^|\s)(?:(?:عدل|قص|اقص|اقطع|ترجم|فرغ|دبلج|ادمج|اضغط)(?:ي|ه|ها|لي|يه)?(?=\s|$)|اضف (?:ترجمه|موسيقي|صوت)|حول (?:الفيديو|هذا الفيديو))/;

const EN_VIDEO_NOUN = '(?:video|videos|clip|film|movie|reel|reels|short|shorts|animation|trailer|commercial|explainer|tiktok)';
const EN_DETERMINER = '\\b(?:this|that|my|the|your|our|these|those|attached|uploaded)\\b';
const EN_VIDEO_CREATE = new RegExp(
  `\\b(?:generate|create|make|produce|render|animate|build|give me|i want|i need|i'd like)\\b(?:(?!${EN_DETERMINER})[^.?!\\n]){0,48}?\\b${EN_VIDEO_NOUN}\\b`,
);
const EN_VIDEO_FIRST = /^(?:an?\s+)?(?:\d+[-\s]?(?:second|minute)s?\s+|short\s+|long\s+|cinematic\s+|promo(?:tional)?\s+)?(?:video|clip|film|reel|animation|commercial)\s+(?:about|of|on|for|showing|explaining|advertising)\b/;
const EN_VIDEO_EDIT = /\b(?:edit|trim|cut|subtitle|caption|transcribe|translate|dub|compress|convert|merge|crop|rotate)\b/;

/** True when the message clearly asks to make a new video (not to edit an uploaded one). */
export function detectVideoIntent(text: string): boolean {
  const t = text.trim();
  if (t.length < 4 || t.length > 2000) return false;
  const ar = normalizeArabic(t);
  const en = t.toLowerCase();
  const short = t.split(/\s+/).length <= 30;
  if (/[؀-ۿ]/.test(ar)) {
    if (AR_QUESTION.test(ar) || AR_VIDEO_EDIT.test(ar)) return false;
    if (AR_VIDEO_CREATE.test(ar)) return true;
    if (short && AR_VIDEO_FIRST.test(ar)) return true;
  }
  if (EN_QUESTION.test(en)) return false;
  if (EN_VIDEO_EDIT.test(en) && !/\b(?:new|an?)\s+(?:\w+\s+){0,3}video\b/.test(en)) return false;
  return EN_VIDEO_CREATE.test(en) || (short && EN_VIDEO_FIRST.test(en));
}

const AR_WORD_NUM: Record<string, number> = {
  واحد: 1, واحده: 1, اثنين: 2, اثنتين: 2, اثنان: 2, ثلاث: 3, ثلاثه: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5, ست: 6, سته: 6,
  سبع: 7, سبعه: 7, ثمان: 8, ثماني: 8, ثمانيه: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10, خمسطعش: 15, ربعطعش: 14, عشرين: 20, عشرون: 20,
  ثلاثين: 30, ثلاثون: 30, اربعين: 40, اربعون: 40, خمسين: 50, خمسون: 50, ستين: 60, ستون: 60, تسعين: 90, تسعون: 90,
};
const EN_WORD_NUM: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90,
};
const latinDigits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/٫/g, '.');
/** Arabic has no \b: a unit must end at a space, punctuation or the end of the text. */
const AR_END = '(?=$|[^؀-ۿ\\w])';

/**
 * Reads a video length from the message ("10 دقائق", "دقيقتين", "نصف دقيقة", "90 ثانية", "a 10-minute video",
 * "1 minute 30 seconds"). Returns seconds, or null when no length is mentioned.
 */
export function parseDurationSeconds(text: string): number | null {
  const ar = latinDigits(normalizeArabic(text));
  const en = latinDigits(text.toLowerCase());
  let total = 0;
  let found = false;
  const add = (n: number) => {
    if (Number.isFinite(n) && n > 0) {
      total += n;
      found = true;
    }
  };
  // Arabic
  const arUnits: [RegExp, number][] = [
    [new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(?:ساعات|ساعه|ساعه)${AR_END}`, 'g'), 3600],
    [new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(?:دقائق|دقايق|دقيقه|د)${AR_END}`, 'g'), 60],
    [new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(?:ثواني|ثوان|ثانيه|ث)${AR_END}`, 'g'), 1],
  ];
  for (const [re, mul] of arUnits) for (const m of ar.matchAll(re)) add(Number(m[1].replace(',', '.')) * mul);
  const words = Object.keys(AR_WORD_NUM).sort((a, b) => b.length - a.length).join('|');
  for (const m of ar.matchAll(new RegExp(`(?:^|\\s)(${words})\\s+(ساعات|دقائق|دقايق|دقيقه|ثواني|ثوان|ثانيه)${AR_END}`, 'g'))) {
    add(AR_WORD_NUM[m[1]] * (/ساع/.test(m[2]) ? 3600 : /دق/.test(m[2]) ? 60 : 1));
  }
  if (!found) {
    if (/(?:^|\s)(?:نص|نصف) ساعه/.test(ar)) add(1800);
    else if (/(?:^|\s)ربع ساعه/.test(ar)) add(900);
    else if (/(?:^|\s)ساعتين/.test(ar)) add(7200);
    else if (/(?:^|\s)دقيقه ونص/.test(ar)) add(90);
    else if (/(?:^|\s)(?:نص|نصف) دقيقه/.test(ar)) add(30);
    else if (/(?:^|\s)دقيقتين|(?:^|\s)دقيقتان/.test(ar)) add(120);
    else if (/(?:^|\s)ثانيتين/.test(ar)) add(2);
    else if (new RegExp(`(?:^|\\s)(?:مدته|مدتها|طوله|طولها|لمده)?\\s*دقيقه(?:\\s+واحده)?${AR_END}`).test(ar)) add(60);
    else if (new RegExp(`(?:^|\\s)ساعه${AR_END}`).test(ar)) add(3600);
  }
  if (found) return Math.round(total);
  // English
  const enUnits: [RegExp, number][] = [
    [/(\d+(?:\.\d+)?)\s*-?\s*(?:hours?|hrs?)\b/g, 3600],
    [/(\d+(?:\.\d+)?)\s*-?\s*(?:minutes?|mins?|m)\b/g, 60],
    [/(\d+(?:\.\d+)?)\s*-?\s*(?:seconds?|secs?|s)\b/g, 1],
  ];
  for (const [re, mul] of enUnits) for (const m of en.matchAll(re)) add(Number(m[1]) * mul);
  if (!found) {
    const enWords = Object.keys(EN_WORD_NUM).join('|');
    for (const m of en.matchAll(new RegExp(`\\b(${enWords})(?:\\s+and\\s+a\\s+half)?\\s*-?\\s*(hours?|minutes?|seconds?)\\b`, 'g'))) {
      const half = /and a half/.test(m[0]) ? 0.5 : 0;
      add((EN_WORD_NUM[m[1]] + half) * (m[2].startsWith('hour') ? 3600 : m[2].startsWith('minute') ? 60 : 1));
    }
    if (!found && /\bhalf (?:a|an) minute\b/.test(en)) add(30);
    if (!found && /\bhalf an hour\b/.test(en)) add(1800);
    if (/\b(?:a|one) minute and a half\b/.test(en)) {
      total = 90;
      found = true;
    }
  }
  return found ? Math.round(total) : null;
}
