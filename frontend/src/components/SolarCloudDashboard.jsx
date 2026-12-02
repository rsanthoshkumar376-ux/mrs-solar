import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Cloud, Sun, Zap, RefreshCw, Wifi, WifiOff, Smartphone, Monitor,
  CheckCircle2, Clock, AlertTriangle, Lock, LogOut, User, PlusCircle,
  ShieldCheck, TrendingUp, Gift, X, Search, Database, IndianRupee
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import api from '../utils/api.js';
import SolarCloudCharts from './SolarCloudCharts.jsx';
import SolarCloudAiAnalytics from './SolarCloudAiAnalytics.jsx';
import TurnstileWidget from './TurnstileWidget.jsx';
import { trackEvent, useFeatureFlag } from '../utils/posthog.js';
import { AnimatePresence } from 'framer-motion';
import {
  SolarKpiCard,
  SolarLoadingState,
  SolarModalShell,
  SolarSuccessBadge
} from './MotionPrimitives.jsx';
import {
  detectDevicePlatform,
  getScopedCacheKey,
  saveCloudSnapshot,
  getCloudSnapshot,
  enqueuePendingReading,
  getPendingReadings,
  removePendingReadings
} from '../utils/solarCloudSync.js';

function formatSyncTime(iso) {
  if (!iso) return 'Not synced yet';
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    return iso;
  }
}

