/**
 * Reusable translation completeness utility for MRS SOLAR i18next locales.
 * Verifies symmetric key parity, non-empty strings, interpolation placeholder alignment,
 * and Tamil Unicode presence across English ('en') and Tamil ('ta') dictionaries.
 */

export function flattenTranslationKeys(obj, prefix = '') {
  const result = {};
  if (!obj || typeof obj !== 'object') return result;

  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(val)) {
      result[fullKey] = val;
    } else if (val && typeof val === 'object') {
      Object.assign(result, flattenTranslationKeys(val, fullKey));
    } else {
      result[fullKey] = val;
    }
  }
  return result;
}

function extractPlaceholders(value) {
  const set = new Set();
  const str = Array.isArray(value) ? value.join(' ') : String(value ?? '');
  const doubleMatches = str.match(/\{\{([a-zA-Z0-9_]+)\}\}/g) || [];
  const singleMatches = str.replace(/\{\{[a-zA-Z0-9_]+\}\}/g, '').match(/\{([a-zA-Z0-9_]+)\}/g) || [];
  for (const m of doubleMatches) set.add(m);
  for (const m of singleMatches) set.add(m);
  return Array.from(set).sort();
}

const TAMIL_UNICODE_RE = /[\u0B80-\u0BFF]/;
const ALLOW_ASCII_KEYS = new Set([
  'appName',
  'upiIdLabel',
  'upiMobileLabel',
  'standardWarranty',
  'nav.switchLanguage'
]);

export function evaluateTranslationCompleteness(enResource, taResource) {
  const enFlat = flattenTranslationKeys(enResource);
  const taFlat = flattenTranslationKeys(taResource);

  const enKeys = Object.keys(enFlat);
  const taKeys = Object.keys(taFlat);

  const missingInTamil = enKeys.filter((k) => !(k in taFlat));
  const missingInEnglish = taKeys.filter((k) => !(k in enFlat));

  const emptyInEnglish = [];
  const emptyInTamil = [];
  const placeholderMismatches = [];
  const untranslatedTamilKeys = [];

  for (const key of enKeys) {
    const enVal = enFlat[key];
    const taVal = taFlat[key];

    const enEmpty = Array.isArray(enVal) ? enVal.length === 0 : String(enVal ?? '').trim() === '';
    if (enEmpty) emptyInEnglish.push(key);

    if (key in taFlat) {
      const taEmpty = Array.isArray(taVal) ? taVal.length === 0 : String(taVal ?? '').trim() === '';
      if (taEmpty) {
        emptyInTamil.push(key);
      } else {
        const enPh = extractPlaceholders(enVal);
        const taPh = extractPlaceholders(taVal);
        if (JSON.stringify(enPh) !== JSON.stringify(taPh)) {
          placeholderMismatches.push({ key, expected: enPh, actual: taPh });
        }

        const taStr = Array.isArray(taVal) ? taVal.join(' ') : String(taVal);
        const enStr = Array.isArray(enVal) ? enVal.join(' ') : String(enVal);
        // Check that longer prose or labels actually use Tamil Unicode unless intentionally technical/brand
        if (
          !ALLOW_ASCII_KEYS.has(key) &&
          taStr === enStr &&
          /[a-zA-Z]{4,}/.test(enStr) &&
          !TAMIL_UNICODE_RE.test(taStr)
        ) {
          untranslatedTamilKeys.push(key);
        }
      }
    }
  }

  const totalKeys = enKeys.length;
  const coveredKeys = enKeys.filter(
    (k) => (k in taFlat) && !emptyInTamil.includes(k)
  ).length;
  const completenessPct = totalKeys > 0 ? Number(((coveredKeys / totalKeys) * 100).toFixed(2)) : 100;

  return {
    totalEnKeys: enKeys.length,
    totalTaKeys: taKeys.length,
    coveredKeys,
    completenessPct,
    missingInTamil,
    missingInEnglish,
    emptyInEnglish,
    emptyInTamil,
    placeholderMismatches,
    untranslatedTamilKeys,
    isComplete:
      missingInTamil.length === 0 &&
      missingInEnglish.length === 0 &&
      emptyInEnglish.length === 0 &&
      emptyInTamil.length === 0 &&
      placeholderMismatches.length === 0 &&
      untranslatedTamilKeys.length === 0
  };
}
