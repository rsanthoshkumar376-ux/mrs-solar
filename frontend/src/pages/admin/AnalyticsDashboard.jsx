import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  BarChart3,
  CheckCircle2,
  Eye,
  Flag,
  GitBranch,
  Globe,
  Layers,
  Lock,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  TrendingUp,
  Users,
  Wrench
} from 'lucide-react';
import api from '../../utils/api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { refreshFeatureFlags, trackEvent } from '../../utils/posthog.js';

export default function AnalyticsDashboard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [toastMsg, setToastMsg] = useState('');
  const [updatingFlag, setUpdatingFlag] = useState(null);
  const [sendingTest, setSendingTest] = useState(false);

  const isOwner = user?.role === 'admin';

  const fetchOverview = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await api.get('/analytics/overview');
      setData(res.data);
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Unable to load owner analytics dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOwner) {
      fetchOverview();
      trackEvent('feature_adopted', { feature: 'owner_product_analytics', portal_section: 'owner_admin' });
    } else {
      setLoading(false);
    }
  }, [isOwner]);

  const handleUpdateFlag = async (flagKey, patch) => {
    try {
      setUpdatingFlag(flagKey);
      const res = await api.put(`/analytics/feature-flags/${encodeURIComponent(flagKey)}`, patch);
      if (res.data?.flag) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                featureFlags: prev.featureFlags.map((f) => (f.key === flagKey ? res.data.flag : f))
              }
            : prev
        );
        await refreshFeatureFlags();
        setToastMsg(t('analytics.rolloutUpdated', { name: res.data.flag.name }));
        setTimeout(() => setToastMsg(''), 3500);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || t('analytics.loadError'));
    } finally {
      setUpdatingFlag(null);
    }
  };

  const handleToggleRole = (flag, role) => {
    const current = Array.isArray(flag.targetRoles) ? flag.targetRoles : [];
    const exists = current.includes(role);
    const next = exists ? current.filter((r) => r !== role) : [...current, role];
    handleUpdateFlag(flag.key, { targetRoles: next });
  };

  const handleControlledTestEvent = async () => {
    try {
      setSendingTest(true);
      const res = await api.post('/analytics/test-event', {
        properties: { trigger_source: 'owner_analytics_console' }
      });
      if (res.data?.success) {
        setToastMsg(`${t('analytics.testEventSuccess')} (${res.data.distinctId})`);
        setTimeout(() => setToastMsg(''), 4000);
        await fetchOverview();
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || t('analytics.loadError'));
    } finally {
      setSendingTest(false);
    }
  };

  if (!isOwner) {
    return (
      <div className="max-w-xl mx-auto mt-12 p-8 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900 rounded-3xl shadow-xl text-center space-y-3">
        <Lock className="w-10 h-10 text-red-500 mx-auto" />
        <h2 className="text-lg font-black text-slate-900 dark:text-white">{t('analytics.restrictedTitle')}</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {t('analytics.restrictedDesc')}
        </p>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-3">
        <div className="w-10 h-10 border-4 border-teal-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs font-semibold text-slate-500">{t('common.loading')}</p>
      </div>
    );
  }

  const summary = data?.summary || {};
  const portalBreakdown = data?.portalBreakdown || [];
  const maxPortalCount = Math.max(1, ...portalBreakdown.map((p) => p.count || 0));
  const featureAdoption = data?.featureAdoption || [];
  const maxFeatureCount = Math.max(1, ...featureAdoption.map((f) => f.eventsCount || 0));

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-900 to-teal-950 border border-slate-800 rounded-3xl p-6 text-white shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-teal-500/20 border border-teal-400/30 text-teal-300 text-[11px] font-bold uppercase tracking-wider">
                <BarChart3 className="w-3.5 h-3.5" />
                <span>PostHog Product Analytics</span>
              </span>
              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-[11px] font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Pseudonymous & Zero-PII</span>
              </span>
              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700 text-slate-300 text-[11px] font-semibold">
                <Lock className="w-3 h-3 text-amber-400" />
                <span>Owner-Only Access</span>
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
              {t('analytics.pageTitle')}
            </h1>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              {t('analytics.pageSubtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleControlledTestEvent}
              disabled={sendingTest}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center space-x-1.5 shadow-lg transition-all disabled:opacity-50"
            >
              <PlayCircle className="w-4 h-4" />
              <span>{sendingTest ? t('common.submitting') : t('analytics.testEventBtn')}</span>
            </button>
            <button
              type="button"
              onClick={fetchOverview}
              className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs border border-slate-700 flex items-center space-x-1.5 transition-all"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('analytics.refreshBtn')}</span>
            </button>
          </div>
        </div>
      </div>

      {toastMsg && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 text-xs font-semibold flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-xs font-semibold flex items-center space-x-2">
          <ShieldAlert className="w-4 h-4 text-red-500 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Top KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3.5">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Site Navigation</span>
            <Globe className="w-4 h-4 text-teal-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-2">{summary.websiteVisits || 0}</p>
          <p className="text-[10px] text-slate-400 mt-0.5">{summary.uniquePseudonymousActors || 0} pseudonymous actors</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Customer Portal</span>
            <Users className="w-4 h-4 text-blue-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-2">{summary.customerPortalEvents || 0}</p>
          <p className="text-[10px] text-slate-400 mt-0.5">Portal & Solar Cloud views</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Manager Usage</span>
            <Layers className="w-4 h-4 text-purple-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-2">{summary.managerUsageEvents || 0}</p>
          <p className="text-[10px] text-slate-400 mt-0.5">Tabs, reviews & approvals</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Worker Tasks</span>
            <Activity className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-2">{summary.workerTaskEvents || 0}</p>
          <p className="text-[10px] text-slate-400 mt-0.5">Starts, proofs & approvals</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Referral Conversion</span>
            <TrendingUp className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 mt-2">
            {summary.referralConversionRatePct || 0}%
          </p>
          <p className="text-[10px] text-slate-400 mt-0.5">
            {summary.referralApprovedCount || 0} / {summary.referralSubmittedCount || 0} confirmed
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs text-slate-500 font-semibold">
            <span>Milestones Done</span>
            <Wrench className="w-4 h-4 text-orange-500" />
          </div>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-2">
            {summary.installationMilestonesCompleted || 0}
          </p>
          <p className="text-[10px] text-slate-400 mt-0.5">
            Active flags: {summary.activeFeatureFlagsCount || 0}
          </p>
        </div>
      </div>

      {/* Portal Usage & Top Paths */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
              <Eye className="w-4 h-4 text-teal-500" />
              <span>Portal Usage Distribution</span>
            </h2>
            <span className="text-[11px] text-slate-400">{summary.totalTrackedEvents || 0} total events</span>
          </div>
          <div className="space-y-3">
            {portalBreakdown.map((item) => {
              const pct = Math.round(((item.count || 0) / maxPortalCount) * 100);
              return (
                <div key={item.portal} className="space-y-1">
                  <div className="flex justify-between text-xs font-semibold">
                    <span className="text-slate-700 dark:text-slate-200">{item.portal}</span>
                    <span className="text-slate-500">{item.count} events</span>
                  </div>
                  <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-teal-500 to-emerald-500 rounded-full transition-all"
                      style={{ width: `${Math.max(4, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>Feature Adoption & Top Routes</span>
            </h2>
            <span className="text-[11px] text-slate-400">Sanitized paths only</span>
          </div>

          <div className="space-y-2.5">
            {featureAdoption.map((feat) => {
              const pct = Math.round(((feat.eventsCount || 0) / maxFeatureCount) * 100);
              return (
                <div key={feat.feature} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">{feat.feature}</span>
                    <span className="text-slate-500 font-bold">{feat.eventsCount}</span>
                  </div>
                  <div className="h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-amber-500 to-orange-500 rounded-full"
                      style={{ width: `${Math.max(4, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {(data?.topRoutes || []).length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
              {data.topRoutes.map((r) => (
                <span
                  key={r.routePath}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300"
                >
                  {r.routePath} ({r.visits})
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* User Journeys & Conversion Funnels */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {(data?.journeys || []).map((journey) => {
          const maxStep = Math.max(1, ...(journey.steps || []).map((s) => s.count || 0));
          return (
            <div
              key={journey.name}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4"
            >
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
                <GitBranch className="w-4 h-4 text-teal-500" />
                <span>{journey.name}</span>
              </h3>
              <div className="space-y-3">
                {journey.steps.map((step, idx) => {
                  const pct = Math.round(((step.count || 0) / maxStep) * 100);
                  return (
                    <div key={step.label} className="flex items-center gap-3">
                      <span className="w-6 h-6 rounded-full bg-teal-500/15 text-teal-600 dark:text-teal-400 font-black text-[11px] flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <div className="flex-1 space-y-1">
                        <div className="flex justify-between text-xs font-semibold">
                          <span className="text-slate-700 dark:text-slate-200">{step.label}</span>
                          <span className="text-slate-500">{step.count}</span>
                        </div>
                        <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-teal-500 rounded-full"
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Controlled Feature Flag Rollouts */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
              <Flag className="w-4 h-4 text-amber-500" />
              <span>Controlled Feature Flags & Progressive Rollouts</span>
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Enable, pause, or roll out capabilities by percentage and role without redeploying. Syncs with PostHog flags when configured.
            </p>
          </div>
          <span className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold">
            {data?.posthog?.cloudConfigured ? 'PostHog Cloud + DB Flags Active' : 'Built-In DB Rollout Engine Active'}
          </span>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {(data?.featureFlags || []).map((flag) => (
            <div key={flag.key} className="py-4 first:pt-1 last:pb-1 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1 max-w-xl">
                <div className="flex items-center space-x-2">
                  <span className="font-bold text-xs sm:text-sm text-slate-900 dark:text-white">{flag.name}</span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                    {flag.key}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{flag.description}</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {/* Role targeting */}
                <div className="flex items-center gap-1">
                  {['admin', 'manager', 'worker', 'customer', 'public'].map((role) => {
                    const active = (flag.targetRoles || []).includes(role);
                    return (
                      <button
                        key={role}
                        type="button"
                        disabled={updatingFlag === flag.key}
                        onClick={() => handleToggleRole(flag, role)}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold uppercase transition-all ${
                          active
                            ? 'bg-teal-600 text-white'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-600'
                        }`}
                      >
                        {role}
                      </button>
                    );
                  })}
                </div>

                {/* Percentage selector */}
                <div className="flex items-center space-x-1.5 text-xs">
                  <Sliders className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    value={Number(flag.rolloutPercentage ?? 100)}
                    disabled={updatingFlag === flag.key}
                    onChange={(e) => handleUpdateFlag(flag.key, { rolloutPercentage: Number(e.target.value) })}
                    className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-slate-800 dark:text-slate-200"
                  >
                    {[0, 10, 25, 50, 75, 80, 100].map((pct) => (
                      <option key={pct} value={pct}>
                        {pct}% rollout
                      </option>
                    ))}
                  </select>
                </div>

                {/* Enable / Disable toggle */}
                <button
                  type="button"
                  disabled={updatingFlag === flag.key}
                  onClick={() => handleUpdateFlag(flag.key, { enabled: !flag.enabled })}
                  className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${
                    flag.enabled
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/25'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-500 border border-slate-300 dark:border-slate-700'
                  }`}
                >
                  {flag.enabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Privacy Compliance & Recent Pseudonymous Event Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            <span>Privacy & Exclusion Guardrails</span>
          </h3>
          <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
            <li className="flex items-center space-x-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>Autocapture & Session Replay strictly disabled</span>
            </li>
            <li className="flex items-center space-x-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>DNT, Global Privacy Control & Consent honored</span>
            </li>
            <li className="flex items-center space-x-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span>Role-safe HMAC pseudonymous identifiers only</span>
            </li>
          </ul>
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
            <p className="text-[10px] font-bold uppercase text-slate-400 mb-1.5">Automatically Scrubbed:</p>
            <div className="flex flex-wrap gap-1.5">
              {(data?.privacyCompliance?.excludedCategories || []).map((cat) => (
                <span
                  key={cat}
                  className="px-2 py-0.5 rounded bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-[10px] font-semibold"
                >
                  {cat}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center space-x-2">
            <Activity className="w-4 h-4 text-teal-500" />
            <span>Recent Privacy-Safe Event Feed</span>
          </h3>
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-[10px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Event</th>
                  <th className="py-2 pr-3">Role</th>
                  <th className="py-2 pr-3">Pseudonymous ID</th>
                  <th className="py-2 pr-3">Metadata</th>
                  <th className="py-2">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(data?.recentEvents || []).slice(0, 15).map((ev) => (
                  <tr key={ev._id || `${ev.event}-${ev.timestamp}`}>
                    <td className="py-2 pr-3 font-mono font-bold text-teal-600 dark:text-teal-400 whitespace-nowrap">
                      {ev.event}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-semibold text-[10px] uppercase">
                        {ev.role}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {ev.distinctId}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[10px] text-slate-500 max-w-xs truncate">
                      {JSON.stringify(ev.properties || {})}
                    </td>
                    <td className="py-2 text-[10px] text-slate-400 whitespace-nowrap">
                      {new Date(ev.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </td>
                  </tr>
                ))}
                {(data?.recentEvents || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400 text-xs">
                      No analytics events recorded yet. Navigate portals or click "Send Controlled Test Event".
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
