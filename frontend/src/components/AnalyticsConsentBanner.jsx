import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, X, Check, SlidersHorizontal } from 'lucide-react';
import {
  getAnalyticsConsentStatus,
  hasPrivacySignalEnabled,
  setAnalyticsConsent,
  subscribeAnalyticsConsent
} from '../utils/posthog.js';
import { useAuth } from '../context/AuthContext.jsx';

export default function AnalyticsConsentBanner() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [status, setStatus] = useState(() => getAnalyticsConsentStatus());
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    return subscribeAnalyticsConsent((nextStatus) => {
      setStatus(nextStatus);
    });
  }, []);

  const privacySignal = hasPrivacySignalEnabled();

  const handleChoice = (decision) => {
    setAnalyticsConsent(decision, user);
    setShowModal(false);
  };

  return (
    <>
      {status === 'pending' && (
        <div
          className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-5 sm:max-w-md z-50 bg-slate-900/95 backdrop-blur-md border border-teal-500/40 rounded-2xl p-4 shadow-2xl text-slate-100"
          role="dialog"
          aria-label={t('consent.dialogAria')}
          data-testid="analytics-consent-banner"
        >
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 flex items-center justify-center text-teal-400 shrink-0 mt-0.5">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-extrabold text-white">
                {t('consent.bannerTitle')}
              </p>
              <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                {t('consent.bannerDesc')}
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-3">
                <button
                  type="button"
                  onClick={() => handleChoice('granted')}
                  className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-bold flex items-center space-x-1 transition-all"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{t('consent.allowBtn')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleChoice('denied')}
                  className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold border border-slate-700 transition-all"
                >
                  {t('consent.declineBtn')}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleChoice('denied')}
              className="text-slate-400 hover:text-white p-1"
              aria-label={t('consent.closeAria')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {status !== 'pending' && (
        <button
          type="button"
          onClick={() => setShowModal(true)}
          title={t('consent.dialogAria')}
          className="fixed bottom-20 lg:bottom-4 right-4 z-40 px-2.5 py-1.5 rounded-full bg-slate-900/85 hover:bg-slate-800 border border-slate-700 text-[10px] font-semibold text-slate-300 flex items-center space-x-1 shadow-md backdrop-blur-sm transition-all opacity-80 hover:opacity-100"
        >
          <SlidersHorizontal className="w-3 h-3 text-teal-400" />
          <span>{status === 'granted' ? t('consent.pillOn') : t('consent.pillOff')}</span>
        </button>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-6 shadow-2xl text-slate-100 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-5 h-5 text-teal-400" />
                <h3 className="text-sm font-black text-white">{t('consent.modalTitle')}</h3>
              </div>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {t('consent.modalDesc')}
            </p>
            {privacySignal && (
              <div className="p-2.5 rounded-xl bg-amber-950/50 border border-amber-700/50 text-[11px] text-amber-300">
                {t('consent.dntNotice')}
              </div>
            )}
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs flex items-center justify-between">
              <span className="text-slate-400">{t('consent.dialogAria')}:</span>
              <span className={`font-bold ${status === 'granted' ? 'text-emerald-400' : 'text-amber-400'}`}>
                {status === 'granted' ? t('consent.pillOn') : t('consent.pillOff')}
              </span>
            </div>
            <div className="flex justify-end space-x-2 pt-1">
              <button
                type="button"
                onClick={() => handleChoice('denied')}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 border border-slate-700"
              >
                {t('consent.optOutBtn')}
              </button>
              <button
                type="button"
                onClick={() => handleChoice('granted')}
                className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-xs font-bold text-white"
              >
                {t('consent.enableBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
