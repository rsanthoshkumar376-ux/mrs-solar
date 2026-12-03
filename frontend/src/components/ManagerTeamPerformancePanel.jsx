import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  DollarSign,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Target,
  TrendingUp,
  Users,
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

export default function ManagerTeamPerformancePanel() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(getCurrentMonthStr);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  // Reject installation verification modal
  const [rejectModal, setRejectModal] = useState(null);
  const [rejectReason, setRejectReason] = useState('');

  // Propose worker adjustment modal (pending Owner approval)
  const [adjModalWorker, setAdjModalWorker] = useState(null);
  const [adjForm, setAdjForm] = useState({
    adjustmentType: 'incentive',
    direction: 'addition',
    amount: 500,
    reason: ''
  });

  // Team Salary Management proposal map & Manager UPI registration
  const [proposalBonuses, setProposalBonuses] = useState({}); // { [empId]: { amount, reason } }
  const [teamSubmitNotes, setTeamSubmitNotes] = useState('');
  const [mgrUpiVpa, setMgrUpiVpa] = useState('');
  const [mgrUpiBusy, setMgrUpiBusy] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/payroll-performance/manager/dashboard', { params: { month } });
      setData(res.data);
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.loadError'));
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleReviewVerification = async (verificationId, decision, panelsCount, notes = '') => {
    setActionLoading(true);
    setError('');
    setFeedback('');
    try {
      await api.post(`/payroll-performance/verifications/${verificationId}/review`, {
        decision,
        panelsVerified: decision === 'Approved' ? Number(panelsCount) : undefined,
        reviewNotes: notes || (decision === 'Approved' ? 'Verified by Manager' : 'Rejected by Manager')
      });
      setRejectModal(null);
      setRejectReason('');
      setFeedback(
        decision === 'Approved'
          ? t('payrollPerf.installationApprovedMsg')
          : t('payrollPerf.installationRejectedMsg')
      );
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.reviewError'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleGenerateTeamReport = async () => {
    setActionLoading(true);
    setError('');
    setFeedback('');
    try {
      await api.post('/payroll-performance/payroll/generate', { month });
      setFeedback(t('payrollPerf.teamReportGeneratedMsg'));
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.generateError'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleSubmitTeamPayrollToOwner = async () => {
    setActionLoading(true);
    setError('');
    setFeedback('');
    try {
      const proposals = Object.entries(proposalBonuses)
        .filter(([, v]) => Number(v?.amount || 0) > 0)
        .map(([employeeId, v]) => ({
          employeeId,
          proposedVariableBonus: Number(v.amount),
          adjustmentReason: String(v.reason || '').trim()
        }));

      const res = await api.post('/payroll-performance/manager/submit-team-payroll', {
        month,
        proposals,
        managerNotes: teamSubmitNotes.trim() || undefined
      });
      setFeedback(res.data?.message || t('payrollPerf.teamPayrollSubmittedSuccess'));
      setProposalBonuses({});
      setTeamSubmitNotes('');
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleRegisterManagerUpi = async (e) => {
    e.preventDefault();
    setMgrUpiBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post('/payroll-performance/upi/register', {
        upiVpa: mgrUpiVpa.trim(),
        verifyNow: true
      });
      setFeedback(res.data?.message || t('payrollPerf.upiVerifiedSuccess'));
      setMgrUpiVpa('');
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.upiVerifyError'));
    } finally {
      setMgrUpiBusy(false);
    }
  };

  const handleDownloadManagerStatement = async (payrollId) => {
    if (!payrollId) return;
    try {
      const res = await api.get(`/payroll-performance/payroll/${payrollId}/statement`, {
        params: { download: 'true' },
        responseType: 'blob'
      });
      const blob = new Blob([res.data], { type: 'text/html;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `MRS_SOLAR_Salary_Statement_${data?.manager?.employeeId || 'MGR'}_${month}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.statementError'));
    }
  };

  const handleExportExcel = async () => {
    setActionLoading(true);
    setError('');
    try {
      const res = await api.get('/payroll-performance/export/excel', {
        params: { month },
        responseType: 'blob'
      });
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `MRS_SOLAR_Team_Performance_${month}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.exportError'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleSubmitAdjustmentProposal = async (e) => {
    e.preventDefault();
    if (!adjModalWorker?.payroll?.payrollId) {
      setError(t('payrollPerf.generateDraftFirst'));
      return;
    }
    setActionLoading(true);
    setError('');
    setFeedback('');
    try {
      await api.post(`/payroll-performance/payroll/${adjModalWorker.payroll.payrollId}/adjustments`, {
        adjustmentType: adjForm.adjustmentType,
        direction: adjForm.direction,
        amount: Number(adjForm.amount),
        reason: adjForm.reason.trim()
      });
      setAdjModalWorker(null);
      setAdjForm({ adjustmentType: 'incentive', direction: 'addition', amount: 500, reason: '' });
      setFeedback(t('payrollPerf.adjustmentSubmittedOwner'));
      await loadDashboard();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setActionLoading(false);
    }
  };

  if (loading && !data) {
    return <SolarLoadingState label={t('payrollPerf.loadingManager')} />;
  }

  const ts = data?.teamSummary || {};
  const mgrPay = data?.managerPayroll || {};
  const workers = data?.teamWorkers || [];
  const behindWorkers = data?.behindTargetWorkers || [];
  const pendingVerifs = data?.verifications?.pending || [];
  const weekly = data?.progressSeries?.weekly || [];
  const maxW = Math.max(1, ...weekly.map((w) => w.approvedPanels), Math.ceil((ts.teamTargetPanels || 35) / 4));

  return (
    <div className="space-y-6" data-testid="manager-team-performance-panel">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
            <Users className="w-5 h-5 text-[#FFB703]" />
            <span>{t('payrollPerf.managerTitle')}</span>
          </h2>
          <p className="text-xs text-slate-500">
            {ts.formulaLabel} • {t('payrollPerf.teamEvalRule')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold"
          />
          <button
            type="button"
            disabled={actionLoading}
            onClick={handleGenerateTeamReport}
            className="px-3.5 py-2 rounded-xl bg-[#0B132B] hover:bg-slate-800 text-[#FFB703] text-xs font-extrabold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t('payrollPerf.generateMonthlyReport')}</span>
          </button>
          <button
            type="button"
            disabled={actionLoading}
            onClick={handleExportExcel}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>{t('payrollPerf.exportExcelBtn')}</span>
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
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

      {/* Manager Team Target Hero */}
      <div className="p-5 sm:p-6 rounded-3xl bg-[#0B132B] text-white shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-[#FFB703]/20 text-[#FFB703] border border-[#FFB703]/40">
              {ts.formulaLabel}
            </span>
            <h3 className="text-xl font-black mt-2">
              {ts.completedPanels || 0} / {ts.teamTargetPanels || 0} {t('payrollPerf.teamVerifiedPanels')}
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              {t('payrollPerf.managerOwnSalary')}: <strong>{formatCurrency(mgrPay.originalBaseSalary ?? 40000)}</strong> + {t('payrollPerf.incentive')}:{' '}
              <strong className="text-emerald-300">{formatCurrency(mgrPay.performanceIncentive ?? 0)}</strong> ={' '}
              <strong className="text-[#FFB703]">{formatCurrency(mgrPay.finalPayableSalary ?? 40000)}</strong>
            </p>
          </div>

          <div className="text-right">
            <div className="text-3xl font-black text-[#FFB703]">{Number(ts.teamAchievementPct || 0).toFixed(2)}%</div>
            <div className="text-[11px] text-slate-300">
              {t('payrollPerf.managerialScore')}: <strong>{ts.managerialScore ?? 100}%</strong>
            </div>
          </div>
        </div>

        <div className="w-full h-3.5 rounded-full bg-slate-800 overflow-hidden p-0.5">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#FFB703] to-emerald-400 transition-all duration-700"
            style={{ width: `${Math.min(100, Number(ts.teamAchievementPct || 0))}%` }}
          />
        </div>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <SolarKpiCard
          index={0}
          icon={Target}
          label={t('payrollPerf.teamTargetLabel')}
          value={`${ts.teamTargetPanels ?? 0} ${t('payrollPerf.panelsUnit')}`}
          sub={`${ts.activeWorkersCount ?? 0} ${t('payrollPerf.activeWorkers')}`}
          accentColor="#0B132B"
        />
        <SolarKpiCard
          index={1}
          icon={CheckCircle2}
          label={t('payrollPerf.teamCompleted')}
          value={String(ts.completedPanels ?? 0)}
          sub={`${t('payrollPerf.remainingPanels')}: ${ts.remainingPanels ?? 0}`}
          accentColor="#10B981"
        />
        <SolarKpiCard
          index={2}
          icon={AlertTriangle}
          label={t('payrollPerf.behindTargetWorkers')}
          value={String(behindWorkers.length)}
          sub={`${pendingVerifs.length} ${t('payrollPerf.pendingReviews')}`}
          accentColor="#F43F5E"
        />
        <SolarKpiCard
          index={3}
          icon={DollarSign}
          label={t('payrollPerf.managerNetPayable')}
          value={formatCurrency(mgrPay.finalPayableSalary ?? 40000)}
          sub={mgrPay.approvalStatus || t('payrollPerf.ownerApprovalRequired')}
          accentColor="#FFB703"
        />
      </div>

      {/* Behind Target Alert Strip */}
      {behindWorkers.length > 0 && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 space-y-2">
          <div className="flex items-center gap-2 text-xs font-extrabold text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-4 h-4" />
            <span>{t('payrollPerf.behindTargetAlertHeader')} ({behindWorkers.length})</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {behindWorkers.map((w) => (
              <span
                key={w.employeeId}
                className="px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-[11px] font-bold text-rose-700 dark:text-rose-300"
              >
                {w.fullName} ({w.targetRecord?.completedPanels || 0}/{w.targetRecord?.effectiveTargetPanels || 7} •{' '}
                {Number(w.targetRecord?.achievementPct || 0).toFixed(1)}%)
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Pending Installation Verifications Review Queue */}
      <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
          <Clock className="w-4 h-4 text-[#FFB703]" />
          <span>{t('payrollPerf.pendingVerificationQueue')} ({pendingVerifs.length})</span>
        </h3>

        {pendingVerifs.length === 0 ? (
          <p className="text-xs text-slate-400 italic py-4 text-center">{t('payrollPerf.noPendingVerifications')}</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pendingVerifs.map((v) => (
              <div
                key={v.verificationId}
                className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-amber-200 dark:border-amber-900/60 space-y-2.5 text-xs"
              >
                <div className="flex items-start justify-between">
                  <div>
                    <span className="font-mono text-[10px] text-slate-400">{v.verificationId}</span>
                    <h4 className="font-extrabold text-[#0B132B] dark:text-white">{v.customerName} ({v.customerId})</h4>
                    <p className="text-slate-500">
                      {t('payrollPerf.workerLabel')}: <strong>{v.workerName}</strong> ({v.workerId})
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-xl bg-[#0B132B] text-[#FFB703] font-black">
                    {v.panelsCount} {t('payrollPerf.panelsUnit')}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 text-[11px] text-slate-500">
                  <span>{t('payrollPerf.installDate')}: <strong>{v.installationDate}</strong></span>
                  <span>
                    {t('payrollPerf.customerConfirmation')}:{' '}
                    <strong>{v.customerConfirmation ? t('payrollPerf.yesLabel') : t('payrollPerf.pendingShort')}</strong>
                  </span>
                </div>
                {v.evidenceNotes && <p className="text-[11px] text-slate-600 dark:text-slate-300">{v.evidenceNotes}</p>}
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => {
                      setRejectModal(v);
                      setRejectReason('');
                    }}
                    className="px-3 py-1.5 rounded-xl bg-rose-100 hover:bg-rose-200 text-rose-700 font-bold flex items-center gap-1"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>{t('payrollPerf.rejectBtn')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleReviewVerification(v.verificationId, 'Approved', v.panelsCount)}
                    className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{t('payrollPerf.approveBtn')}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Team Salary Management & Assigned Workers Table */}
      <div
        data-testid="manager-team-salary-section"
        className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 overflow-x-auto"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
              <Award className="w-4 h-4 text-[#FFB703]" />
              <span>{t('payrollPerf.teamSalaryManagementTitle')}</span>
            </h3>
            <p className="text-[11px] text-slate-500">{t('payrollPerf.managerNoUnlawfulDeductionNote')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={teamSubmitNotes}
              onChange={(e) => setTeamSubmitNotes(e.target.value)}
              placeholder={t('payrollPerf.teamSubmitNotesPlaceholder')}
              className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <button
              type="button"
              disabled={actionLoading}
              onClick={handleSubmitTeamPayrollToOwner}
              className="px-4 py-2 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] text-xs font-black flex items-center gap-1.5 shadow-sm"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t('payrollPerf.submitTeamPayrollBtn')}</span>
            </button>
          </div>
        </div>

        <table className="w-full text-xs text-left min-w-[980px]">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <th className="py-2 pr-3">{t('payrollPerf.workerLabel')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.targetCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.completedCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.attendanceLeaveCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.achievementCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.fixedMonthlyWages')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.policyBonusProposalCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.upiStatusCol')}</th>
              <th className="py-2 pr-3">{t('payrollPerf.netPayableCol')}</th>
              <th className="py-2">{t('payrollPerf.actionsCol')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {workers.map((w) => {
              const tgt = w.targetRecord || {};
              const pay = w.payroll || {};
              const pct = Number(tgt.achievementPct || 0);
              const bonusEntry = proposalBonuses[w.employeeId] || { amount: '', reason: '' };
              const projectedTotal = Number(pay.finalPayableSalary ?? 15000) + (Number(bonusEntry.amount) || 0);
              return (
                <tr key={w.employeeId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 pr-3">
                    <div className="font-bold text-[#0B132B] dark:text-white">{w.fullName}</div>
                    <div className="text-[10px] text-slate-400 font-mono">{w.employeeId}</div>
                  </td>
                  <td className="py-2.5 pr-3 font-bold">{tgt.effectiveTargetPanels ?? 7}</td>
                  <td className="py-2.5 pr-3 font-black text-emerald-600">{tgt.completedPanels ?? 0}</td>
                  <td className="py-2.5 pr-3 text-[11px] text-slate-500">
                    {w.attendanceDaysPresent ?? 0}d / {w.approvedLeaveDays ?? 0}lv
                  </td>
                  <td className="py-2.5 pr-3 w-32">
                    <div className="flex items-center justify-between text-[11px] font-bold mb-1">
                      <span className={w.behindTarget ? 'text-rose-600' : 'text-[#0B132B] dark:text-white'}>
                        {pct.toFixed(2)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${w.behindTarget ? 'bg-rose-500' : 'bg-[#FFB703]'}`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  </td>
                  <td className="py-2.5 pr-3 font-semibold">{formatCurrency(pay.earnedFixedWages ?? 15000)}</td>
                  <td className="py-2.5 pr-3">
                    {!pay.isLocked ? (
                      <div className="flex flex-col gap-1">
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          placeholder="+ ₹ Bonus"
                          value={bonusEntry.amount}
                          onChange={(e) =>
                            setProposalBonuses({
                              ...proposalBonuses,
                              [w.employeeId]: { ...bonusEntry, amount: e.target.value }
                            })
                          }
                          className="w-24 px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                        />
                        {Number(bonusEntry.amount) > 0 && (
                          <input
                            type="text"
                            placeholder="Bonus reason *"
                            value={bonusEntry.reason}
                            onChange={(e) =>
                              setProposalBonuses({
                                ...proposalBonuses,
                                [w.employeeId]: { ...bonusEntry, reason: e.target.value }
                              })
                            }
                            className="w-32 px-2 py-1 rounded-lg bg-amber-50 dark:bg-slate-950 border border-amber-300 text-[10px]"
                          />
                        )}
                      </div>
                    ) : (
                      <span className="text-[11px] text-emerald-600 font-bold">
                        +{formatCurrency(pay.approvedAdditionsTotal ?? 0)}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        w.upiVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {w.upiVerified ? t('payrollPerf.upiVerifiedBadge') : t('payrollPerf.missingLabel')}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 font-black text-[#0B132B] dark:text-white">
                    {formatCurrency(projectedTotal)}
                    {pay.paymentStatus === 'Paid' && (
                      <div className="text-[10px] text-emerald-600 font-bold">Paid • {pay.upiTransactionRef}</div>
                    )}
                  </td>
                  <td className="py-2.5">
                    {pay.payrollId && !String(pay.payrollId).startsWith('PREVIEW-') && !pay.isLocked ? (
                      <button
                        type="button"
                        onClick={() => setAdjModalWorker(w)}
                        className="px-2.5 py-1 rounded-lg bg-[#0B132B] text-[#FFB703] text-[10px] font-bold"
                      >
                        {t('payrollPerf.proposeAdjustment')}
                      </button>
                    ) : (
                      <span className="text-[10px] text-slate-400">
                        {pay.isLocked ? t('payrollPerf.lockedShort') : pay.approvalStatus}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Manager Holistic Salary Evaluation & Own UPI Box */}
        <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
            <h4 className="font-extrabold text-[#0B132B] dark:text-white">
              {t('payrollPerf.managerHolisticSalaryTitle')}
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div>Task Mgmt: <strong>{data?.holisticEvaluation?.taskManagementScore ?? 95}%</strong></div>
              <div>Verification SLA: <strong>{data?.holisticEvaluation?.verificationSlaScore ?? 100}%</strong></div>
              <div>Attendance: <strong>{data?.holisticEvaluation?.attendanceScore ?? 95}%</strong></div>
              <div>Composite: <strong className="text-[#0B132B] dark:text-[#FFB703]">{data?.holisticEvaluation?.managerialScore ?? 96}%</strong></div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-slate-500">
                {t('payrollPerf.paymentStatusLabel')}: <strong>{mgrPay.paymentStatus || 'Unpaid'}</strong>
                {mgrPay.upiTransactionRef ? ` • UTR: ${mgrPay.upiTransactionRef}` : ''}
              </p>
              {mgrPay.payrollId && (
                <button
                  type="button"
                  onClick={() => handleDownloadManagerStatement(mgrPay.payrollId)}
                  data-testid="manager-download-statement-btn"
                  className="px-3 py-1.5 rounded-xl bg-[#0B132B] hover:bg-slate-800 text-[#FFB703] font-extrabold text-[11px] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('payrollPerf.downloadStatementBtn')}</span>
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleRegisterManagerUpi} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-end gap-2">
            <div className="flex-1">
              <label className="font-bold flex items-center gap-1.5 mb-1">
                <Smartphone className="w-3.5 h-3.5 text-[#FFB703]" />
                <span>
                  {t('payrollPerf.managerOwnUpiLabel')}{' '}
                  {data?.managerUpi?.maskedVpa ? `(${data.managerUpi.maskedVpa})` : ''}
                </span>
              </label>
              <input
                type="text"
                required
                value={mgrUpiVpa}
                onChange={(e) => setMgrUpiVpa(e.target.value)}
                placeholder="manager@okaxis"
                className="w-full p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold"
              />
            </div>
            <button
              type="submit"
              disabled={mgrUpiBusy}
              className="px-3.5 py-2 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold whitespace-nowrap"
            >
              {mgrUpiBusy ? t('payrollPerf.verifyingUpi') : t('payrollPerf.verifySaveUpiBtn')}
            </button>
          </form>
        </div>
      </div>

      {/* Team Weekly Progress Bar Chart */}
      <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
        <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-[#FFB703]" />
          <span>{t('payrollPerf.weeklyProgressChart')}</span>
        </h3>
        <div className="grid grid-cols-4 gap-4 items-end h-40 pt-3">
          {weekly.map((w, idx) => (
            <div key={w.week} className="flex flex-col items-center h-full justify-end gap-1">
              <span className="text-xs font-black text-[#0B132B] dark:text-white">{w.approvedPanels}p</span>
              <div className="w-full max-w-[52px] h-24 bg-slate-100 dark:bg-slate-800 rounded-xl flex items-end overflow-hidden p-1">
                <SolarChartBar
                  index={idx}
                  percentage={Math.min(100, Math.round((w.approvedPanels / maxW) * 100))}
                  colorClass="bg-gradient-to-t from-[#0B132B] to-[#FFB703]"
                />
              </div>
              <span className="text-[11px] text-slate-500 font-semibold">{w.week.split(' ')[0]} {w.week.split(' ')[1]}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Reject Reason Modal */}
      <AnimatePresence>
        {rejectModal && (
          <SolarModalShell maxWidth="max-w-md" onClose={() => setRejectModal(null)}>
            <div className="p-5 space-y-4">
              <h4 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                {t('payrollPerf.rejectBtn')} — {rejectModal.verificationId}
              </h4>
              <textarea
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={t('payrollPerf.rejectReasonPlaceholder')}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRejectModal(null)}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 text-xs font-bold"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  disabled={actionLoading || rejectReason.trim().length < 3}
                  onClick={() =>
                    handleReviewVerification(rejectModal.verificationId, 'Rejected', 0, rejectReason.trim())
                  }
                  className="px-4 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold disabled:opacity-50"
                >
                  {t('payrollPerf.confirmReject')}
                </button>
              </div>
            </div>
          </SolarModalShell>
        )}
      </AnimatePresence>

      {/* Propose Worker Adjustment Modal (Owner Approval Required) */}
      <AnimatePresence>
        {adjModalWorker && (
          <SolarModalShell maxWidth="max-w-md" onClose={() => setAdjModalWorker(null)}>
            <form onSubmit={handleSubmitAdjustmentProposal} className="p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                  {t('payrollPerf.proposeAdjustment')} — {adjModalWorker.fullName}
                </h4>
                <button type="button" onClick={() => setAdjModalWorker(null)}>✕</button>
              </div>
              <p className="text-[11px] text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>{t('payrollPerf.ownerFinalApprovalNotice')}</span>
              </p>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={adjForm.direction}
                  onChange={(e) => setAdjForm({ ...adjForm, direction: e.target.value })}
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="addition">{t('payrollPerf.additionLabel')}</option>
                  <option value="deduction">{t('payrollPerf.legalDeductionLabel')}</option>
                </select>
                <select
                  value={adjForm.adjustmentType}
                  onChange={(e) => setAdjForm({ ...adjForm, adjustmentType: e.target.value })}
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="incentive">Incentive</option>
                  <option value="allowance">Allowance</option>
                  <option value="reimbursement">Reimbursement</option>
                  <option value="statutory_deduction">Statutory Deduction</option>
                  <option value="unpaid_leave_deduction">Approved Unpaid Leave</option>
                  <option value="advance_recovery">Advance Recovery</option>
                </select>
              </div>
              <input
                type="number"
                min={1}
                required
                value={adjForm.amount}
                onChange={(e) => setAdjForm({ ...adjForm, amount: e.target.value })}
                placeholder="Amount (₹)"
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
              />
              <textarea
                rows={2}
                required
                minLength={4}
                value={adjForm.reason}
                onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })}
                placeholder={t('payrollPerf.adjustmentReasonPlaceholder')}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjModalWorker(null)}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-4 py-1.5 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-extrabold"
                >
                  {t('payrollPerf.submitProposalBtn')}
                </button>
              </div>
            </form>
          </SolarModalShell>
        )}
      </AnimatePresence>
    </div>
  );
}
