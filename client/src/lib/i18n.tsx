import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'ar' | 'en';
interface I18n {
  lang: Lang;
  dir: 'rtl' | 'ltr';
  setLang: (l: Lang) => void;
  /** Inline translation: tr('English', 'العربية'). */
  tr: (en: string, ar: string) => string;
  fmtDate: (ts: number | string | Date) => string;
  fmtNum: (n: number) => string;
}

const Ctx = createContext<I18n>(null!);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => (localStorage.getItem('idea.lang') as Lang) || 'ar');
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
    localStorage.setItem('idea.lang', lang);
  }, [lang, dir]);
  const setLang = useCallback((l: Lang) => setLangState(l), []);
  const tr = useCallback((en: string, ar: string) => (lang === 'ar' ? ar : en), [lang]);
  const value = useMemo<I18n>(
    () => ({
      lang,
      dir,
      setLang,
      tr,
      fmtDate: (ts) => new Date(ts).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' }),
      fmtNum: (n) => n.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US'),
    }),
    [lang, dir, setLang, tr],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
