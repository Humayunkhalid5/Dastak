// UI languages (Phase 5.7): English and Urdu (right to left, Noto Nastaliq).
// The AI assistant already answers in the customer's language; this covers the
// screens. Add keys to both files; a missing Urdu string falls back to English.
// Urdu strings are a first draft and should get a native speaker's review.
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en.json';
import ur from './ur.json';
import { setPageLanguage } from './domTranslate';

export const LANGUAGES = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'ur', label: 'اردو', dir: 'rtl' },
];
const STORAGE_KEY = 'dastak-language';

function savedLanguage() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (LANGUAGES.some((language) => language.code === saved)) return saved;
  } catch { /* private mode */ }
  return 'en';
}

/** Puts lang/dir on <html> so the layout mirrors and the Urdu font applies. */
export function applyDocumentLanguage(code) {
  const language = LANGUAGES.find((entry) => entry.code === code) || LANGUAGES[0];
  document.documentElement.lang = language.code;
  document.documentElement.dir = language.dir;
}

export function setLanguage(code) {
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* private mode */ }
  return i18n.changeLanguage(code);
}

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ur: { translation: ur } },
  lng: savedLanguage(),
  fallbackLng: 'en',
  interpolation: { escapeValue: false }, // React already escapes
  returnNull: false,
});
// Screens written in plain English get their Urdu from ur-ui.json, loaded only when needed.
const loadWords = () => import('./ur-ui.json');
function onLanguage(code) {
  applyDocumentLanguage(code);
  setPageLanguage(code, loadWords).catch(() => { /* stays in English */ });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => onLanguage(i18n.language));
else onLanguage(i18n.language);
i18n.on('languageChanged', onLanguage);

export default i18n;
