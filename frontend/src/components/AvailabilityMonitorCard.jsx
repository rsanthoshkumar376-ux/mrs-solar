import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Clock,
  Database,
  Globe,
  RefreshCw,
  Server,
  ShieldCheck,
  WifiOff,
  Zap
} from 'lucide-react';
import api from '../utils/api.js';

function StatusBadge({ status }) {
  const { t } = useTranslation();
  if (status === 'up') {
    return (
      <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
        <CheckCircle2 className="w-3 h-3" />
        <span>{t('availability.operational')}</span>
      </span>
    );
  }
  if (status === 'degraded') {
    return (
      <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
        <AlertTriangle className="w-3 h-3" />
        <span>{t('availability.degraded')}</span>
      </span>
    );
  }
  if (status === 'down') {
    return (
      <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30 animate-pulse">
        <WifiOff className="w-3 h-3" />
        <span>{t('availability.downtime')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase bg-slate-500/15 text-slate-500 border border-slate-500/30">
      <Clock className="w-3 h-3" />
      <span>{t('availability.pending')}</span>
    </span>
  );
}

export default function AvailabilityMonitorCard() {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [probing, setProbing] = useState(false);
  const [testingAlert, setTestingAlert] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadStatus = async () => {
    try {
      setErrorMsg('');
      const res = await api.get('/availability/status');
      setData(res.data);
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Unable to fetch availability status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
    const interval = setInterval(loadStatus, 60000);
    return () => clearInterval(interval);
  }, []);

  const handleRunProbe = async () => {
    try {
      setProbing(true);
      setNotice('');
      const res = await api.post('/availability/probe', {
        frontendUrl: window.location.origin
      });
      if (res.data?.dashboard) {
        setData(res.data.dashboard);
      }
      setNotice(t('availability.probeSuccess'));
      setTimeout(() => setNotice(''), 4000);
    } catch (err) {
      setErrorMsg(err.response?.data?.message || t('availability.fetchError'));
    } finally {
      setProbing(false);
    }
  };

  const handleTestAlert = async () => {
    try {
      setTestingAlert(true);
      setNotice('');
      await api.post('/availability/test-alert', { serviceKey: 'backend' });
      setNotice(t('availability.testAlertSuccess'));
      setTimeout(() => setNotice(''), 4500);
      await loadStatus();
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Test alert trigger failed.');
    } finally {
      setTestingAlert(false);
    }
  };

  const handleProvisionMonitors = async () => {
    try {
      setProvisioning(true);
      const res = await api.post('/availability/uptimerobot/provision');
      setNotice(
        `UptimeRobot sync complete: ${(res.data?.created || []).length} created, ${(res.data?.skipped || []).length} already active.`
      );
      setTimeout(() => setNotice(''), 4500);
      await loadStatus();
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'UptimeRobot sync failed.');
    } finally {
      setProvisioning(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="glass-premium rounded-3xl p-5 border border-slate-200/70 dark:border-slate-800 shadow-sm animate-pulse">
        <div className="h-6 w-64 bg-slate-200 dark:bg-slate-800 rounded mb-4" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-28 bg-slate-100 dark:bg-slate-800/60 rounded-2xl" />
          <div className="h-28 bg-slate-100 dark:bg-slate-800/60 rounded-2xl" />
          <div className="h-28 bg-slate-100 dark:bg-slate-800/60 rounded-2xl" />
        </div>
      </div>
    );
  }

  const frontend = data?.services?.frontend || {};
  const backend = data?.services?.backend || {};
  const database = data?.services?.database || {};
  const summary = data?.summary || {};
  const ur = data?.uptimerobot || {};
  const history = data?.history || [];
  const incidents = data?.incidents || [];

  return (
    <div
      className="glass-premium rounded-3xl p-5 sm:p-6 border border-slate-200/70 dark:border-slate-800 shadow-sm space-y-5"
      data-testid="owner-availability-panel"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 shrink-0">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                {t('availability.title')}
              </h3>
              <StatusBadge status={data?.overallStatus || 'up'} />
              <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                {t('availability.uptimePercent', { pct: summary.overallUptimePct ?? 100 })} ({summary.checksRecorded || 0})
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {t('availability.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {ur.apiKeyConfigured && (
            <button
              type="button"
              onClick={handleProvisionMonitors}
              disabled={provisioning}
              className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-bold flex items-center space-x-1.5 transition-all disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{provisioning ? '...' : t('availability.syncUptimeRobot')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleTestAlert}
            disabled={testingAlert}
            className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-xs font-bold flex items-center space-x-1.5 transition-all disabled:opacity-50"
          >
            <BellRing className="w-3.5 h-3.5" />
            <span>{testingAlert ? '...' : t('availability.testAlertBtn')}</span>
          </button>
          <button
            type="button"
            onClick={handleRunProbe}
            disabled={probing}
            className="px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center space-x-1.5 shadow-sm transition-all disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? 'animate-spin' : ''}`} />
            <span>{probing ? t('availability.probing') : t('availability.runLiveCheck')}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center space-x-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* 3 Separate Component Status Cards: Frontend, Backend, Database */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* 1. Production Frontend */}
        <div className="p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Globe className="w-4 h-4 text-teal-500" />
              <span className="text-xs font-black text-slate-800 dark:text-white">{t('availability.frontendLabel')}</span>
            </div>
            <StatusBadge status={frontend.status} />
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs pt-1">
            <div>
              <span className="text-[10px] text-slate-400 block">HTTP Status</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {frontend.httpStatus ?? '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Response</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {frontend.responseTimeMs !== null && frontend.responseTimeMs !== undefined ? `${frontend.responseTimeMs} ms` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Uptime</span>
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                {frontend.uptimePct ?? 100}%
              </span>
            </div>
          </div>
          <p className="text-[10px] font-mono text-slate-400 truncate">{frontend.monitoredUrl}</p>
        </div>

        {/* 2. Backend API (/api/health) */}
        <div className="p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Server className="w-4 h-4 text-indigo-500" />
              <span className="text-xs font-black text-slate-800 dark:text-white">{t('availability.backendLabel')}</span>
            </div>
            <StatusBadge status={backend.status} />
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs pt-1">
            <div>
              <span className="text-[10px] text-slate-400 block">HTTP Status</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {backend.httpStatus ?? 200}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Latency</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {backend.responseTimeMs !== null && backend.responseTimeMs !== undefined ? `${backend.responseTimeMs} ms` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Uptime</span>
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                {backend.uptimePct ?? 100}%
              </span>
            </div>
          </div>
          <p className="text-[10px] font-mono text-slate-400 truncate">{backend.monitoredUrl || '/api/health'}</p>
        </div>

        {/* 3. Database Connectivity */}
        <div className="p-4 rounded-2xl bg-slate-50/80 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Database className="w-4 h-4 text-amber-500" />
              <span className="text-xs font-black text-slate-800 dark:text-white">{t('availability.databaseLabel')}</span>
            </div>
            <StatusBadge status={database.status} />
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs pt-1">
            <div>
              <span className="text-[10px] text-slate-400 block">Probe Code</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {database.httpStatus ?? 200}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Ping Latency</span>
              <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                {database.latencyMs !== null && database.latencyMs !== undefined ? `${database.latencyMs} ms` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">Uptime</span>
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                {database.uptimePct ?? 100}%
              </span>
            </div>
          </div>
          <p className="text-[10px] text-slate-400 truncate">
            Safe read ping check (no credentials exposed)
          </p>
        </div>
      </div>

      {/* Availability Check Strip & Incident Log */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
              Recent Availability History ({history.length} snapshots)
            </span>
            <span className="text-[10px] text-slate-400">
              {data?.checkedAt ? `Last check: ${new Date(data.checkedAt).toLocaleTimeString('en-IN')}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-1 h-7">
            {history.slice(-36).map((h, i) => {
              const color =
                h.overallStatus === 'up'
                  ? 'bg-emerald-500'
                  : h.overallStatus === 'degraded'
                    ? 'bg-amber-500'
                    : 'bg-rose-500';
              return (
                <div
                  key={h._id || i}
                  title={`${new Date(h.checkedAt).toLocaleString()} | FE:${h.frontend?.httpStatus ?? '-'} BE:${h.backend?.httpStatus ?? '-'} DB:${h.database?.status}`}
                  className={`flex-1 max-w-[12px] h-full rounded-sm ${color} opacity-85 hover:opacity-100 transition-opacity`}
                />
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 pt-1">
            <span className="inline-flex items-center space-x-1">
              <span className={`w-2 h-2 rounded-full ${ur.apiKeyConfigured ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span>{ur.apiKeyConfigured ? `UptimeRobot API Connected (${(ur.monitors || []).length} monitors)` : 'UptimeRobot Ready (add UPTIMEROBOT_API_KEY)'}</span>
            </span>
            <span>•</span>
            <span>Webhook Alerts: {ur.webhookSecretConfigured ? 'Secured' : 'Not Set'}</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
              {t('availability.recentEvents')}
            </span>
            <span className="text-[10px] text-slate-400">
              {summary.openIncidents || 0} / {summary.totalIncidents || 0}
            </span>
          </div>
          <div className="space-y-1.5 max-h-24 overflow-y-auto text-[11px]">
            {incidents.length === 0 ? (
              <p className="text-emerald-600 dark:text-emerald-400 font-medium py-2">
                {t('availability.noIncidents')}
              </p>
            ) : (
              incidents.slice(0, 5).map((inc) => (
                <div
                  key={inc._id || inc.incidentId}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800"
                >
                  <span className="truncate font-semibold text-slate-700 dark:text-slate-300">
                    {inc.status === 'open' ? '🔴 DOWN:' : '🟢 RECOVERED:'} {inc.serviceLabel || inc.serviceKey} (HTTP {inc.httpStatus ?? '—'})
                  </span>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {inc.durationSeconds ? `${inc.durationSeconds}s` : new Date(inc.startedAt).toLocaleTimeString('en-IN')}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
