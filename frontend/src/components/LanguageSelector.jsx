import React, { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Languages } from 'lucide-react';
import { useSolarMotion } from './MotionPrimitives.jsx';

/**
 * Reusable accessible language selector (English / தமிழ்) powered by react-i18next.
 * Persists selected language across reloads and portal sessions.
 */
export default function LanguageSelector({ variant = 'light', className = '', showIcon = false }) {
  const { i18n, t } = useTranslation();
  const indicatorId = useId();
  const { prefersReduced, ease } = useSolarMotion();
  const activeLang = (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('ta') ? 'ta' : 'en';

  const handleSelect = (lng) => {
    if (lng !== activeLang) {
      i18n.changeLanguage(lng);
    }
  };

  const containerCls =
    variant === 'glass'
      ? 'inline-flex items-center rounded-full bg-[#0B132B]/90 border border-white/20 p-0.5 backdrop-blur-md text-xs font-bold shadow-md'
      : 'inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-100 dark:bg-[#0B132B] text-[11px] sm:text-xs font-bold shrink-0';

  const pillCls =
    variant === 'glass'
      ? 'bg-[#FFB703] text-[#0B132B] rounded-full shadow-sm'
      : 'bg-[#0B132B] dark:bg-[#FFB703] text-white rounded-lg shadow-sm';

  return (
    <div
      className={`${containerCls} ${className}`}
      role="group"
      aria-label={t('common.languageSelectorLabel', { defaultValue: 'Language Selector' })}
      data-testid="language-selector"
      data-active-lang={activeLang}
    >
      {showIcon && (
        <span className="px-1.5 text-slate-400 hidden sm:inline-flex items-center">
          <Languages className="w-3.5 h-3.5" />
        </span>
      )}
      <button
        type="button"
        data-testid="lang-btn-en"
        aria-pressed={activeLang === 'en'}
        onClick={() => handleSelect('en')}
        className={`relative px-2 py-1 rounded-lg transition-colors ${
          variant === 'glass' ? 'rounded-full px-2.5' : ''
        } ${
          activeLang === 'en'
            ? variant === 'glass'
              ? 'text-[#0B132B] font-black'
              : 'text-white dark:text-[#0B132B] font-bold'
            : variant === 'glass'
            ? 'text-slate-300 hover:text-white'
            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
        }`}
        title="Switch to English"
      >
        {activeLang === 'en' && (
          <motion.span
            layoutId={`lang-pill-${indicatorId}`}
            transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
            className={`absolute inset-0 ${pillCls}`}
          />
        )}
        <span className="relative z-10">EN</span>
      </button>
      <button
        type="button"
        data-testid="lang-btn-ta"
        aria-pressed={activeLang === 'ta'}
        onClick={() => handleSelect('ta')}
        className={`relative px-2 py-1 rounded-lg transition-colors ${
          variant === 'glass' ? 'rounded-full px-2.5' : ''
        } ${
          activeLang === 'ta'
            ? variant === 'glass'
              ? 'text-[#0B132B] font-black'
              : 'text-white dark:text-[#0B132B] font-bold'
            : variant === 'glass'
            ? 'text-slate-300 hover:text-white'
            : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
        }`}
        title="தமிழுக்கு மாற்றவும்"
      >
        {activeLang === 'ta' && (
          <motion.span
            layoutId={`lang-pill-${indicatorId}`}
            transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
            className={`absolute inset-0 ${pillCls}`}
          />
        )}
        <span className="relative z-10">தமிழ்</span>
      </button>
    </div>
  );
}
