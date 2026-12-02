import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw, Home, ShieldAlert } from 'lucide-react';
import { captureFrontendCrash } from '../utils/sentry.js';
import i18n from '../i18n/index.js';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      eventId: null
    };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    const scope = this.props.scope || (this.props.inline ? 'section' : 'root');
    const eventId = captureFrontendCrash(error, {
      boundaryScope: scope,
      componentStack: errorInfo?.componentStack || ''
    });

    this.setState({ eventId: eventId || null });

    if (import.meta.env.DEV) {
      console.error(`[MRS SOLAR ErrorBoundary:${scope}]`, error, errorInfo);
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, eventId: null });
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
      return;
    }
    if (!this.props.inline) {
      const bustUrl = window.location.origin + window.location.pathname + '?reload=' + Date.now();
      window.location.replace(bustUrl);
    }
  };

  handleHardReload = async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) {
          try {
            await r.unregister();
          } catch (_) {
            // ignore
          }
        }
      }
      sessionStorage.clear();
      localStorage.removeItem('mrs_solar_cache_ts');
    } catch (_) {
      // ignore storage cleanup note
    }
    const bustUrl = window.location.origin + window.location.pathname + '?force_update=' + Date.now();
    window.location.replace(bustUrl);
  };

  render() {
    if (this.state.hasError) {
      // Customer-safe fallback UI: NEVER displays technical stack traces or raw internal exception strings
      if (this.props.inline) {
        return (
          <div className="my-6 w-full max-w-2xl mx-auto bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700/50 rounded-2xl p-6 shadow-lg text-slate-800 dark:text-slate-100">
            <div className="flex items-start space-x-3.5">
              <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-500 shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-black text-slate-900 dark:text-white">
                  {i18n.t('errorBoundary.sectionTitle')}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  {i18n.t('errorBoundary.sectionDesc')}
                </p>
                {this.state.eventId && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">
                    {i18n.t('errorBoundary.supportRef', { eventId: this.state.eventId, defaultValue: 'Support Reference: {{eventId}}' })}
                  </p>
                )}
                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={this.handleReset}
                    className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs flex items-center space-x-1.5 transition-all shadow-sm"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{i18n.t('common.tryAgain')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={this.handleHardReload}
                    className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center space-x-1.5 transition-all"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{i18n.t('common.refreshPortal')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      }

      return (
        <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-slate-900 border border-teal-500/30 rounded-3xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-teal-500 via-emerald-400 to-teal-600" />

            <div className="flex items-center space-x-3 mb-5">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
                <AlertTriangle className="w-6 h-6 animate-pulse" />
              </div>
              <div>
                <h2 className="text-xl font-black text-white">{i18n.t('errorBoundary.rootTitle')}</h2>
                <p className="text-xs text-slate-400">{i18n.t('errorBoundary.sectionTitle')}</p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-slate-950/80 border border-slate-800 text-xs text-slate-300 mb-6 space-y-2">
              <p className="text-teal-300 font-semibold">
                {i18n.t('errorBoundary.rootDesc')}
              </p>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {i18n.t('errorBoundary.sectionDesc')}
              </p>
              {this.state.eventId && (
                <p className="text-[11px] text-slate-500 pt-1">
                  {i18n.t('errorBoundary.supportRef', { eventId: this.state.eventId })}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={this.handleReset}
                className="w-full py-3 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 text-white font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 transition-all shadow-lg shadow-teal-600/20 active:scale-[0.98]"
              >
                <RotateCcw className="w-4 h-4" />
                <span>{i18n.t('common.tryAgain')}</span>
              </button>

              <button
                type="button"
                onClick={this.handleHardReload}
                className="w-full py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-teal-300 border border-teal-500/30 font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 transition-all active:scale-[0.98]"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{i18n.t('common.refreshPortal')}</span>
              </button>
            </div>

            <div className="mt-4 text-center">
              <a
                href="/login?fresh=1"
                className="inline-flex items-center space-x-1.5 text-xs text-slate-400 hover:text-white transition-colors"
              >
                <Home className="w-3.5 h-3.5" />
                <span>{i18n.t('auth.backToLogin')}</span>
              </a>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
