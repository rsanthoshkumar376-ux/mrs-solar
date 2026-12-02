import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../utils/api.js';
import {
  FileSpreadsheet,
  Download,
  Calendar,
  Filter,
  ShieldCheck,
  Users,
  Award,
  Wrench,
  Sun,
  IndianRupee,
  Boxes,
  Gift,
  Layers,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Lock
} from 'lucide-react';

const REPORT_ICONS = {
  customers: Users,
  worker_performance: Award,
  installation_progress: Wrench,
  solar_generation: Sun,
  emi_collections: IndianRupee,
  inventory: Boxes,
  referrals: Gift,
  consolidated: Layers
};

const REPORT_ACCENTS = {
  customers: 'from-sky-500/10 to-blue-500/5 border-sky-200 dark:border-sky-800/60',
  worker_performance: 'from-purple-500/10 to-indigo-500/5 border-purple-200 dark:border-purple-800/60',
  installation_progress: 'from-teal-500/10 to-emerald-500/5 border-teal-200 dark:border-teal-800/60',
  solar_generation: 'from-amber-500/10 to-orange-500/5 border-amber-200 dark:border-amber-800/60',
  emi_collections: 'from-rose-500/10 to-pink-500/5 border-rose-200 dark:border-rose-800/60',
  inventory: 'from-cyan-500/10 to-teal-500/5 border-cyan-200 dark:border-cyan-800/60',
  referrals: 'from-violet-500/10 to-purple-500/5 border-violet-200 dark:border-violet-800/60',
  consolidated: 'from-slate-900 to-slate-800 text-white border-amber-400/50'
};

