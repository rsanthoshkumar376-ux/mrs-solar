import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

export const MRS_DESIGN_TOKENS = {
  navy: '#0B132B',
  navySecondary: '#1C2541',
  solarYellow: '#FFB703',
  white: '#FFFFFF'
};

const SOLAR_EASE = [0.22, 1, 0.36, 1];

/**
 * Shared Framer Motion configuration hook that automatically honors
 * OS `prefers-reduced-motion` and tightens displacements/timings for mobile touch devices.
 */
export function useSolarMotion() {
  const prefersReduced = Boolean(useReducedMotion());
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(max-width: 767px), (pointer: coarse)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 767px), (pointer: coarse)');
    const onChange = (e) => setIsMobile(Boolean(e.matches));
    if (mq.addEventListener) {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return {
    prefersReduced,
    isMobile,
    enableHover: !prefersReduced && !isMobile,
    ease: SOLAR_EASE,
    pageTransition: {
      duration: prefersReduced ? 0.01 : isMobile ? 0.14 : 0.2,
      ease: SOLAR_EASE
    },
    pageOffsetY: prefersReduced ? 0 : isMobile ? 4 : 8,
    cardDuration: prefersReduced ? 0.01 : isMobile ? 0.16 : 0.22,
    cardOffsetY: prefersReduced ? 0 : isMobile ? 5 : 8,
    staggerStep: prefersReduced ? 0 : isMobile ? 0.018 : 0.028,
    overlayDuration: prefersReduced ? 0.01 : isMobile ? 0.15 : 0.18
  };
}

/**
 * Smooth, non-blocking GPU-composited route/section entrance transition.
 */
export function MotionPage({ pageKey, className = '', children }) {
  const { prefersReduced, pageOffsetY, pageTransition } = useSolarMotion();

  return (
    <motion.div
      key={pageKey}
      initial={prefersReduced ? false : { opacity: 0, y: pageOffsetY }}
      animate={{ opacity: 1, y: 0 }}
      transition={pageTransition}
      className={className}
      data-testid="motion-page-transition"
    >
      {children}
    </motion.div>
  );
}

/**
 * Lightweight animated card for KPI stats and summary panels.
 */
export function SolarKpiCard({
  index = 0,
  className = '',
  onClick,
  interactive = false,
  children,
  ...rest
}) {
  const { prefersReduced, enableHover, cardDuration, cardOffsetY, staggerStep, ease } = useSolarMotion();
  const cappedDelay = prefersReduced ? 0 : Math.min(index, 5) * staggerStep;

  return (
    <motion.div
      initial={prefersReduced ? false : { opacity: 0, y: cardOffsetY }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: cardDuration, delay: cappedDelay, ease }}
      whileHover={enableHover ? { y: -2, transition: { duration: 0.16, ease } } : undefined}
      whileTap={interactive || onClick ? { scale: prefersReduced ? 1 : 0.985 } : undefined}
      onClick={onClick}
      className={className}
      data-mrs-kpi-card="true"
      {...rest}
    >
      {children}
    </motion.div>
  );
}

/**
 * GPU-accelerated vertical bar reveal (`scaleY` from bottom origin, zero layout reflow).
 */
