import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Award,
  Calendar,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  FileCheck2,
  History,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Target,
  TrendingUp,
  XCircle
} from 'lucide-react';
import api from '../utils/api.js';
import { formatCurrency } from '../utils/format.js';
import {
  SolarChartBar,
  SolarKpiCard,
  SolarLoadingState,
  SolarModalShell
} from './MotionPrimitives.jsx';
import { AnimatePresence } from 'framer-motion';

function getCurrentMonthStr() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 7);
}

export default function WorkerPerformancePayrollPanel({ onTargetUpdated }) {
  const { t } = useTranslation();
  const [month, setMonth] = useState(getCurrentMonthStr);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [subTab, setSubTab] = useState('overview'); // 'overview' | 'approved' | 'pending' | 'history'
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [upiVpaInput, setUpiVpaInput] = useState('');
  const [upiHolderInput, setUpiHolderInput] = useState('');
  const [upiBusy, setUpiBusy] = useState(false);
  const [form, setForm] = useState({
    customerId: '',
    customerName: '',
    installationDate: new Date().toISOString().split('T')[0],
    panelsCount: 1,
    systemCapacityKw: 3,
    photoUrl: '',
    evidenceNotes: '',
    customerConfirmation: true
  });

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/payroll-performance/worker/dashboard', { params: { month } });
      setData(res.data);
      if (!form.customerId && res.data?.customersQuickList?.length > 0) {
        const first = res.data.customersQuickList[0];
        setForm((prev) => ({
          ...prev,
          customerId: first.customerId,
          customerName: first.fullName
        }));
      }
      if (onTargetUpdated && res.data?.currentTarget) {
        onTargetUpdated(res.data.currentTarget);
      }
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.loadError'));
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleSubmitVerification = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    setFeedback('');
    try {
      const photoUrls = form.photoUrl.trim() ? [form.photoUrl.trim()] : [];
      await api.post('/payroll-performance/verifications', {
        customerId: form.customerId.trim(),
        customerName: form.customerName.trim() || undefined,
        installationDate: form.installationDate,
        panelsCount: Number(form.panelsCount),
        systemCapacityKw: Number(form.systemCapacityKw) || undefined,
        photoUrls,
        evidenceNotes: form.evidenceNotes.trim(),
        customerConfirmation: Boolean(form.customerConfirmation),
        submitImmediately: true
      });
      setShowSubmitModal(false);
      setFeedback(t('payrollPerf.verificationSubmitted'));
      setForm((prev) => ({ ...prev, panelsCount: 1, photoUrl: '', evidenceNotes: '' }));
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterUpi = async (e) => {
    e.preventDefault();
    setUpiBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post('/payroll-performance/upi/register', {
        upiVpa: upiVpaInput.trim(),
        accountHolderName: upiHolderInput.trim() || undefined,
        verifyNow: true
      });
      setFeedback(res.data?.message || t('payrollPerf.upiVerifiedSuccess'));
      setUpiVpaInput('');
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.upiVerifyError'));
    } finally {
      setUpiBusy(false);
    }
  };

  const handleDownloadStatement = async (payrollId) => {
    if (!payrollId || String(payrollId).startsWith('PREVIEW-')) return;
    setError('');
    try {
      const res = await api.get(`/payroll-performance/payroll/${payrollId}/statement`, {
        params: { download: 1 },
        responseType: 'blob'
      });
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/html' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `MRS_SOLAR_Salary_Statement_${data?.employee?.employeeId || 'EMP'}_${month}.html`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.statementError'));
    }
  };

  if (loading && !data) {
    return <SolarLoadingState label={t('payrollPerf.loadingWorker')} />;
  }

  const tgt = data?.currentTarget || {};
  const pay = data?.currentPayroll || {};
  const weekly = data?.progressSeries?.weekly || [];
  const maxWeeklyPanels = Math.max(1, ...weekly.map((w) => w.approvedPanels + w.pendingPanels), tgt.effectiveTargetPanels || 7);
  const achPct = Number(tgt.achievementPct || 0);
  const cappedBarPct = Math.min(100, Math.max(0, achPct));

  return (
    <div className="space-y-6" data-testid="worker-target-performance-panel">
      {/* Header Controls & Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
            <Target className="w-5 h-5 text-[#FFB703]" />
            <span>{t('payrollPerf.workerTitle')}</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {data?.employee?.fullName} ({data?.employee?.employeeId}) •{' '}
            {data?.employee?.managerName
              ? `${t('payrollPerf.assignedManager')}: ${data.employee.managerName}`
              : t('payrollPerf.noManagerAssigned')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            aria-label={t('payrollPerf.selectMonth')}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold text-[#0B132B] dark:text-white"
          />
          <button
            type="button"
            onClick={() => setShowSubmitModal(true)}
            className="px-3.5 py-2 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] text-xs font-extrabold flex items-center gap-1.5 shadow-sm transition-colors"
          >
            <PlusCircle className="w-4 h-4" />
            <span>{t('payrollPerf.submitInstallationBtn')}</span>
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50"
            title={t('payrollPerf.refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Navy & Solar Yellow Hero Progress Banner */}
      <div className="p-5 sm:p-6 rounded-3xl bg-[#0B132B] text-white shadow-xl border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#FFB703]/20 text-[#FFB703] border border-[#FFB703]/40">
              <Sun className="w-3 h-3" />
              <span>{t('payrollPerf.verifiedOnlyRule')}</span>
            </span>
            <h3 className="text-xl font-black mt-2 text-white">
              {tgt.completedPanels || 0} / {tgt.effectiveTargetPanels || 7} {t('payrollPerf.panelsVerified')}
            </h3>
            {tgt.exceptionNotes && (
              <p className="text-[11px] text-amber-300 mt-0.5">{tgt.exceptionNotes}</p>
            )}
          </div>

          <div className="flex items-center gap-3">
            <span
              className={`px-3 py-1 rounded-full text-xs font-extrabold ${
                achPct >= 100
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : tgt.isBehindTarget
                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    : 'bg-[#FFB703]/20 text-[#FFB703] border border-[#FFB703]/40'
              }`}
            >
              {tgt.statusLabel || t('payrollPerf.onTrack')}
            </span>
            <div className="text-right">
              <div className="text-2xl sm:text-3xl font-black text-[#FFB703]">{achPct.toFixed(2)}%</div>
              <div className="text-[10px] text-slate-300 uppercase tracking-wider">{t('payrollPerf.achievement')}</div>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="w-full h-3.5 rounded-full bg-slate-800 overflow-hidden p-0.5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#FFB703] to-emerald-400 transition-all duration-700"
              style={{ width: `${cappedBarPct}%` }}
            />
          </div>
          <div className="flex justify-between text-[11px] text-slate-300 font-semibold">
            <span>{t('payrollPerf.remainingPanels')}: {tgt.remainingPanels ?? 0}</span>
            <span>{t('payrollPerf.pendingVerification')}: {tgt.pendingPanels ?? 0}</span>
            <span>{t('payrollPerf.rejectedPanels')}: {tgt.rejectedPanels ?? 0}</span>
          </div>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <SolarKpiCard
          index={0}
          icon={Target}
          label={t('payrollPerf.monthlyTarget')}
          value={`${tgt.effectiveTargetPanels ?? 7} ${t('payrollPerf.panelsUnit')}`}
          sub={`${t('payrollPerf.configuredDefault')}: ${tgt.configuredTargetPanels ?? 7}`}
          accentColor="#0B132B"
        />
        <SolarKpiCard
          index={1}
          icon={CheckCircle2}
          label={t('payrollPerf.completedPanels')}
          value={String(tgt.completedPanels ?? 0)}
          sub={t('payrollPerf.approvedInstallationsOnly')}
          accentColor="#10B981"
        />
        <SolarKpiCard
          index={2}
          icon={Clock}
          label={t('payrollPerf.pendingVerification')}
          value={String(tgt.pendingPanels ?? 0)}
          sub={`${(data?.verifications?.pending || []).length} ${t('payrollPerf.submissionsWaiting')}`}
          accentColor="#FFB703"
        />
        <SolarKpiCard
          index={3}
          icon={DollarSign}
          label={t('payrollPerf.estimatedNetSalary')}
          value={formatCurrency(pay.finalPayableSalary ?? pay.earnedFixedWages ?? 15000)}
          sub={`${t('payrollPerf.baseSalaryLabel')}: ${formatCurrency(pay.originalBaseSalary ?? 15000)}`}
          accentColor="#2563EB"
        />
      </div>

      {/* Transparent Monthly Salary Breakdown Card */}
      <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            <div>
              <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                {t('payrollPerf.salaryStructureTitle')} ({month})
              </h3>
              <p className="text-[11px] text-slate-500">{pay.complianceNote}</p>
            </div>
          </div>
          <span
            className={`px-3 py-1 rounded-full text-[11px] font-bold self-start ${
              pay.approvalStatus === 'Approved'
                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
            }`}
          >
            {pay.approvalStatus || t('payrollPerf.liveEstimate')}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
            <div className="text-[11px] text-slate-500">{t('payrollPerf.fixedMonthlyWages')}</div>
            <div className="text-base font-black text-[#0B132B] dark:text-white mt-0.5">
              {formatCurrency(pay.earnedFixedWages ?? 15000)}
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">{t('payrollPerf.performanceIncentive')}</div>
            <div className="text-base font-black text-emerald-700 dark:text-emerald-300 mt-0.5">
              +{formatCurrency(pay.performanceIncentive ?? 0)}
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-blue-50/70 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900">
            <div className="text-[11px] text-blue-700 dark:text-blue-300">{t('payrollPerf.approvedAdditions')}</div>
            <div className="text-base font-black text-blue-700 dark:text-blue-300 mt-0.5">
              +{formatCurrency(pay.approvedAdditionsTotal ?? 0)}
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-100 dark:border-rose-900">
            <div className="text-[11px] text-rose-700 dark:text-rose-300">{t('payrollPerf.legalDeductions')}</div>
            <div className="text-base font-black text-rose-700 dark:text-rose-300 mt-0.5">
              -{formatCurrency(pay.approvedDeductionsApplied ?? 0)}
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-[#0B132B] text-white">
            <div className="text-[11px] text-[#FFB703] font-bold">{t('payrollPerf.finalPayable')}</div>
            <div className="text-base font-black text-white mt-0.5">
              {formatCurrency(pay.finalPayableSalary ?? pay.earnedFixedWages ?? 15000)}
            </div>
          </div>
        </div>

        <p className="text-[11px] text-slate-500 font-mono bg-slate-50 dark:bg-slate-950 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800">
          {pay.calculationFormula}
        </p>

        {/* Payment Reference & Statement Download Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div className="flex flex-wrap items-center gap-4 text-slate-600 dark:text-slate-300">
            <span>
              {t('payrollPerf.proposedSalaryLabel')}:{' '}
              <strong>{formatCurrency(pay.proposedSalary ?? pay.finalPayableSalary ?? 15000)}</strong>
            </span>
            <span>
              {t('payrollPerf.paymentStatusLabel')}:{' '}
              <strong
                className={
                  pay.paymentStatus === 'Paid'
                    ? 'text-emerald-600'
                    : pay.paymentStatus === 'Failed' || pay.paymentStatus === 'Reversed'
                      ? 'text-rose-600'
                      : 'text-amber-600'
                }
              >
                {pay.paymentStatus || 'Unpaid'}
              </strong>
            </span>
            {pay.upiTransactionRef && (
              <span>
                {t('payrollPerf.upiRefLabel')}:{' '}
                <strong className="font-mono text-[#0B132B] dark:text-[#FFB703]">{pay.upiTransactionRef}</strong>
              </span>
            )}
            {pay.paymentDate && (
              <span>
                {t('payrollPerf.paymentDateLabel')}: <strong>{String(pay.paymentDate).slice(0, 10)}</strong>
              </span>
            )}
          </div>

          {pay.payrollId && (
            <button
              type="button"
              onClick={() => handleDownloadStatement(pay.payrollId)}
              data-testid="worker-download-statement-btn"
              className="px-3.5 py-2 rounded-xl bg-[#0B132B] hover:bg-slate-800 text-[#FFB703] font-extrabold flex items-center gap-1.5 self-start sm:self-auto"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('payrollPerf.downloadStatementBtn')}</span>
            </button>
          )}
        </div>
      </div>

      {/* My Salary & UPI Details Registration & Payout History Section */}
      <div
        data-testid="worker-upi-details-section"
        className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-[#FFB703]" />
            <div>
              <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                {t('payrollPerf.mySalaryUpiSection')}
              </h3>
              <p className="text-[11px] text-slate-500">{t('payrollPerf.upiPrivacyNote')}</p>
            </div>
          </div>
          <span
            className={`px-3 py-1 rounded-full text-[11px] font-extrabold ${
              data?.upiDetails?.verificationStatus === 'VERIFIED'
                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
            }`}
          >
            {data?.upiDetails?.verificationStatus === 'VERIFIED'
              ? `${t('payrollPerf.upiVerifiedBadge')} • ${data.upiDetails.maskedVpa}`
              : t('payrollPerf.upiNotRegistered')}
          </span>
        </div>

        <form onSubmit={handleRegisterUpi} className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end text-xs">
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
              {t('payrollPerf.upiInputLabel')}
            </label>
            <input
              type="text"
              required
              value={upiVpaInput}
              onChange={(e) => setUpiVpaInput(e.target.value)}
              placeholder="name@okaxis"
              className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
            />
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
              {t('payrollPerf.upiHolderLabel')}
            </label>
            <input
              type="text"
              value={upiHolderInput}
              onChange={(e) => setUpiHolderInput(e.target.value)}
              placeholder={data?.employee?.fullName || 'Account Holder Name'}
              className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
            />
          </div>
          <button
            type="submit"
            disabled={upiBusy}
            className="py-2.5 px-4 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-extrabold disabled:opacity-50"
          >
            {upiBusy
              ? t('payrollPerf.verifyingUpi')
              : data?.upiDetails?.maskedVpa
                ? t('payrollPerf.updateVerifyUpiBtn')
                : t('payrollPerf.verifySaveUpiBtn')}
          </button>
        </form>

        {(data?.payoutHistory || []).length > 0 && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 overflow-x-auto">
            <h4 className="text-xs font-extrabold text-slate-500 uppercase mb-2">
              {t('payrollPerf.previousPaymentHistory')}
            </h4>
            <table className="w-full text-xs text-left min-w-[540px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-1.5 pr-3">{t('payrollPerf.monthCol')}</th>
                  <th className="py-1.5 pr-3">UPI ID</th>
                  <th className="py-1.5 pr-3">{t('payrollPerf.netPayableCol')}</th>
                  <th className="py-1.5 pr-3">{t('payrollPerf.statusCol')}</th>
                  <th className="py-1.5 pr-3">{t('payrollPerf.upiRefLabel')}</th>
                  <th className="py-1.5">{t('payrollPerf.paymentDateLabel')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.payoutHistory.map((tx) => (
                  <tr key={tx.transactionId}>
                    <td className="py-2 pr-3 font-bold">{tx.month}</td>
                    <td className="py-2 pr-3 font-mono">{tx.maskedVpa}</td>
                    <td className="py-2 pr-3 font-black">{formatCurrency(tx.amount)}</td>
                    <td className="py-2 pr-3 font-bold">{tx.status}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">{tx.utr || tx.transactionId}</td>
                    <td className="py-2">{tx.settledAt ? String(tx.settledAt).slice(0, 10) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {[
          { id: 'overview', label: t('payrollPerf.dailyWeeklyProgress'), icon: TrendingUp },
          {
            id: 'approved',
            label: `${t('payrollPerf.approvedInstallations')} (${(data?.verifications?.approved || []).length})`,
            icon: FileCheck2
          },
          {
            id: 'pending',
            label: `${t('payrollPerf.pendingInstallations')} (${(data?.verifications?.pending || []).length})`,
            icon: Clock
          },
          { id: 'history', label: t('payrollPerf.monthlyHistory'), icon: History }
        ].map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                active
                  ? 'bg-[#0B132B] text-[#FFB703]'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content: Daily & Weekly Progress */}
      {subTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
              {t('payrollPerf.weeklyProgressChart')}
            </h4>
            <div className="grid grid-cols-4 gap-3 items-end h-44 pt-4">
              {weekly.map((w, idx) => (
                <div key={w.week} className="flex flex-col items-center h-full justify-end gap-1.5">
                  <span className="text-[11px] font-black text-[#0B132B] dark:text-white">
                    {w.approvedPanels}p
                  </span>
                  <div className="w-full max-w-[44px] h-28 bg-slate-100 dark:bg-slate-800 rounded-xl flex items-end overflow-hidden p-1">
                    <SolarChartBar
                      index={idx}
                      percentage={Math.min(100, Math.round((w.approvedPanels / maxWeeklyPanels) * 100))}
                      colorClass="bg-gradient-to-t from-[#0B132B] to-[#FFB703]"
                    />
                  </div>
                  <span className="text-[10px] text-slate-500 font-semibold text-center leading-tight">
                    {w.week.split(' ')[0]} {w.week.split(' ')[1]}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500">
              {t('payrollPerf.dailyInstallationLog')}
            </h4>
            {(data?.progressSeries?.daily || []).length === 0 ? (
              <p className="text-xs text-slate-400 italic py-6 text-center">
                {t('payrollPerf.noInstallationsMonth')}
              </p>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {data.progressSeries.daily.map((d) => (
                  <div
                    key={d.date}
                    className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 text-xs"
                  >
                    <div className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-200">
                      <Calendar className="w-3.5 h-3.5 text-[#FFB703]" />
                      <span>{d.date}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-emerald-600 font-bold">+{d.approvedPanels} {t('payrollPerf.approvedShort')}</span>
                      {d.pendingPanels > 0 && (
                        <span className="text-amber-600 font-semibold">{d.pendingPanels} {t('payrollPerf.pendingShort')}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab Content: Approved or Pending Installations */}
      {(subTab === 'approved' || subTab === 'pending') && (
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          {(data?.verifications?.[subTab] || []).length === 0 ? (
            <p className="text-xs text-slate-400 italic py-6 text-center">
              {subTab === 'approved' ? t('payrollPerf.noApprovedYet') : t('payrollPerf.noPendingYet')}
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {data.verifications[subTab].map((v) => (
                <div
                  key={v.verificationId}
                  className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="font-mono text-[10px] font-bold text-slate-400">{v.verificationId}</span>
                      <h5 className="font-extrabold text-[#0B132B] dark:text-white text-sm">
                        {v.customerName} ({v.customerId})
                      </h5>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        v.status === 'Approved'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {v.status === 'Approved'
                        ? `${v.panelsVerified || v.panelsCount} ${t('payrollPerf.panelsVerified')}`
                        : `${v.panelsCount} ${t('payrollPerf.pendingShort')}`}
                    </span>
                  </div>
                  <div className="text-slate-500 flex flex-wrap gap-3">
                    <span>{t('payrollPerf.installDate')}: <strong>{v.installationDate}</strong></span>
                    {v.approvedByName && <span>{t('payrollPerf.verifiedBy')}: <strong>{v.approvedByName}</strong></span>}
                  </div>
                  {v.reviewNotes && <p className="text-[11px] text-slate-500 italic">{v.reviewNotes}</p>}
                </div>
              ))}
            </div>
          )}

          {/* Show rejected items cleanly inside pending view if any */}
          {subTab === 'pending' && (data?.verifications?.rejected || []).length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <h4 className="text-xs font-bold text-rose-600 flex items-center gap-1.5">
                <XCircle className="w-4 h-4" />
                <span>{t('payrollPerf.rejectedInstallations')}</span>
              </h4>
              {data.verifications.rejected.map((v) => (
                <div key={v.verificationId} className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs flex justify-between">
                  <span>{v.customerName} ({v.installationDate}) — {v.panelsCount} panels</span>
                  <span className="font-bold text-rose-700 dark:text-rose-300">{v.reviewNotes}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab Content: Monthly History */}
      {subTab === 'history' && (
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 pr-3">{t('payrollPerf.monthCol')}</th>
                <th className="py-2 pr-3">{t('payrollPerf.targetCol')}</th>
                <th className="py-2 pr-3">{t('payrollPerf.completedCol')}</th>
                <th className="py-2 pr-3">{t('payrollPerf.achievementCol')}</th>
                <th className="py-2 pr-3">{t('payrollPerf.netPayableCol')}</th>
                <th className="py-2">{t('payrollPerf.statusCol')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(data?.monthlyHistory || []).map((row) => (
                <tr key={row.month} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 pr-3 font-bold">{row.month}</td>
                  <td className="py-2.5 pr-3">{row.targetPanels}</td>
                  <td className="py-2.5 pr-3 font-bold text-emerald-600">{row.completedPanels}</td>
                  <td className="py-2.5 pr-3 font-bold">{Number(row.achievementPct || 0).toFixed(2)}%</td>
                  <td className="py-2.5 pr-3 font-black">
                    {row.finalPayableSalary !== null ? formatCurrency(row.finalPayableSalary) : '—'}
                  </td>
                  <td className="py-2.5">{row.approvalStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal: Submit Solar Installation Verification */}
      <AnimatePresence>
        {showSubmitModal && (
          <SolarModalShell
            maxWidth="max-w-md"
            onClose={() => setShowSubmitModal(false)}
          >
            <div className="p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
                <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
                  <Award className="w-4 h-4 text-[#FFB703]" />
                  <span>{t('payrollPerf.submitInstallationBtn')}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setShowSubmitModal(false)}
                  className="text-slate-400 hover:text-slate-600 text-xs font-bold"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSubmitVerification} className="space-y-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {t('payrollPerf.customerSelectLabel')}
                  </label>
                  {(data?.customersQuickList || []).length > 0 ? (
                    <select
                      value={form.customerId}
                      onChange={(e) => {
                        const cust = data.customersQuickList.find((c) => c.customerId === e.target.value);
                        setForm({
                          ...form,
                          customerId: e.target.value,
                          customerName: cust?.fullName || ''
                        });
                      }}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                    >
                      {data.customersQuickList.map((c) => (
                        <option key={c.customerId} value={c.customerId}>
                          {c.customerId} — {c.fullName} ({c.district})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      value={form.customerId}
                      onChange={(e) => setForm({ ...form, customerId: e.target.value })}
                      placeholder="CUST-1001"
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                    />
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      {t('payrollPerf.installDate')}
                    </label>
                    <input
                      type="date"
                      required
                      value={form.installationDate}
                      onChange={(e) => setForm({ ...form, installationDate: e.target.value })}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      {t('payrollPerf.panelsCountLabel')}
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      required
                      value={form.panelsCount}
                      onChange={(e) => setForm({ ...form, panelsCount: e.target.value })}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {t('payrollPerf.photoEvidenceLabel')}
                  </label>
                  <input
                    type="text"
                    value={form.photoUrl}
                    onChange={(e) => setForm({ ...form, photoUrl: e.target.value })}
                    placeholder="https://... or site proof reference"
                    className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                    {t('payrollPerf.evidenceNotesLabel')}
                  </label>
                  <textarea
                    rows={2}
                    value={form.evidenceNotes}
                    onChange={(e) => setForm({ ...form, evidenceNotes: e.target.value })}
                    placeholder={t('payrollPerf.evidenceNotesPlaceholder')}
                    className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={form.customerConfirmation}
                    onChange={(e) => setForm({ ...form, customerConfirmation: e.target.checked })}
                  />
                  <span>{t('payrollPerf.customerConfirmedLabel')}</span>
                </label>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowSubmitModal(false)}
                    className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold disabled:opacity-50"
                  >
                    {submitting ? t('payrollPerf.submitting') : t('payrollPerf.submitForVerification')}
                  </button>
                </div>
              </form>
            </div>
          </SolarModalShell>
        )}
      </AnimatePresence>
    </div>
  );
}