function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function ExcelReportsCenter({ isTa = false, compact = false }) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState({
    role: '',
    scope: 'assigned_team_only',
    reports: [],
    districts: [],
    customers: []
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Export filter states
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [district, setDistrict] = useState('all');
  const [customerId, setCustomerId] = useState('');

  // Download feedback states
  const [downloadingType, setDownloadingType] = useState('');
  const [statusBanner, setStatusBanner] = useState(null); // { kind: 'success'|'error', text }

  const fetchCatalog = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await api.get('/reports/catalog');
      setCatalog({
        role: res.data?.role || '',
        scope: res.data?.scope || 'assigned_team_only',
        reports: Array.isArray(res.data?.reports) ? res.data.reports : [],
        districts: Array.isArray(res.data?.districts) ? res.data.districts : [],
        customers: Array.isArray(res.data?.customers) ? res.data.customers : []
      });
    } catch (err) {
      setLoadError(err.response?.data?.message || t('excel.catalogLoadError'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCatalog();
  }, []);

  const dateRangeError = useMemo(() => {
    if (fromDate && toDate && fromDate > toDate) {
      return t('validation.dateRangeReversed');
    }
    return '';
  }, [fromDate, toDate, t]);

  const applyPreset = (preset) => {
    const now = new Date();
    if (preset === 'all') {
      setFromDate('');
      setToDate('');
      return;
    }
    if (preset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setFromDate(formatLocalDate(start));
      setToDate(formatLocalDate(now));
      return;
    }
    if (preset === '30d') {
      const start = new Date(now);
      start.setDate(start.getDate() - 30);
      setFromDate(formatLocalDate(start));
      setToDate(formatLocalDate(now));
      return;
    }
    if (preset === '90d') {
      const start = new Date(now);
      start.setDate(start.getDate() - 90);
      setFromDate(formatLocalDate(start));
      setToDate(formatLocalDate(now));
      return;
    }
    if (preset === 'fy') {
      const fyStartYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
      setFromDate(`${fyStartYear}-04-01`);
      setToDate(formatLocalDate(now));
    }
  };

  const handleDownloadReport = async (reportType) => {
    if (dateRangeError) {
      setStatusBanner({ kind: 'error', text: dateRangeError });
      return;
    }

    setDownloadingType(reportType);
    setStatusBanner(null);

    try {
      const params = { reportType };
      if (fromDate) params.fromDate = fromDate;
      if (toDate) params.toDate = toDate;
      if (district && district !== 'all') params.district = district;
      if (customerId) params.customerId = customerId;

      const response = await api.get('/reports/export', {
        params,
        responseType: 'blob'
      });

      const disposition = response.headers?.['content-disposition'] || '';
      const nameMatch = disposition.match(/filename="?([^";]+)"?/i);
      const fallbackName = `MRS_SOLAR_${reportType.toUpperCase()}_Report_${new Date().toISOString().split('T')[0]}.xlsx`;
      const fileName = nameMatch ? nameMatch[1] : fallbackName;

      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      setStatusBanner({
        kind: 'success',
        text: t('excel.downloadSuccess', { fileName })
      });
    } catch (err) {
      let message = err.response?.data?.message || t('excel.downloadError');
      if (err.response?.data instanceof Blob) {
        try {
          const text = await err.response.data.text();
          const parsed = JSON.parse(text);
          if (parsed?.message) message = parsed.message;
        } catch {
          // keep fallback message
        }
      }
      setStatusBanner({ kind: 'error', text: message });
    } finally {
      setDownloadingType('');
    }
  };

  const consolidatedDef = catalog.reports.find((r) => r.type === 'consolidated');
  const individualReports = catalog.reports.filter((r) => r.type !== 'consolidated');

  return (
    <section
      data-testid="excel-reports-center"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-4 sm:p-6 shadow-sm space-y-5"
    >
      {/* BRANDED EXECUTIVE HEADER */}
      <div className="rounded-2xl bg-gradient-to-r from-[#0B1F3A] via-[#1E3A5F] to-[#0B1F3A] text-white p-5 border border-amber-400/30 shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center space-x-3.5">
          <div className="w-12 h-12 rounded-2xl bg-amber-400/15 border border-amber-400/40 flex items-center justify-center text-amber-400 shrink-0">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg sm:text-xl font-black tracking-tight text-white">
                {t('excel.centerTitle')}
              </h2>
              <span
                data-testid="excel-scope-badge"
                className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-400 text-[#0B1F3A]"
              >
                <ShieldCheck className="w-3 h-3" />
                <span>
                  {catalog.scope === 'organization_wide'
                    ? t('excel.ownerScopeBadge')
                    : t('excel.managerScopeBadge')}
                </span>
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-1">
              {t('excel.centerSubtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={fetchCatalog}
            className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold flex items-center space-x-1.5 transition-colors border border-white/15"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('common.refresh')}</span>
          </button>

          {consolidatedDef && (
            <button
              type="button"
              data-testid="excel-download-consolidated"
              disabled={Boolean(downloadingType || dateRangeError)}
              onClick={() => handleDownloadReport('consolidated')}
              className="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#0B1F3A] text-xs font-black flex items-center space-x-2 shadow-lg transition-all active:scale-95 disabled:opacity-50"
            >
              <Layers className="w-4 h-4" />
              <span>
                {downloadingType === 'consolidated'
                  ? t('excel.buildingMasterBtn')
                  : t('excel.exportMasterBtn')}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* FILTER BAR: DATE RANGE + DISTRICT + CUSTOMER */}
      <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center space-x-2 text-xs font-black text-slate-700 dark:text-slate-200 uppercase tracking-wider">
            <Filter className="w-3.5 h-3.5 text-amber-500" />
            <span>{t('excel.filtersHeading')}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'all', label: t('excel.presetAll') },
              { key: 'month', label: t('excel.presetMonth') },
              { key: '30d', label: t('excel.preset30d') },
              { key: '90d', label: t('excel.preset90d') },
              { key: 'fy', label: t('excel.presetFy') }
            ].map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => applyPreset(p.key)}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-amber-400 text-[11px] font-bold text-slate-700 dark:text-slate-200 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1 flex items-center space-x-1">
              <Calendar className="w-3 h-3" />
              <span>{t('excel.fromDateLabel')}</span>
            </label>
            <input
              type="date"
              data-testid="excel-from-date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1 flex items-center space-x-1">
              <Calendar className="w-3 h-3" />
              <span>{t('excel.toDateLabel')}</span>
            </label>
            <input
              type="date"
              data-testid="excel-to-date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
              {t('excel.districtLabel')}
            </label>
            <select
              data-testid="excel-district-filter"
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-amber-500"
            >
              <option value="all">{t('excel.allPermittedDistricts')}</option>
              {catalog.districts.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
              {t('excel.customerScopeLabel')}
            </label>
            <select
              data-testid="excel-customer-filter"
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-white outline-none focus:ring-2 focus:ring-amber-500"
            >
              <option value="">{t('excel.allAuthorizedCustomers', { count: catalog.customers.length })}</option>
              {catalog.customers.map((c) => (
                <option key={c.customerId} value={c.customerId}>
                  {c.fullName} ({c.customerId})
                </option>
              ))}
            </select>
          </div>
        </div>

        {dateRangeError && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{dateRangeError}</span>
          </div>
        )}
      </div>

      {/* STATUS & FEEDBACK BANNERS */}
      {statusBanner && (
        <div
          className={`p-3 rounded-2xl border text-xs font-bold flex items-center justify-between ${
            statusBanner.kind === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
          }`}
        >
          <div className="flex items-center space-x-2">
            {statusBanner.kind === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
            )}
            <span>{statusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="text-[11px] opacity-70 hover:opacity-100 px-2"
          >
            {t('common.dismiss')}
          </button>
        </div>
      )}

      {loadError ? (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center space-x-2">
          <Lock className="w-4 h-4 shrink-0" />
          <span>{loadError}</span>
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-36 rounded-2xl bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className={`grid grid-cols-1 ${compact ? 'md:grid-cols-2 xl:grid-cols-4' : 'md:grid-cols-2 lg:grid-cols-3'} gap-4`}>
          {individualReports.map((rep) => {
            const Icon = REPORT_ICONS[rep.type] || FileSpreadsheet;
            const accent = REPORT_ACCENTS[rep.type] || 'from-slate-500/10 to-slate-500/5 border-slate-200';
            const isBusy = downloadingType === rep.type;
            const ownerOnly = rep.roles.length === 1 && rep.roles[0] === 'admin';

            return (
              <div
                key={rep.type}
                data-testid={`excel-card-${rep.type}`}
                className={`rounded-2xl p-4 border bg-gradient-to-br ${accent} flex flex-col justify-between gap-3 transition-shadow hover:shadow-md`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="w-9 h-9 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center text-[#0B1F3A] dark:text-amber-400 shadow-sm shrink-0">
                      <Icon className="w-4 h-4" />
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${
                        ownerOnly
                          ? 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {ownerOnly ? t('excel.ownerFinancialBadge') : t('excel.rbacPermittedBadge')}
                    </span>
                  </div>

                  <div>
                    <h3 className="text-sm font-black text-slate-900 dark:text-white leading-snug">
                      {rep.title}
                    </h3>
                    {!compact && (
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                        {rep.description}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {rep.sheetNames.map((s) => (
                      <span
                        key={s}
                        className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/80 border border-slate-200/70 dark:border-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300"
                      >
                        {t('excel.sheetPrefix', { name: s })}
                      </span>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  data-testid={`excel-download-${rep.type}`}
                  disabled={Boolean(downloadingType || dateRangeError)}
                  onClick={() => handleDownloadReport(rep.type)}
                  className="w-full py-2.5 px-3 rounded-xl bg-[#0B1F3A] hover:bg-[#1E3A5F] text-white text-xs font-bold flex items-center justify-center space-x-2 shadow-sm transition-all active:scale-95 disabled:opacity-50"
                >
                  <Download className={`w-3.5 h-3.5 text-amber-400 ${isBusy ? 'animate-bounce' : ''}`} />
                  <span>{isBusy ? t('excel.generatingBtn') : t('excel.downloadBtn')}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
