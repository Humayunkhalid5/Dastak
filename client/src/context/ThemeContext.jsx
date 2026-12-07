import { useCallback, useEffect, useMemo, useState } from 'react';
import ThemeContext from './themeContextValue';

const STORAGE_KEY = 'dastak-theme';

function readStored() {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

// First visit starts light (the owner prefers the calmer look); the toggle still offers dark.
function systemTheme() {
  return 'light';
}

function applyTheme(theme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.classList.toggle('dark', theme === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#07101E' : '#F3F8FC');
}

export function ThemeProvider({ children }) {
  // index.html applies the stored/system theme before first paint; this state
  // simply mirrors it so there is never a light flash on a dark reload.
  const [theme, setThemeState] = useState(() => readStored() || systemTheme());

  useEffect(() => { applyTheme(theme); }, [theme]);


  const setTheme = useCallback((next) => {
    const root = document.documentElement;
    root.classList.add('theme-transition');
    window.setTimeout(() => root.classList.remove('theme-transition'), 400);
    setThemeState(next);
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* private mode */ }
  }, []);

  const toggleTheme = useCallback(() => setTheme(theme === 'dark' ? 'light' : 'dark'), [setTheme, theme]);

  const value = useMemo(() => ({ theme, setTheme, toggleTheme }), [theme, setTheme, toggleTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
