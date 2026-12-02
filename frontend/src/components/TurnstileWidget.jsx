import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, AlertTriangle, RefreshCw, Loader2 } from 'lucide-react';

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let turnstileScriptPromise = null;

/**
 * Loads the Cloudflare Turnstile explicit-render script once per browser session.
 */
function loadTurnstileScript() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window is unavailable.'));
  }

  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(window.turnstile);
  }

  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector('script[data-cf-turnstile-script="true"]');

    const waitForReady = (attemptsLeft = 60) => {
      if (window.turnstile && typeof window.turnstile.render === 'function') {
        resolve(window.turnstile);
        return;
      }
      if (attemptsLeft <= 0) {
        turnstileScriptPromise = null;
        reject(new Error('Cloudflare Turnstile timed out while initializing.'));
        return;
      }
      setTimeout(() => waitForReady(attemptsLeft - 1), 100);
    };

    if (existingScript) {
      if (window.turnstile) {
        waitForReady();
        return;
      }
      existingScript.addEventListener('load', () => waitForReady(), { once: true });
      existingScript.addEventListener(
        'error',
        () => {
          turnstileScriptPromise = null;
          reject(new Error('Failed to load Cloudflare Turnstile script.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.cfTurnstileScript = 'true';

    script.onload = () => waitForReady();
    script.onerror = () => {
      turnstileScriptPromise = null;
      reject(new Error('Unable to load Cloudflare security verification. Check your connection or ad blocker.'));
    };

    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

/**
 * Reusable Cloudflare Turnstile security verification widget.
 * Reads ONLY the public `VITE_TURNSTILE_SITE_KEY` frontend environment variable.
 */
const TurnstileWidget = ({
  onVerify,
  onExpire,
  onError,
  resetTrigger = 0,
  appearance = 'always', // 'always' (Managed) | 'interaction-only' (Invisible unless challenged) | 'execute'
  theme = 'auto',
  size = 'normal',
  action = 'form_submit',
  compact = false,
  className = ''
}) => {
  const { t } = useTranslation();
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  const containerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const prevResetRef = useRef(resetTrigger);

  const onVerifyRef = useRef(onVerify);
  const onExpireRef = useRef(onExpire);
  const onErrorRef = useRef(onError);

  onVerifyRef.current = onVerify;
  onExpireRef.current = onExpire;
  onErrorRef.current = onError;

  const [status, setStatus] = useState(siteKey ? 'loading' : 'missing_key');
  const [errorMessage, setErrorMessage] = useState(
    siteKey ? '' : t('turnstile.missingKey')
  );
  const [retrySeed, setRetrySeed] = useState(0);

  useEffect(() => {
    if (!siteKey) {
      setStatus('missing_key');
      const msg = 'Security verification site key is not configured.';
      setErrorMessage(msg);
      onErrorRef.current?.(msg);
      return undefined;
    }

    let cancelled = false;
    setStatus('loading');
    setErrorMessage('');

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return;

        if (widgetIdRef.current !== null) {
          try {
            turnstile.remove(widgetIdRef.current);
          } catch (_) {
            // ignore stale cleanup
          }
          widgetIdRef.current = null;
        }

        containerRef.current.innerHTML = '';

        const id = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme,
          size,
          appearance,
          action,
          retry: 'auto',
          'refresh-expired': 'auto',
          callback: (token) => {
            if (cancelled) return;
            setStatus('verified');
            setErrorMessage('');
            onVerifyRef.current?.(token);
          },
          'expired-callback': () => {
            if (cancelled) return;
            setStatus('expired');
            setErrorMessage('Security check expired. Please verify again.');
            onVerifyRef.current?.('');
            onExpireRef.current?.();
          },
          'error-callback': (errCode) => {
            if (cancelled) return;
            const friendly = `Security verification failed (${errCode || 'challenge-error'}). Please retry.`;
            setStatus('error');
            setErrorMessage(friendly);
            onVerifyRef.current?.('');
            onErrorRef.current?.(friendly);
          },
          'timeout-callback': () => {
            if (cancelled) return;
            const friendly = 'Security verification timed out. Please retry.';
            setStatus('expired');
            setErrorMessage(friendly);
            onVerifyRef.current?.('');
            onExpireRef.current?.();
          }
        });

        widgetIdRef.current = id;
        setStatus((prev) => (prev === 'verified' ? prev : 'ready'));
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err?.message || 'Unable to load Cloudflare Turnstile check.';
        setStatus('error');
        setErrorMessage(msg);
        onVerifyRef.current?.('');
        onErrorRef.current?.(msg);
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current !== null && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch (_) {
          // ignore cleanup errors on unmount
        }
        widgetIdRef.current = null;
      }
    };
  }, [siteKey, theme, size, appearance, action, retrySeed]);

  // Reset single-use Turnstile token whenever parent signals submit completion or error
  useEffect(() => {
    if (prevResetRef.current === resetTrigger) return;
    prevResetRef.current = resetTrigger;
    onVerifyRef.current?.('');

    if (widgetIdRef.current !== null && window.turnstile) {
      try {
        setStatus('ready');
        setErrorMessage('');
        window.turnstile.reset(widgetIdRef.current);
      } catch (_) {
        setRetrySeed((s) => s + 1);
      }
    } else if (siteKey) {
      setRetrySeed((s) => s + 1);
    }
  }, [resetTrigger, siteKey]);

  const handleManualRetry = () => {
    onVerifyRef.current?.('');
    if (widgetIdRef.current !== null && window.turnstile) {
      try {
        setStatus('loading');
        setErrorMessage('');
        window.turnstile.reset(widgetIdRef.current);
        return;
      } catch (_) {
        // fallback to full remount
      }
    }
    setRetrySeed((s) => s + 1);
  };

  return (
    <div className={`space-y-1.5 ${className}`} data-testid={`turnstile-widget-${action}`}>
      {/* Container rendered explicitly by Cloudflare Turnstile */}
      <div
        ref={containerRef}
        className={appearance === 'interaction-only' ? 'min-h-[2px]' : 'min-h-[65px] flex items-center'}
      />

      {status === 'loading' && (
        <div className="flex items-center space-x-1.5 text-[11px] text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500 shrink-0" />
          <span>{t('turnstile.verifying')}</span>
        </div>
      )}

      {appearance === 'interaction-only' && status !== 'error' && status !== 'missing_key' && (
        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 rounded-lg px-2.5 py-1.5">
          <span className="flex items-center space-x-1.5">
            <ShieldCheck
              className={`w-3.5 h-3.5 shrink-0 ${
                status === 'verified' ? 'text-emerald-500' : 'text-amber-500 animate-pulse'
              }`}
            />
            <span>
              {status === 'verified'
                ? t('turnstile.verified')
                : t('turnstile.verifying')}
            </span>
          </span>
          {status !== 'verified' && (
            <button
              type="button"
              onClick={handleManualRetry}
              className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 hover:underline ml-2"
            >
              {t('turnstile.retryBtn')}
            </button>
          )}
        </div>
      )}

      {(status === 'error' || status === 'expired' || status === 'missing_key') && errorMessage && (
        <div className="flex items-center justify-between gap-2 text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 rounded-lg px-2.5 py-1.5">
          <div className="flex items-center space-x-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0" />
            <span className="truncate">{errorMessage}</span>
          </div>
          {status !== 'missing_key' && (
            <button
              type="button"
              onClick={handleManualRetry}
              className="inline-flex items-center space-x-1 px-2 py-0.5 bg-red-100 dark:bg-red-900/60 hover:bg-red-200 dark:hover:bg-red-800 text-red-800 dark:text-red-200 rounded font-semibold text-[11px] shrink-0"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t('turnstile.retryBtn')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default TurnstileWidget;
