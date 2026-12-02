import i18n from '../i18n/index.js';

/**
 * Formats a monetary value strictly in Indian Rupee (INR) with Western digits
 * so financial totals remain accurate and consistent across Tamil & English views.
 *
 * @param {number} amount - Amount to format
 * @param {boolean} includeDecimals - Include decimal values (default true)
 * @returns {string} Formatted currency string
 */
export function formatCurrency(amount, includeDecimals = true) {
  if (amount === undefined || amount === null || Number.isNaN(Number(amount))) {
    return '₹0';
  }

  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: includeDecimals ? 2 : 0,
    minimumFractionDigits: includeDecimals ? 2 : 0
  }).format(Number(amount));
}

/**
 * Formats solar kW/kWh or numeric KPI measurements accurately with Latin digits.
 *
 * @param {number} value - Numeric measurement
 * @param {number} decimals - Max decimal digits
 * @returns {string} Formatted number
 */
export function formatSolarNumber(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: 0
  }).format(num);
}

/**
 * Formats an ISO date string to a human-readable localized date while preserving exact
 * Western numerals (Latin digits) and calendar values.
 *
 * @param {string|Date} dateVal - Date to format
 * @param {string} [langOverride] - Optional 'en' | 'ta' language override
 * @returns {string} Formatted date string
 */
export function formatDate(dateVal, langOverride) {
  const naLabel = i18n.t('common.notAvailable', { defaultValue: 'N/A' });
  if (!dateVal) return naLabel;
  try {
    const date = new Date(dateVal);
    if (Number.isNaN(date.getTime())) return naLabel;

    const activeLang = String(langOverride || i18n.resolvedLanguage || i18n.language || 'en')
      .toLowerCase()
      .startsWith('ta')
      ? 'ta'
      : 'en';
    const locale = activeLang === 'ta' ? 'ta-IN-u-nu-latn' : 'en-IN';

    return date.toLocaleDateString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  } catch {
    return naLabel;
  }
}

/**
 * Formats an ISO timestamp into localized date + time with Western numerals.
 */
export function formatDateTime(dateVal, langOverride) {
  const naLabel = i18n.t('common.notAvailable', { defaultValue: 'N/A' });
  if (!dateVal) return naLabel;
  try {
    const date = new Date(dateVal);
    if (Number.isNaN(date.getTime())) return naLabel;

    const activeLang = String(langOverride || i18n.resolvedLanguage || i18n.language || 'en')
      .toLowerCase()
      .startsWith('ta')
      ? 'ta'
      : 'en';
    const locale = activeLang === 'ta' ? 'ta-IN-u-nu-latn' : 'en-IN';

    return date.toLocaleString(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return naLabel;
  }
}
