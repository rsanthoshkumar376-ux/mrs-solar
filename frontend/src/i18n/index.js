import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import enTranslation from './locales/en.json';
import taTranslation from './locales/ta.json';

export const SUPPORTED_LANGUAGES = ['en', 'ta'];
export const LANG_STORAGE_KEY = 'mrs_solar_lang';

export function normalizeLanguage(lng) {
  const raw = String(lng || '').trim().toLowerCase();
  return raw.startsWith('ta') ? 'ta' : 'en';
}

function syncDomAndLegacyState(lng) {
  const normalized = normalizeLanguage(lng);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized;
  }
  if (typeof window !== 'undefined') {
    window.lang = normalized;
    window.isTa = normalized === 'ta';
    try {
      localStorage.setItem(LANG_STORAGE_KEY, normalized);
      localStorage.setItem('i18nextLng', normalized);
    } catch {
      // Ignore storage failures in restricted browser modes
    }
    window.dispatchEvent(new CustomEvent('language-change', { detail: { lang: normalized } }));
  }
}

const savedInitial = (() => {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 'en';
  try {
    return normalizeLanguage(
      localStorage.getItem(LANG_STORAGE_KEY) || localStorage.getItem('i18nextLng') || 'en'
    );
  } catch {
    return 'en';
  }
})();

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: enTranslation },
      ta: { translation: taTranslation }
    },
    lng: savedInitial,
    fallbackLng: 'en',
    supportedLngs: SUPPORTED_LANGUAGES,
    load: 'languageOnly',
    interpolation: {
      escapeValue: false
    },
    detection: {
      order: ['localStorage', 'querystring', 'navigator'],
      lookupQuerystring: 'lang',
      lookupLocalStorage: LANG_STORAGE_KEY,
      caches: ['localStorage']
    },
    react: {
      useSuspense: false
    }
  });

syncDomAndLegacyState(i18n.resolvedLanguage || i18n.language || savedInitial);

i18n.on('languageChanged', (lng) => {
  syncDomAndLegacyState(lng);
});

export default i18n;
