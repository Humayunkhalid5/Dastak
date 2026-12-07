// Admin console language (English or Urdu). Uses the same phrase dictionary and
// page translation layer as the client portal; the choice is kept per browser.
import { setPageLanguage } from './domTranslate';

const STORAGE_KEY = 'dastak-language';
const loadWords = () => import('./ur-ui.json');

export function savedLanguage() {
  try { return localStorage.getItem(STORAGE_KEY) === 'ur' ? 'ur' : 'en'; } catch { return 'en'; }
}

export function applyLanguage(code) {
  document.documentElement.lang = code;
  document.documentElement.dir = code === 'ur' ? 'rtl' : 'ltr';
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* private mode */ }
  return setPageLanguage(code, loadWords).catch(() => { /* stays in English */ });
}
