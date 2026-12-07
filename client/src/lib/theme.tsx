import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

type Theme = 'dark' | 'light';
const Ctx = createContext<{ theme: Theme; toggle: () => void }>(null!);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem('idea.theme') as Theme) || 'dark');
  useEffect(() => {
    const root = document.documentElement;
    // Briefly enable colour transitions so the switch fades instead of flashing.
    root.classList.add('theme-anim');
    root.dataset.theme = theme;
    localStorage.setItem('idea.theme', theme);
    const t = setTimeout(() => root.classList.remove('theme-anim'), 450);
    return () => clearTimeout(t);
  }, [theme]);
  const toggle = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);
  const value = useMemo(() => ({ theme, toggle }), [theme, toggle]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useTheme = () => useContext(Ctx);