export default function SolarCloudDashboard({ isTa: isTaProp, referralCode = '' }) {
  const { t, i18n } = useTranslation();
  const isTa = typeof isTaProp === 'boolean' ? isTaProp : (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('ta');
  const { user, login, logout } = useAuth();
  const devicePlatform = detectDevicePlatform();
  const aiInsightsEnabled = useFeatureFlag('solar-cloud-ai-insights', true);

  useEffect(() => {
    if (user && user.role !== 'worker') {
      trackEvent('customer_solar_cloud_viewed', {
        portal_section: user.role === 'customer' ? 'customer' : user.role,
        platform: devicePlatform
      });
      trackEvent('feature_adopted', {
        feature: 'solar_cloud',
        portal_section: user.role === 'customer' ? 'customer' : user.role
      });
    }
  }, [user?.role]);

  // Inline Login form states (when unauthenticated in Referral Portal)
  const [loginId, setLoginId] = useState('');
  const [loginPass, setLoginPass] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);

  // Dashboard state
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncToast, setSyncToast] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [dashboard, setDashboard] = useState(null);
  const [fleetOverview, setFleetOverview] = useState(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [fleetFilter, setFleetFilter] = useState('all'); // 'all' | 'referral'
  const [fleetSearch, setFleetSearch] = useState('');

  // Connectivity & Offline Sync state
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [servingFromCache, setServingFromCache] = useState(false);
  const [cachedAtTime, setCachedAtTime] = useState(null);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(true);

  // History filter
  const [historyFilter, setHistoryFilter] = useState('all'); // 'all' | 'actual' | 'demo'

  // Log Meter Reading modal
  const [showLogModal, setShowLogModal] = useState(false);
  const [logSaving, setLogSaving] = useState(false);
  const [logForm, setLogForm] = useState({
    date: new Date().toISOString().split('T')[0],
    unitsGenerated: '',
    unitsConsumed: '',
    gridExport: '',
    gridImport: '',
    runtimeHours: '7.5',
    notes: ''
  });

  const isPrivileged = user?.role === 'admin' || user?.role === 'manager';
  const cacheKey = getScopedCacheKey(user, isPrivileged ? (selectedCustomerId || 'fleet') : user?.customerId);
  const flushingRef = useRef(false);

  // Refresh pending queue count
  const refreshQueueCount = useCallback(async () => {
    if (!cacheKey) {
      setPendingQueueCount(0);
      return 0;
    }
    const items = await getPendingReadings(cacheKey);
    setPendingQueueCount(items.length);
    return items.length;
  }, [cacheKey]);

  // Flush offline queued readings automatically when connectivity returns
  const flushOfflineQueue = useCallback(async () => {
    if (!user || user.role === 'worker' || !cacheKey || flushingRef.current || !navigator.onLine) return 0;
    const pending = await getPendingReadings(cacheKey);
    if (pending.length === 0) return 0;

    flushingRef.current = true;
    try {
      const targetId = isPrivileged ? (selectedCustomerId || dashboard?.account?.customerId) : user.customerId;
      if (!targetId) return 0;

      const readingsPayload = pending.map(p => p.reading);
      const res = await api.post('/solar-cloud/sync', {
        customerId: targetId,
        readings: readingsPayload,
        devicePlatform,
        syncType: 'offline_flush'
      });

      await removePendingReadings(cacheKey, pending.map(p => p.localId));
      setPendingQueueCount(0);

      if (res.data?.dashboard) {
        setDashboard(res.data.dashboard);
        await saveCloudSnapshot(cacheKey, { dashboard: res.data.dashboard, fleetOverview });
      }

      setSyncToast(isTa
        ? `இணையம் திரும்பியது: ஆஃப்லைன் ${pending.length} அளவீடு(கள்) கிளவுடில் ஒத்திசைக்கப்பட்டன!`
        : `Connectivity restored: Auto-synced ${pending.length} offline reading(s) to Cloud!`);
      setTimeout(() => setSyncToast(''), 5000);
      return pending.length;
    } catch (err) {
      console.warn('Offline queue flush deferred:', err.message);
      return 0;
    } finally {
      flushingRef.current = false;
    }
  }, [user, cacheKey, isPrivileged, selectedCustomerId, dashboard?.account?.customerId, devicePlatform, fleetOverview, isTa]);

  // Fetch Cloud Dashboard or load Offline Cache
  const loadSolarCloud = useCallback(async (custOverride = null, silent = false) => {
    if (!user || user.role === 'worker') return;
    const targetId = custOverride !== null ? custOverride : selectedCustomerId;
    const activeKey = getScopedCacheKey(user, isPrivileged ? (targetId || 'fleet') : user.customerId);

    if (!silent) setLoading(true);
    setErrorMsg('');

    try {
      // Flush pending offline items first if online
      if (navigator.onLine) {
        await flushOfflineQueue();
      }

      const params = new URLSearchParams();
      if (isPrivileged && targetId) params.set('customerId', targetId);
      if (isPrivileged && fleetFilter === 'referral') params.set('referralOnly', 'true');

      const res = await api.get(`/solar-cloud/dashboard${params.toString() ? `?${params.toString()}` : ''}`);
      const payload = res.data;

      setDashboard(payload.dashboard || null);
      if (payload.fleetOverview) {
        setFleetOverview(payload.fleetOverview);
        if (!targetId && payload.dashboard?.account?.customerId) {
          setSelectedCustomerId(payload.dashboard.account.customerId);
        }
      }
      if (payload.dashboard?.cloudSync?.autoSyncEnabled !== undefined) {
        setAutoSyncEnabled(Boolean(payload.dashboard.cloudSync.autoSyncEnabled));
      }

      setServingFromCache(false);
      setCachedAtTime(null);

      // Save strictly scoped offline cache
      const finalKey = getScopedCacheKey(user, isPrivileged ? (payload.dashboard?.account?.customerId || 'fleet') : user.customerId);
      await saveCloudSnapshot(finalKey, {
        dashboard: payload.dashboard,
        fleetOverview: payload.fleetOverview || null
      });
    } catch (err) {
      // Network offline or unreachable: load encrypted-scope local cache for this user ONLY
      const cached = await getCloudSnapshot(activeKey);
      if (cached?.data?.dashboard) {
        setDashboard(cached.data.dashboard);
        if (cached.data.fleetOverview) setFleetOverview(cached.data.fleetOverview);
        setServingFromCache(true);
        setCachedAtTime(cached.cachedAt);
      } else {
        setErrorMsg(err.response?.data?.message || 'Unable to load Solar Cloud telemetry right now.');
      }
    } finally {
      if (!silent) setLoading(false);
      refreshQueueCount();
    }
  }, [user, isPrivileged, selectedCustomerId, fleetFilter, flushOfflineQueue, refreshQueueCount]);

  // Initial load & role updates
  useEffect(() => {
    if (user && user.role !== 'worker') {
      loadSolarCloud();
    } else {
      setDashboard(null);
      setFleetOverview(null);
    }
  }, [user?.role, user?.customerId, selectedCustomerId, fleetFilter]);

  // Online / Offline & Window Focus listeners for auto-sync
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      loadSolarCloud(null, true);
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleFocus = () => {
      if (navigator.onLine && autoSyncEnabled && user && user.role !== 'worker') {
        loadSolarCloud(null, true);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
    };
  }, [loadSolarCloud, autoSyncEnabled, user]);

  // Periodic background auto-sync every 30s when online & enabled
  useEffect(() => {
    if (!autoSyncEnabled || !isOnline || !user || user.role === 'worker') return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        loadSolarCloud(null, true);
      }
    }, 30000);
    return () => clearInterval(interval);
  }, [autoSyncEnabled, isOnline, user, loadSolarCloud]);

  // Handle Inline Login inside Referral Portal
  const handleInlineLogin = async (e) => {
    e.preventDefault();
    if (!turnstileToken) {
      setLoginError(isTa ? 'தயவுசெய்து பாதுகாப்பு சரிபார்ப்பு முடியும் வரை காத்திருக்கவும்.' : 'Security verification is still running or failed. Please retry below.');
      return;
    }
    setLoginError('');
    setLoggingIn(true);
    try {
      await login(loginId.trim(), loginPass.trim(), turnstileToken);
      setLoginPass('');
    } catch (err) {
      setLoginError(err.response?.data?.error || err.response?.data?.message || 'Invalid credentials. Try your Customer ID / Name and mobile number.');
    } finally {
      setTurnstileToken('');
      setTurnstileReset((prev) => prev + 1);
      setLoggingIn(false);
    }
  };

  // Manual Cloud Sync Trigger
  const handleManualSync = async () => {
    if (!user || syncing) return;
    const targetId = isPrivileged ? (selectedCustomerId || dashboard?.account?.customerId) : user.customerId;
    if (!targetId) return;

    if (!navigator.onLine) {
      setSyncToast(isTa ? 'ஆஃப்லைன் நிலை: இணையம் கிடைத்தவுடன் தானாக ஒத்திசைக்கப்படும்.' : 'Currently offline: cached view shown. Will auto-sync as soon as online.');
      setTimeout(() => setSyncToast(''), 4000);
      return;
    }

    try {
      setSyncing(true);
      await flushOfflineQueue();
      const res = await api.post('/solar-cloud/sync', {
        customerId: targetId,
        devicePlatform,
        syncType: 'manual'
      });
      if (res.data?.dashboard) {
        setDashboard(res.data.dashboard);
        await saveCloudSnapshot(cacheKey, { dashboard: res.data.dashboard, fleetOverview });
      }
      setServingFromCache(false);
      trackEvent('customer_solar_cloud_synced', {
        portal_section: user?.role === 'customer' ? 'customer' : (user?.role || 'customer'),
        platform: devicePlatform,
        sync_type: 'manual'
      });
      setSyncToast(isTa ? `கிளவுட் ஒத்திசைக்கப்பட்டது (${devicePlatform})` : `Cloud synchronized from ${devicePlatform}!`);
      setTimeout(() => setSyncToast(''), 3500);
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  // Toggle Auto-Sync preference across Web & Android
  const handleToggleAutoSync = async () => {
    const nextVal = !autoSyncEnabled;
    setAutoSyncEnabled(nextVal);
    if (!navigator.onLine) return;
    try {
      const targetId = isPrivileged ? (selectedCustomerId || dashboard?.account?.customerId) : user?.customerId;
      if (targetId) {
        await api.post('/solar-cloud/settings', {
          customerId: targetId,
          autoSyncEnabled: nextVal,
          devicePlatform
        });
      }
    } catch {}
  };

  // Submit Actual Solar Meter Reading (Online Cloud Sync OR Offline Cache Queue)
  const handleSaveMeterReading = async (e) => {
    e.preventDefault();
    if (!logForm.unitsGenerated) return;

    const targetId = isPrivileged ? (selectedCustomerId || dashboard?.account?.customerId) : user?.customerId;
    if (!targetId) return;

    const readingPayload = {
      date: logForm.date,
      unitsGenerated: Number(logForm.unitsGenerated),
      unitsConsumed: logForm.unitsConsumed !== '' ? Number(logForm.unitsConsumed) : undefined,
      gridExport: logForm.gridExport !== '' ? Number(logForm.gridExport) : undefined,
      gridImport: logForm.gridImport !== '' ? Number(logForm.gridImport) : undefined,
      runtimeHours: Number(logForm.runtimeHours) || 7.5,
      notes: logForm.notes || `Meter reading logged via ${devicePlatform}`
    };

    setLogSaving(true);
    try {
      if (!navigator.onLine) {
        // Store in Offline Queue & update local cached UI optimistically
        await enqueuePendingReading(cacheKey, readingPayload);
        await refreshQueueCount();

        if (dashboard) {
          const newRow = {
            id: `QUEUED-${readingPayload.date}-${Date.now()}`,
            date: readingPayload.date,
            unitsGenerated: readingPayload.unitsGenerated,
            homeConsumedKwh: readingPayload.unitsConsumed ?? Math.round(readingPayload.unitsGenerated * 0.68 * 10) / 10,
            gridExportKwh: readingPayload.gridExport ?? Math.round(readingPayload.unitsGenerated * 0.32 * 10) / 10,
            gridImportKwh: readingPayload.gridImport ?? 0,
            runtimeHours: readingPayload.runtimeHours,
            savingsInr: Math.round(readingPayload.unitsGenerated * 6.5),
            performancePct: 100,
            isActual: true,
            dataLabel: 'Actual Reading (Offline Queued)',
            sourceDevice: devicePlatform,
            syncStatus: 'Pending Auto-Sync',
            loggedAt: new Date().toISOString(),
            notes: readingPayload.notes
          };
          const updatedDash = {
            ...dashboard,
            history: [newRow, ...(dashboard.history || []).filter(h => h.date !== newRow.date)]
          };
          setDashboard(updatedDash);
          await saveCloudSnapshot(cacheKey, { dashboard: updatedDash, fleetOverview });
        }

        setSyncToast(isTa ? 'ஆஃப்லைனில் சேமிக்கப்பட்டது! இணையம் வந்ததும் தானாக கிளவுடில் சேரும்.' : 'Saved to Offline Cache! Will auto-sync to Cloud when connectivity returns.');
        setShowLogModal(false);
        setTimeout(() => setSyncToast(''), 5000);
        return;
      }

      const res = await api.post('/solar-cloud/sync', {
        customerId: targetId,
        reading: readingPayload,
        devicePlatform,
        syncType: 'meter_log'
      });

      if (res.data?.dashboard) {
        setDashboard(res.data.dashboard);
        await saveCloudSnapshot(cacheKey, { dashboard: res.data.dashboard, fleetOverview });
      }
      setShowLogModal(false);
      setLogForm({
        date: new Date().toISOString().split('T')[0],
        unitsGenerated: '',
        unitsConsumed: '',
        gridExport: '',
        gridImport: '',
        runtimeHours: '7.5',
        notes: ''
      });
      setSyncToast(res.data?.message || 'Actual reading synced to Solar Cloud!');
      setTimeout(() => setSyncToast(''), 4000);
    } catch (err) {
      // Fallback to offline queue if request fails due to connectivity drop
      if (!err.response) {
        await enqueuePendingReading(cacheKey, readingPayload);
        await refreshQueueCount();
        setShowLogModal(false);
        setSyncToast('Connection lost: Reading safely queued offline for auto-sync!');
        setTimeout(() => setSyncToast(''), 5000);
      } else {
        setErrorMsg(err.response?.data?.message || 'Failed to save solar reading.');
      }
    } finally {
      setLogSaving(false);
    }
  };

  const filteredFleet = (fleetOverview?.installations || []).filter(item => {
    if (fleetFilter === 'referral' && !item.isReferralLinked) return false;
    if (fleetSearch.trim()) {
      const q = fleetSearch.toLowerCase();
      return (
        String(item.fullName || '').toLowerCase().includes(q) ||
        String(item.customerId || '').toLowerCase().includes(q) ||
        String(item.referralLinkInfo?.referrerName || '').toLowerCase().includes(q) ||
        String(item.referralLinkInfo?.referralCode || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const filteredHistory = (dashboard?.history || []).filter(row => {
    if (historyFilter === 'actual') return row.isActual;
    if (historyFilter === 'demo') return !row.isActual;
    return true;
  });

  const kpis = dashboard?.kpis;
  const acct = dashboard?.account;
  const cloudSync = dashboard?.cloudSync;

  return (
    <section id="solar-cloud" className="py-14 sm:py-20 px-4 sm:px-6 bg-gradient-to-b from-[#070d1c] via-[#0a142d] to-slate-950 border-y border-blue-900/60 relative overflow-hidden">
      {/* Subtle Navy / Yellow ambient glows */}
      <div className="absolute -top-24 -right-24 w-80 h-80 bg-amber-500/10 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute -bottom-24 -left-24 w-80 h-80 bg-blue-600/15 rounded-full blur-3xl pointer-events-none"></div>

      <div className="max-w-7xl mx-auto relative z-10 space-y-8">
        {/* SECTION HEADER */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-amber-300 text-[10px] font-black uppercase tracking-widest">
              <Cloud className="w-3.5 h-3.5 text-yellow-300" />
              <span>{isTa ? 'MRS SOLAR கிளவுட் கண்காணிப்பு' : 'MRS SOLAR CLOUD • ON-GRID MONITORING'}</span>
            </div>
            <h2 className="text-2xl sm:text-4xl font-black text-white tracking-tight">
              {isTa ? 'சோலார் கிளவுட் — நேரடி மின் உற்பத்தி & AI பகுப்பாய்வு' : 'Solar Cloud — Grid-Connected Generation & AI Hub'}
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 max-w-2xl">
              {isTa
                ? 'நேரடி ஆன்-கிரிட் சோலார் மின் உற்பத்தி, TNEB ஏற்றுமதி, இணையதளம் & ஆண்ட்ராய்டு ஆப் தானியங்கி கிளவுட் ஒத்திசைவு.'
                : 'Cloud-synchronized rooftop generation, TANGEDCO EB grid export, offline caching, and AI forecasts across Web & Android.'}
            </p>
          </div>

          {user && (
            <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto">
              <div className="px-3 py-2 rounded-xl bg-blue-950/80 border border-blue-800/80 flex items-center space-x-2 text-xs">
                <User className="w-3.5 h-3.5 text-amber-400" />
                <span className="font-bold text-white">{user.fullName || user.username}</span>
                <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-500 text-slate-950">
                  {user.role}
                </span>
              </div>
              <button
                type="button"
                onClick={logout}
                className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-300 hover:text-white flex items-center space-x-1.5 transition-colors"
                title="Sign out of Solar Cloud"
              >
                <LogOut className="w-3.5 h-3.5 text-orange-400" />
                <span>{isTa ? 'வெளியேறு' : 'Sign Out'}</span>
              </button>
            </div>
          )}
        </div>

        {/* ============================================================== */}
        {/* CASE 1: UNAUTHENTICATED VIEW (PRIVACY-PRESERVING SIGN-IN GATE) */}
        {/* ============================================================== */}
        {!user && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <div className="lg:col-span-7 rounded-3xl bg-[#0d152a] border border-blue-900/70 p-6 sm:p-8 space-y-6 shadow-2xl">
              <div className="flex items-start space-x-3.5">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-orange-500 to-yellow-400 text-slate-950 flex items-center justify-center shrink-0 shadow-lg">
                  <Lock className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg sm:text-xl font-black text-white">
                    {isTa ? 'உங்கள் தனிப்பட்ட சோலார் கிளவுட் கணக்கில் உள்நுழையவும்' : 'Sign In to Access Your Private Solar Cloud'}
                  </h3>
                  <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                    {isTa
                      ? 'வாடிக்கையாளர் தனியுரிமைக்காக உங்கள் சோலார் உற்பத்தி மற்றும் EB சேமிப்பு விபரங்கள் பாதுகாக்கப்பட்டுள்ளன. பிற வாடிக்கையாளர்களின் தரவு ஒருபோதும் காட்டப்படாது.'
                      : 'Solar monitoring data is strictly isolated per customer account. Sign in with your MRS SOLAR Customer Account (including referral installations) or Administrator credentials directly inside the Referral Portal.'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-blue-900/60 space-y-1">
                  <Sun className="w-4 h-4 text-yellow-400" />
                  <p className="text-xs font-extrabold text-white">Daily / Monthly / Yearly</p>
                  <p className="text-[11px] text-slate-400">Live & historical grid-tied kWh charts</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-blue-900/60 space-y-1">
                  <Smartphone className="w-4 h-4 text-orange-400" />
                  <p className="text-xs font-extrabold text-white">Web ↔ Android Sync</p>
                  <p className="text-[11px] text-slate-400">Offline caching with instant cloud auto-sync</p>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-blue-900/60 space-y-1">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <p className="text-xs font-extrabold text-white">Zero Cross-Leak</p>
                  <p className="text-[11px] text-slate-400">Account-scoped access + Admin referral view</p>
                </div>
              </div>

              {referralCode && (
                <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-400/30 flex items-center space-x-2.5 text-xs text-amber-200">
                  <Gift className="w-4 h-4 text-yellow-300 shrink-0" />
                  <span>
                    Referral Code Active: <strong className="font-mono text-white">{referralCode}</strong> — Registered referral installations automatically sync their Solar Cloud data upon activation.
                  </span>
                </div>
              )}
            </div>

            <div className="lg:col-span-5 rounded-3xl bg-white text-slate-900 p-6 sm:p-8 shadow-2xl space-y-5 border-2 border-amber-400/70">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-orange-600 bg-orange-100 px-2.5 py-0.5 rounded-full">
                  Authenticated Access
                </span>
                <h4 className="text-lg font-black text-slate-900 mt-1.5">
                  {isTa ? 'சோலார் கிளவுட் உள்நுழைவு' : 'Solar Cloud Sign In'}
                </h4>
                <p className="text-xs text-slate-500">
                  Use your existing Customer ID / Mobile / Admin login.
                </p>
              </div>

              {loginError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{loginError}</span>
                </div>
              )}

              <form onSubmit={handleInlineLogin} className="space-y-3.5 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Customer ID / Name / Admin Username
                  </label>
                  <input
                    type="text"
                    required
                    value={loginId}
                    onChange={(e) => setLoginId(e.target.value)}
                    placeholder="e.g. SOL-1001 or your mobile / name"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-300 text-slate-900 font-semibold outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Password (Default: 10-digit Mobile Number)
                  </label>
                  <input
                    type="password"
                    required
                    value={loginPass}
                    onChange={(e) => setLoginPass(e.target.value)}
                    placeholder="Enter password"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-300 text-slate-900 font-semibold outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-200"
                  />
                </div>

                <TurnstileWidget
                  appearance="interaction-only"
                  theme="light"
                  action="solar_cloud_login"
                  compact
                  resetTrigger={turnstileReset}
                  onVerify={(tok) => setTurnstileToken(tok)}
                  onExpire={() => setTurnstileToken('')}
                  onError={(msg) => setLoginError(msg || 'Security verification failed. Please retry.')}
                />

                <button
                  type="submit"
                  disabled={loggingIn || !turnstileToken}
                  className="w-full py-3 rounded-xl bg-gradient-to-r from-[#0f172a] via-[#1e293b] to-blue-950 hover:from-slate-900 hover:to-blue-900 text-white font-black text-xs shadow-lg flex items-center justify-center space-x-2 transition-all disabled:opacity-60"
                >
                  <Cloud className="w-4 h-4 text-yellow-400" />
                  <span>{loggingIn ? 'Authenticating...' : (isTa ? 'சோலார் கிளவுட் திறக்கவும்' : 'Unlock My Solar Cloud')}</span>
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* CASE 2: WORKER ROLE NOTICE (NO CUSTOMER SOLAR EXPOSURE)        */}
        {/* ============================================================== */}
        {user && user.role === 'worker' && (
          <div className="p-6 rounded-3xl bg-[#0d152a] border border-amber-500/40 text-center space-y-2">
            <ShieldCheck className="w-10 h-10 text-amber-400 mx-auto" />
            <h3 className="text-base font-black text-white">Customer & Administrator Access Only</h3>
            <p className="text-xs text-slate-300 max-w-lg mx-auto">
              Private customer Solar Cloud generation telemetry is strictly protected and restricted to the account owner and authorized Administrators / Operations Managers.
            </p>
          </div>
        )}

        {/* ============================================================== */}
        {/* CASE 3: AUTHORIZED SOLAR CLOUD WORKSPACE                       */}
        {/* ============================================================== */}
        {user && user.role !== 'worker' && (
          <div className="space-y-6">

            {/* ADMINISTRATOR / MANAGER FLEET & REFERRAL-LINKED MONITOR */}
            {isPrivileged && fleetOverview && (
              <div className="rounded-3xl bg-[#0d152a] border-2 border-amber-400/40 p-5 sm:p-6 shadow-xl space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-blue-900/60">
                  <div>
                    <div className="flex items-center space-x-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-400 text-slate-950">
                        {user.role === 'admin' ? 'Owner / Admin Monitor' : 'Manager Fleet View'}
                      </span>
                      <h3 className="text-base font-black text-white">
                        {isTa ? 'பரிந்துரை & வாடிக்கையாளர் சோலார் கண்காணிப்பு' : 'Referral-Linked & Customer Solar Cloud Monitor'}
                      </h3>
                    </div>
                    <p className="text-[11px] text-slate-300 mt-1">
                      Select any customer installation below to inspect Solar Cloud generation, sync status, and AI reports. Filter by Referral-Linked installations to monitor referred accounts directly.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="px-3 py-1.5 rounded-xl bg-slate-950 border border-blue-900 text-xs">
                      <span className="text-slate-400">Total Sites: </span>
                      <strong className="text-white font-mono">{fleetOverview.totalInstallations}</strong>
                    </div>
                    <div className="px-3 py-1.5 rounded-xl bg-amber-500/15 border border-amber-400/40 text-xs">
                      <span className="text-amber-200">Referral-Linked: </span>
                      <strong className="text-yellow-300 font-mono">{fleetOverview.referralLinkedCount}</strong>
                    </div>
                    <div className="px-3 py-1.5 rounded-xl bg-orange-500/15 border border-orange-500/40 text-xs">
                      <span className="text-orange-200">Drop Alerts: </span>
                      <strong className="text-orange-300 font-mono">{fleetOverview.activeDropAlertsCount}</strong>
                    </div>
                  </div>
                </div>

                {/* Filter + Search Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="inline-flex p-1 rounded-xl bg-slate-950 border border-blue-900/60 self-start">
                    <button
                      type="button"
                      onClick={() => setFleetFilter('all')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                        fleetFilter === 'all' ? 'bg-white text-slate-950 shadow' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      All Solar Sites ({fleetOverview.installations?.length || 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setFleetFilter('referral')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center space-x-1.5 ${
                        fleetFilter === 'referral' ? 'bg-gradient-to-r from-orange-500 to-amber-400 text-slate-950 shadow' : 'text-amber-300 hover:text-white'
                      }`}
                    >
                      <Gift className="w-3.5 h-3.5" />
                      <span>Referral-Linked ({fleetOverview.referralLinkedCount})</span>
                    </button>
                  </div>

                  <div className="relative w-full sm:w-64">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={fleetSearch}
                      onChange={(e) => setFleetSearch(e.target.value)}
                      placeholder="Search ID, name or referral code..."
                      className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-blue-900 text-xs text-white placeholder-slate-500 outline-none focus:border-amber-400"
                    />
                  </div>
                </div>

                {/* Installations Selector Grid */}
                {filteredFleet.length === 0 ? (
                  <div className="p-4 rounded-2xl bg-slate-950/60 border border-blue-900/60 text-xs text-slate-400 text-center">
                    No solar installations match this filter yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-60 overflow-y-auto pr-1">
                    {filteredFleet.map(site => {
                      const isActive = (selectedCustomerId || acct?.customerId) === site.customerId;
                      return (
                        <button
                          key={site.customerId}
                          type="button"
                          onClick={() => setSelectedCustomerId(site.customerId)}
                          className={`text-left p-3.5 rounded-2xl border transition-all space-y-1.5 ${
                            isActive
                              ? 'bg-gradient-to-br from-blue-900/80 to-slate-900 border-amber-400 shadow-lg ring-1 ring-amber-400'
                              : 'bg-slate-950/70 border-blue-900/60 hover:border-amber-400/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-white text-xs truncate">{site.fullName}</span>
                            <span className="font-mono text-[10px] font-bold text-amber-300">{site.customerId}</span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-300">
                            <span>{site.solarCapacityKw} kW • {site.district}</span>
                            <span className="font-mono font-bold text-yellow-300">{site.todayGenerationKwh} kWh today</span>
                          </div>
                          <div className="flex items-center justify-between gap-1 pt-1">
                            {site.isReferralLinked ? (
                              <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[9px] font-black bg-amber-500/20 text-amber-300 border border-amber-400/40">
                                <Gift className="w-2.5 h-2.5" />
                                <span>Ref: {site.referralLinkInfo?.referrerName || site.referralLinkInfo?.referralCode}</span>
                              </span>
                            ) : (
                              <span className="text-[9px] text-slate-500 font-semibold">Direct Installation</span>
                            )}
                            <span className="text-[9px] font-bold text-emerald-300">
                              Perf: {site.performancePct}%
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* CLOUD SYNC, CONNECTIVITY & OFFLINE CACHE STATUS BAR */}
            <div className="rounded-3xl bg-[#0d152a] border border-blue-900/80 p-4 sm:p-5 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Online / Offline Badge */}
                  <span className={`inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-[11px] font-black ${
                    isOnline && !servingFromCache
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-400/40 animate-pulse'
                  }`}>
                    {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                    <span>
                      {isOnline && !servingFromCache
                        ? t('solarCloud.onlineBadge')
                        : t('solarCloud.offlineBadge')}
                    </span>
                  </span>

                  {/* Cross-Platform Sync Indicator */}
                  <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-blue-950 text-white border border-blue-800">
                    {devicePlatform === 'Android App' ? <Smartphone className="w-3.5 h-3.5 text-yellow-300" /> : <Monitor className="w-3.5 h-3.5 text-yellow-300" />}
                    <span>{devicePlatform} ↔ Android & Web Cloud</span>
                  </span>

                  {/* Pending Offline Queue Badge */}
                  {pendingQueueCount > 0 && (
                    <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-orange-500 text-slate-950">
                      <Database className="w-3 h-3" />
                      <span>{pendingQueueCount} Pending Offline Sync</span>
                    </span>
                  )}

                  {/* Customer Referral Provenance Badge (Account-Scoped Only) */}
                  {acct?.referralContext?.isReferredCustomer && (
                    <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-500/20 text-yellow-300 border border-amber-400/40">
                      <Gift className="w-3 h-3" />
                      <span>Referral Solar Account ({acct.referralContext.referredUnderCode})</span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-300">
                  <span className="flex items-center space-x-1">
                    <Clock className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      <strong>{t('solarCloud.lastSyncLabel')}</strong>{' '}
                      {cachedAtTime || cloudSync?.lastSyncedAt
                        ? formatSyncTime(cachedAtTime || cloudSync?.lastSyncedAt)
                        : t('solarCloud.notSyncedYet')}
                    </span>
                  </span>
                  {acct && (
                    <span>
                      <strong>Plant:</strong> {acct.fullName} ({acct.customerId}) • <strong className="text-yellow-300">{acct.solarCapacityKw} kW</strong> {acct.systemArchitecture}
                    </span>
                  )}
                </div>
              </div>

              {/* Sync Controls */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleAutoSync}
                  className={`px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                    autoSyncEnabled
                      ? 'bg-blue-950/90 border-emerald-500/50 text-emerald-300'
                      : 'bg-slate-950 border-slate-700 text-slate-400'
                  }`}
                >
                  Auto-Sync: {autoSyncEnabled ? 'ON (30s)' : 'OFF'}
                </button>

                <button
                  type="button"
                  onClick={handleManualSync}
                  disabled={syncing || loading}
                  className="px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-950 font-extrabold text-xs shadow-md flex items-center space-x-1.5 transition-all disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-orange-600' : 'text-blue-900'}`} />
                  <span>{syncing ? t('solarCloud.syncingBtn') : t('solarCloud.syncNowBtn')}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowLogModal(true)}
                  className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-400 hover:from-orange-400 hover:to-yellow-300 text-slate-950 font-black text-xs shadow-md shadow-orange-500/20 flex items-center space-x-1.5 transition-all"
                >
                  <PlusCircle className="w-3.5 h-3.5" />
                  <span>{t('solarCloud.logReadingBtn')}</span>
                </button>
              </div>
            </div>

            <AnimatePresence>
              {syncToast && (
                <SolarSuccessBadge message={syncToast} />
              )}
            </AnimatePresence>

            {errorMsg && (
              <div className="p-3 rounded-2xl bg-red-500/15 border border-red-400/50 text-red-200 text-xs font-bold flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* ACTUAL vs DEMONSTRATION CLARITY NOTICE */}
            {dashboard && (
              <div className="p-3.5 rounded-2xl bg-blue-950/60 border border-blue-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center space-x-2">
                  <Sun className="w-4 h-4 text-yellow-400 shrink-0" />
                  <span className="text-slate-200">
                    {acct?.hasLiveHardwareMeter
                      ? `Tracking ${kpis?.actualLoggedDaysCount || 0} actual verified meter log(s). Unlogged calendar dates show clearly labeled "Estimated / Demo" capacity projections.`
                      : 'Live inverter hardware telemetry is not yet paired for this site — displaying clearly labeled "Estimated / Demo" grid-connected baselines until you log an actual meter reading.'}
                  </span>
                </div>
                <div className="flex items-center space-x-2 shrink-0">
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[10px] border border-emerald-500/30">
                    {t('solarCloud.actualTag')}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold text-[10px] border border-amber-400/30">
                    {t('solarCloud.estimatedTag')}
                  </span>
                </div>
              </div>
            )}

            {loading && !dashboard ? (
              <div className="rounded-3xl bg-[#0d152a] border border-blue-900/60">
                <SolarLoadingState dark label="Loading Solar Cloud telemetry..." className="py-12" />
              </div>
            ) : dashboard && kpis ? (
              <>
                {/* 6 CORE SOLAR CLOUD KPI CARDS */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {/* 1. Total Solar Energy Generated */}
                  <SolarKpiCard index={0} className="rounded-2xl bg-[#0d152a] border border-blue-900/80 p-5 shadow-lg space-y-2 border-l-4 border-l-[#FFB703]">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {isTa ? 'மொத்த சோலார் உற்பத்தி' : 'Total Solar Energy Generated'}
                      </span>
                      <Sun className="w-5 h-5 text-[#FFB703]" />
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-white font-mono">
                      {kpis.totalEnergyGeneratedKwh.toLocaleString('en-IN')} <span className="text-sm font-bold text-[#FFB703]">kWh</span>
                    </p>
                    <p className="text-[11px] text-slate-300">
                      Actual Logged: <strong className="text-emerald-300">{kpis.actualLoggedTotalKwh} kWh</strong> • Est. Baseline: <strong className="text-amber-300">{kpis.estimatedBaselineTotalKwh} kWh</strong>
                    </p>
                  </SolarKpiCard>

                  {/* 2. Today's Solar Generation */}
                  <SolarKpiCard index={1} className="rounded-2xl bg-[#0d152a] border border-blue-900/80 p-5 shadow-lg space-y-2 border-l-4 border-l-orange-500">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {isTa ? 'இன்றைய உற்பத்தி' : "Today's Solar Generation"}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${
                        kpis.todayIsActual
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
                      }`}>
                        {kpis.todayDataLabel}
                      </span>
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-orange-300 font-mono">
                      {kpis.todayGenerationKwh} <span className="text-sm font-bold text-white">kWh</span>
                    </p>
                    <p className="text-[11px] text-slate-300">
                      Live Grid-Connected {acct?.solarCapacityKw} kW Array ({acct?.district})
                    </p>
                  </SolarKpiCard>

                  {/* 3. Monthly Solar Generation */}
                  <SolarKpiCard index={2} className="rounded-2xl bg-[#0d152a] border border-blue-900/80 p-5 shadow-lg space-y-2 border-l-4 border-l-amber-400">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {isTa ? 'இந்த மாத உற்பத்தி' : 'Monthly Solar Generation'}
                      </span>
                      <TrendingUp className="w-5 h-5 text-amber-400" />
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-white font-mono">
                      {kpis.monthlyGenerationKwh.toLocaleString('en-IN')} <span className="text-sm font-bold text-amber-300">kWh</span>
                    </p>
                    <p className="text-[11px] text-slate-300">
                      Actual MTD: <strong className="text-emerald-300">{kpis.monthlyActualKwh} kWh</strong> • Projected: <strong className="text-amber-300">{kpis.monthlyEstimatedKwh} kWh</strong>
                    </p>
                  </SolarKpiCard>

                  {/* 4. Total EB Grid Export */}
                  <SolarKpiCard index={3} className="rounded-2xl bg-[#0d152a] border border-blue-900/80 p-5 shadow-lg space-y-2 border-l-4 border-l-sky-400">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {isTa ? 'மொத்த EB கிரிட் ஏற்றுமதி' : 'Total EB Grid Export'}
                      </span>
                      <Zap className="w-5 h-5 text-sky-400" />
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-sky-300 font-mono">
                      {kpis.totalEbGridExportKwh.toLocaleString('en-IN')} <span className="text-sm font-bold text-white">kWh</span>
                    </p>
                    <p className="text-[11px] text-slate-300">
                      Grid-Connected 1:1 TANGEDCO Bi-Directional Net Export
                    </p>
                  </SolarKpiCard>

                  {/* 5. Estimated Electricity Savings */}
                  <SolarKpiCard index={4} className="rounded-2xl bg-white text-[#0B132B] p-5 shadow-lg space-y-2 border-l-4 border-l-emerald-500">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        {isTa ? 'மதிப்பிடப்பட்ட மின்சார சேமிப்பு' : 'Estimated Electricity Savings'}
                      </span>
                      <IndianRupee className="w-5 h-5 text-emerald-600" />
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-[#0B132B] font-mono">
                      ₹{kpis.estimatedElectricitySavingsInr.toLocaleString('en-IN')}
                    </p>
                    <p className="text-[11px] text-emerald-700 font-semibold">
                      CO₂ Offset: {kpis.co2OffsetKg.toLocaleString('en-IN')} kg • ~{kpis.treesEquivalent} Trees Equivalent
                    </p>
                  </SolarKpiCard>

                  {/* 6. Solar System Performance */}
                  <SolarKpiCard index={5} className="rounded-2xl bg-[#0d152a] border border-blue-900/80 p-5 shadow-lg space-y-2 border-l-4 border-l-emerald-400">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {isTa ? 'சோலார் அமைப்பின் செயல்திறன்' : 'Solar System Performance'}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase ${
                        kpis.performanceStatus === 'Attention Needed'
                          ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      }`}>
                        {kpis.performanceStatus}
                      </span>
                    </div>
                    <p className="text-2xl sm:text-3xl font-black text-emerald-300 font-mono">
                      {kpis.solarSystemPerformancePct}%
                    </p>
                    <div className="w-full h-2 rounded-full bg-slate-950 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-orange-500 via-[#FFB703] to-emerald-400 rounded-full"
                        style={{ width: `${Math.min(100, kpis.solarSystemPerformancePct)}%` }}
                      />
                    </div>
                  </SolarKpiCard>
                </div>

                {/* DAILY / MONTHLY / YEARLY INTERACTIVE GENERATION CHARTS */}
                <SolarCloudCharts charts={dashboard.charts} isTa={isTa} />

                {/* AI SOLAR ANALYTICS + AUTOMATED MONTHLY REPORT (Controlled by Feature Flag) */}
                {aiInsightsEnabled && (
                  <SolarCloudAiAnalytics
                    aiAnalytics={dashboard.aiAnalytics}
                    customerId={acct?.customerId}
                    isTa={isTa}
                  />
                )}

                {/* SOLAR GENERATION HISTORY TABLE */}
                <div className="rounded-3xl bg-[#0d152a] border border-blue-900/70 p-5 sm:p-6 shadow-xl space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-blue-900/60">
                    <div>
                      <h4 className="font-black text-white text-sm sm:text-base">
                        {isTa ? 'சோலார் மின் உற்பத்தி வரலாறு' : 'Solar Generation History & Cloud Sync Ledger'}
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        Unified Web & Android synchronization ledger distinguishing Verified Actuals from Estimated Baselines.
                      </p>
                    </div>

                    <div className="inline-flex p-1 rounded-xl bg-slate-950 border border-blue-900/60 self-start sm:self-auto text-xs font-bold">
                      {[
                        { id: 'all', label: 'All Records' },
                        { id: 'actual', label: 'Actual Only' },
                        { id: 'demo', label: 'Estimated / Demo' }
                      ].map(f => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setHistoryFilter(f.id)}
                          className={`px-3 py-1 rounded-lg transition-all ${
                            historyFilter === f.id
                              ? 'bg-amber-400 text-slate-950 font-black'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-2xl border border-blue-950 bg-slate-950/60">
                    <table className="w-full text-left text-xs text-slate-200">
                      <thead className="bg-blue-950/70 text-[10px] font-black uppercase tracking-wider text-slate-300 border-b border-blue-900">
                        <tr>
                          <th className="py-3 px-4">Date</th>
                          <th className="py-3 px-4">Reading Type</th>
                          <th className="py-3 px-4">Generated</th>
                          <th className="py-3 px-4">Home Used</th>
                          <th className="py-3 px-4">EB Export</th>
                          <th className="py-3 px-4">Est. Savings</th>
                          <th className="py-3 px-4">Perf %</th>
                          <th className="py-3 px-4">Device / Cloud Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-blue-950/80">
                        {filteredHistory.slice(0, 20).map(row => (
                          <tr key={row.id} className="hover:bg-blue-950/30 transition-colors">
                            <td className="py-3 px-4 font-mono font-bold text-white whitespace-nowrap">{row.date}</td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                                row.isActual
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                  : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                              }`}>
                                {row.dataLabel}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono font-black text-yellow-300">{row.unitsGenerated} kWh</td>
                            <td className="py-3 px-4 font-mono text-slate-300">{row.homeConsumedKwh} kWh</td>
                            <td className="py-3 px-4 font-mono font-bold text-sky-300">{row.gridExportKwh} kWh</td>
                            <td className="py-3 px-4 font-mono font-bold text-emerald-300">₹{(row.savingsInr || 0).toLocaleString('en-IN')}</td>
                            <td className="py-3 px-4 font-mono font-bold text-white">{row.performancePct}%</td>
                            <td className="py-3 px-4 text-[11px] text-slate-300">
                              <div className="font-semibold text-white">{row.sourceDevice}</div>
                              <div className="text-[10px] text-slate-400">{row.syncStatus}</div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        )}
      </div>

      {/* LOG ACTUAL SOLAR METER READING MODAL */}
      <SolarModalShell
        isOpen={showLogModal}
        onClose={() => setShowLogModal(false)}
        backdropClassName="bg-slate-950/85 backdrop-blur-sm"
        zIndexClass="z-[110]"
        panelClassName="w-full max-w-md rounded-3xl bg-[#0d152a] border-2 border-[#FFB703]/60 p-6 shadow-2xl space-y-4 text-white"
      >
            <div className="flex items-center justify-between pb-3 border-b border-blue-900/60">
              <div className="flex items-center space-x-2">
                <Sun className="w-5 h-5 text-yellow-400" />
                <h4 className="font-black text-base">
                  {isTa ? 'உண்மை சோலார் அளவீடு பதிவு' : 'Log Actual Solar Meter Reading'}
                </h4>
              </div>
              <button type="button" onClick={() => setShowLogModal(false)} className="p-1 text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-[11px] text-slate-300">
              {isOnline
                ? `Syncs immediately to Cloud Storage via ${devicePlatform} for both Web Portal & Android App.`
                : 'You are currently offline. Reading will cache safely on this device and auto-sync to Cloud when connectivity returns!'}
            </p>

            <form onSubmit={handleSaveMeterReading} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Reading Date *</label>
                  <input
                    type="date"
                    required
                    value={logForm.date}
                    onChange={(e) => setLogForm(p => ({ ...p, date: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-blue-900 text-white outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Total Generated (kWh) *</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    required
                    placeholder="e.g. 13.4"
                    value={logForm.unitsGenerated}
                    onChange={(e) => setLogForm(p => ({ ...p, unitsGenerated: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-blue-900 text-yellow-300 font-mono font-bold outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-400 text-[10px] mb-1">EB Grid Export (kWh)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    placeholder="Optional"
                    value={logForm.gridExport}
                    onChange={(e) => setLogForm(p => ({ ...p, gridExport: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-blue-900 text-sky-300 font-mono outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 text-[10px] mb-1">Home Used (kWh)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    placeholder="Optional"
                    value={logForm.unitsConsumed}
                    onChange={(e) => setLogForm(p => ({ ...p, unitsConsumed: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-blue-900 text-white font-mono outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-400 text-[10px] mb-1">Runtime Hours</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="24"
                    value={logForm.runtimeHours}
                    onChange={(e) => setLogForm(p => ({ ...p, runtimeHours: e.target.value }))}
                    className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-blue-900 text-white font-mono outline-none focus:border-amber-400"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Notes / Inverter Remarks</label>
                <input
                  type="text"
                  placeholder="e.g. Clear sunny sky, net meter reading verified"
                  value={logForm.notes}
                  onChange={(e) => setLogForm(p => ({ ...p, notes: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-blue-900 text-white outline-none focus:border-amber-400"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowLogModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-300 font-bold hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={logSaving}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-400 hover:from-orange-400 hover:to-yellow-300 text-slate-950 font-black shadow-lg flex items-center space-x-1.5"
                >
                  <Cloud className="w-4 h-4" />
                  <span>{logSaving ? 'Saving...' : (isOnline ? 'Sync to Solar Cloud' : 'Queue Offline Reading')}</span>
                </button>
              </div>
            </form>
      </SolarModalShell>
    </section>
  );
}