export function SolarChartBar({
  index = 0,
  heightPct = 10,
  className = '',
  isSelected = false,
  children
}) {
  const { prefersReduced, isMobile, ease } = useSolarMotion();
  const delay = prefersReduced ? 0 : Math.min(index, 14) * (isMobile ? 0.015 : 0.025);

  return (
    <motion.div
      initial={prefersReduced ? false : { scaleY: 0.05, opacity: 0.35 }}
      animate={{
        scaleY: isSelected ? 1.02 : 1,
        opacity: 1
      }}
      transition={{
        duration: prefersReduced ? 0.01 : isMobile ? 0.28 : 0.38,
        delay,
        ease
      }}
      style={{ height: `${heightPct}%`, transformOrigin: 'bottom' }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/**
 * Animated dropdown menu / popover container using AnimatePresence.
 */
export function SolarDropdown({ isOpen, onClose, className = '', children, backdropClassName = '' }) {
  const { prefersReduced, isMobile, ease } = useSolarMotion();

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {onClose && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReduced ? 0.01 : 0.14 }}
              className={`fixed inset-0 z-40 ${backdropClassName}`}
              onClick={onClose}
            />
          )}
          <motion.div
            initial={prefersReduced ? { opacity: 1 } : { opacity: 0, y: isMobile ? -4 : -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
            style={{ transformOrigin: 'top right' }}
            className={className}
          >
            {children}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

/**
 * Notification row entrance & dismissal transition.
 */
export function SolarNotificationItem({ index = 0, onClick, className = '', title, children }) {
  const { prefersReduced, isMobile, ease } = useSolarMotion();

  return (
    <motion.div
      layout={!prefersReduced}
      initial={prefersReduced ? false : { opacity: 0, x: isMobile ? 6 : 10 }}
      animate={{ opacity: 1, x: 0 }}
      exit={prefersReduced ? { opacity: 0 } : { opacity: 0, x: -12, transition: { duration: 0.15 } }}
      transition={{
        duration: prefersReduced ? 0.01 : 0.2,
        delay: prefersReduced ? 0 : Math.min(index, 5) * 0.03,
        ease
      }}
      onClick={onClick}
      title={title}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/**
 * Accessible Framer Motion Modal shell with crisp backdrop blur fade + panel scale/lift.
 */
export function SolarModalShell({
  isOpen = true,
  onClose,
  maxWidth = '',
  panelClassName = '',
  backdropClassName = 'bg-slate-950/75 backdrop-blur-md',
  zIndexClass = 'z-50',
  children
}) {
  const { prefersReduced, isMobile, overlayDuration, ease } = useSolarMotion();
  const resolvedPanelClassName =
    panelClassName ||
    (maxWidth
      ? `w-full ${maxWidth} bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-y-auto max-h-[90vh] my-auto`
      : '');

  useEffect(() => {
    if (!isOpen || !onClose) return undefined;
    const handleEsc = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          role="dialog"
          aria-modal="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: overlayDuration }}
          className={`fixed inset-0 ${zIndexClass} flex items-center justify-center p-3 sm:p-4 overflow-y-auto ${backdropClassName}`}
          onClick={(e) => {
            if (e.target === e.currentTarget && onClose) onClose();
          }}
          data-testid="solar-modal-shell"
        >
          <motion.div
            initial={
              prefersReduced
                ? { opacity: 1 }
                : { opacity: 0, y: isMobile ? 10 : 14, scale: 0.96 }
            }
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              prefersReduced
                ? { opacity: 0 }
                : { opacity: 0, y: 6, scale: 0.97 }
            }
            transition={{ duration: overlayDuration, ease }}
            className={resolvedPanelClassName}
          >
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/**
 * Refined MRS SOLAR Navy (#0B132B) & Solar Yellow (#FFB703) loading indicator.
 */
export function SolarLoadingState({
  label = 'Loading solar portal...',
  sublabel = '',
  className = 'min-h-[55vh]',
  dark = false
}) {
  const prefersReduced = Boolean(useReducedMotion());

  return (
    <div
      className={`flex flex-col items-center justify-center p-8 text-center ${className}`}
      role="status"
      aria-live="polite"
      data-testid="solar-loading-state"
    >
      <div className="relative w-12 h-12 flex items-center justify-center mb-3.5">
        <div
          className={`absolute inset-0 rounded-full border-[3px] ${
            dark ? 'border-slate-700' : 'border-slate-200 dark:border-slate-800'
          }`}
        />
        <motion.div
          className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#FFB703] border-r-[#0B132B] dark:border-r-teal-400"
          animate={prefersReduced ? undefined : { rotate: 360 }}
          transition={
            prefersReduced
              ? undefined
              : { repeat: Infinity, duration: 0.95, ease: 'linear' }
          }
        />
        <motion.span
          className="w-3 h-3 rounded-full bg-[#FFB703] shadow-sm"
          animate={prefersReduced ? undefined : { scale: [0.85, 1.15, 0.85] }}
          transition={
            prefersReduced
              ? undefined
              : { repeat: Infinity, duration: 1.6, ease: 'easeInOut' }
          }
        />
      </div>
      <p className={`text-xs sm:text-sm font-bold tracking-wide ${dark ? 'text-white' : 'text-[#0B132B] dark:text-slate-200'}`}>
        {label}
      </p>
      {sublabel && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{sublabel}</p>
      )}
    </div>
  );
}

/**
 * Crisp animated SVG checkmark badge for form submissions, receipts & sync completions.
 */
export function SolarSuccessBadge({ message, submessage = '', className = '' }) {
  const { prefersReduced, ease } = useSolarMotion();

  return (
    <motion.div
      initial={prefersReduced ? false : { opacity: 0, scale: 0.95, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ duration: prefersReduced ? 0.01 : 0.24, ease }}
      className={`p-3.5 sm:p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-700/60 flex items-center space-x-3 ${className}`}
      role="status"
      data-testid="solar-success-badge"
    >
      <motion.div
        initial={prefersReduced ? false : { scale: 0.6 }}
        animate={{ scale: 1 }}
        transition={{ duration: prefersReduced ? 0.01 : 0.28, ease }}
        className="w-8 h-8 rounded-full bg-[#0B132B] border-2 border-[#FFB703] flex items-center justify-center shrink-0 shadow-sm"
      >
        <svg viewBox="0 0 24 24" className="w-4 h-4 text-[#FFB703]" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <motion.path
            d="M5 13l4 4L19 7"
            initial={prefersReduced ? { pathLength: 1 } : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: prefersReduced ? 0.01 : 0.34, delay: prefersReduced ? 0 : 0.08, ease }}
          />
        </svg>
      </motion.div>
      <div className="text-left min-w-0">
        <p className="text-xs sm:text-sm font-bold text-emerald-900 dark:text-emerald-100 leading-snug">
          {message}
        </p>
        {submessage && (
          <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5">{submessage}</p>
        )}
      </div>
    </motion.div>
  );
}
