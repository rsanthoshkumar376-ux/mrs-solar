import i18n, { LANG_STORAGE_KEY, normalizeLanguage } from '../i18n/index.js';
import enLocale from '../i18n/locales/en.json';
import taLocale from '../i18n/locales/ta.json';

/**
 * Single-source Bilingual Tamil & English dictionary backed by i18next JSON resources.
 */
export const translations = {
  en: enLocale,
  ta: taLocale
};

export function getLanguage() {
  if (typeof window === 'undefined') return 'en';
  try {
    return normalizeLanguage(
      i18n.resolvedLanguage || i18n.language || localStorage.getItem(LANG_STORAGE_KEY) || 'en'
    );
  } catch {
    return 'en';
  }
}

export function setLanguage(lang) {
  const normalized = normalizeLanguage(lang);
  if (i18n.language !== normalized) {
    i18n.changeLanguage(normalized);
    return;
  }
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LANG_STORAGE_KEY, normalized);
      localStorage.setItem('i18nextLng', normalized);
      if (typeof document !== 'undefined') {
        document.documentElement.lang = normalized;
      }
      window.lang = normalized;
      window.isTa = normalized === 'ta';
      window.dispatchEvent(new CustomEvent('language-change', { detail: { lang: normalized } }));
    } catch {
      // ignore storage errors
    }
  }
}
