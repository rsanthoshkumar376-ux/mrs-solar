import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  CreditCard,
  Download,
  Edit3,
  FileSpreadsheet,
  History,
  Lock,
  RefreshCw,
  RotateCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Target,
  UserCheck,
  Users,
  Wallet
} from 'lucide-react';
import api from '../utils/api.js';
import { formatCurrency } from '../utils/format.js';
import {
  SolarKpiCard,
  SolarLoadingState,
  SolarModalShell
} from './MotionPrimitives.jsx';

function getCurrentMonthStr() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 7);
}

export default function OwnerSalaryPerformanceControl() {
  const { t } = useTranslation();
  const [month, setMonth] = useState(getCurrentMonthStr);
  const [subTab, setSubTab] = useState('payroll'); // 'payroll' | 'overview' | 'config' | 'history'
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [payrollSearch, setPayrollSearch] = useState('');
  const [payrollFilter, setPayrollFilter] = useState('all'); // 'all' | 'manager' | 'worker' | 'unpaid' | 'paid'

  // Structure config state
  const [cfgForm, setCfgForm] = useState({
    role: 'worker',
    employeeId: '',
    baseMonthlySalary: 15000,
    minimumLegalWage: 15000,
    defaultMonthlyPanelTarget: 7,
    incentivePerExtraPanel: 500,
    milestoneBonusAt100Pct: 1000,
    managerTeamTargetMultiplier: 7,
    notes: ''
  });

  // Assign worker to manager state
  const [assignForm, setAssignForm] = useState({ workerId: '', managerId: '', reason: '' });

  // Adjustment / Post-Lock Correction Modal
  const [adjTargetPayroll, setAdjTargetPayroll] = useState(null);
  const [isPostLockMode, setIsPostLockMode] = useState(false);
  const [adjForm, setAdjForm] = useState({
    adjustmentType: 'incentive',
    direction: 'addition',
    amount: 500,
    reason: '',
    legalBasis: ''
  });

  // Direct Edit Salary Amount Modal (works on PREVIEW, Draft, and Locked Unpaid rows)
  const [editAmountModal, setEditAmountModal] = useState(null);

  // Single-Employee Pay Now / UPI Registration Modal
  const [payWorkerModal, setPayWorkerModal] = useState(null);

  // Owner Payout Provider & Payroll Schedule state
  const [payoutCfgForm, setPayoutCfgForm] = useState({
    provider: 'sandbox',
    mode: 'sandbox',
    sandboxBalance: 500000,
    payrollDayOfMonth: 1,
    cutoffDayOfMonth: 28,
    autoPrepareDrafts: true,
    cashfreeClientId: '',
    cashfreeClientSecret: '',
    razorpayxKeyId: '',
    razorpayxKeySecret: '',
    razorpayxAccountNumber: ''
  });

  const loadOwnerControl = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/payroll-performance/owner/dashboard', { params: { month } });
      setData(res.data);
      if (!assignForm.workerId && res.data?.workers?.length > 0) {
        setAssignForm((prev) => ({
          ...prev,
          workerId: res.data.workers[0].employeeId,
          managerId: res.data.workers[0].managerId || res.data?.managers?.[0]?.employeeId || ''
        }));
      }
      if (res.data?.payoutConfig || res.data?.payrollSchedule) {
        setPayoutCfgForm((prev) => ({
          ...prev,
          provider: res.data.payoutConfig?.provider || prev.provider,
          mode: res.data.payoutConfig?.mode || prev.mode,
          sandboxBalance: res.data.payoutConfig?.sandboxBalance ?? prev.sandboxBalance,
          payrollDayOfMonth: res.data.payrollSchedule?.payrollDayOfMonth ?? prev.payrollDayOfMonth,
          cutoffDayOfMonth: res.data.payrollSchedule?.cutoffDayOfMonth ?? prev.cutoffDayOfMonth,
          autoPrepareDrafts: res.data.payrollSchedule?.autoPrepareDrafts ?? prev.autoPrepareDrafts
        }));
      }
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.loadError'));
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadOwnerControl();
  }, [loadOwnerControl]);

  const handleGeneratePayroll = async () => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post('/payroll-performance/payroll/generate', { month });
      setFeedback(res.data?.message || t('payrollPerf.payrollGeneratedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.generateError'));
    } finally {
      setBusy(false);
    }
  };

  const handleExportExcel = async () => {
    setBusy(true);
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
      a.download = `MRS_SOLAR_Owner_Payroll_Performance_${month}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.exportError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStructure = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.put('/payroll-performance/owner/structures', {
        role: cfgForm.employeeId ? undefined : cfgForm.role,
        employeeId: cfgForm.employeeId.trim() || undefined,
        baseMonthlySalary: Number(cfgForm.baseMonthlySalary),
        minimumLegalWage: Number(cfgForm.minimumLegalWage),
        defaultMonthlyPanelTarget: Number(cfgForm.defaultMonthlyPanelTarget),
        incentivePerExtraPanel: Number(cfgForm.incentivePerExtraPanel),
        milestoneBonusAt100Pct: Number(cfgForm.milestoneBonusAt100Pct),
        managerTeamTargetMultiplier: Number(cfgForm.managerTeamTargetMultiplier),
        notes: cfgForm.notes.trim() || undefined
      });
      setFeedback(t('payrollPerf.configSavedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const handleAssignManager = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.put('/payroll-performance/owner/assign-manager', {
        workerId: assignForm.workerId,
        managerId: assignForm.managerId || null,
        reason: assignForm.reason.trim() || undefined
      });
      setFeedback(t('payrollPerf.managerAssignedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewAdjustment = async (payrollId, adjustmentId, decision) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.post(`/payroll-performance/payroll/${payrollId}/adjustments/${adjustmentId}/review`, {
        decision,
        reviewNotes: decision === 'Approved' ? 'Approved by Owner' : 'Declined by Owner'
      });
      setFeedback(`${t('payrollPerf.adjustmentReviewedMsg')}: ${decision}`);
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.reviewError'));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveAndLockPayroll = async (payrollId) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.post(`/payroll-performance/payroll/${payrollId}/approve`, {
        approvalNotes: 'Approved & locked by Owner',
        lockPayroll: true
      });
      setFeedback(t('payrollPerf.salaryApprovedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.reviewError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitOwnerAdjOrCorrection = async (e) => {
    e.preventDefault();
    if (!adjTargetPayroll?.payrollId) return;
    const minReasonLen = isPostLockMode ? 6 : 4;
    const trimmedReason = adjForm.reason.trim();
    if (trimmedReason.length < minReasonLen) {
      setError(`Please enter a reason of at least ${minReasonLen} characters.`);
      return;
    }
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const endpoint = isPostLockMode
        ? `/payroll-performance/payroll/${adjTargetPayroll.payrollId}/correct`
        : `/payroll-performance/payroll/${adjTargetPayroll.payrollId}/adjustments`;

      await api.post(endpoint, {
        adjustmentType: adjForm.adjustmentType,
        direction: adjForm.direction,
        amount: Number(adjForm.amount),
        reason: trimmedReason,
        legalBasis: adjForm.legalBasis.trim() || undefined
      });
      setAdjTargetPayroll(null);
      setAdjForm({ adjustmentType: 'incentive', direction: 'addition', amount: 500, reason: '', legalBasis: '' });
      setFeedback(isPostLockMode ? t('payrollPerf.postLockAppliedMsg') : t('payrollPerf.adjustmentCreatedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveAndPayAll = async () => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post('/payroll-performance/owner/approve-and-pay', { month });
      const s = res.data?.summary || {};
      if (res.data?.insufficientFunds) {
        setError(res.data.message);
      } else if (res.data?.awaitingUpiOnly || ((s.paidCount || 0) === 0 && (s.processingCount || 0) === 0 && (s.awaitingUpiCount || 0) > 0)) {
        setError(
          res.data?.message ||
            `${s.awaitingUpiCount} employee(s) do not have a verified UPI ID yet. Click "Pay Now" or "Set UPI" on any row to enter their UPI ID and pay immediately.`
        );
      } else {
        setFeedback(
          res.data?.message ||
            `${t('payrollPerf.approvePayCompleteMsg')} Paid: ${s.paidCount || 0}, Processing: ${s.processingCount || 0}, Failed: ${s.failedCount || 0}, Awaiting UPI: ${s.awaitingUpiCount || 0}, Total: ${formatCurrency(s.totalDisbursed || 0)}`
        );
      }
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const openEditAmountModal = (emp) => {
    const pay = emp?.payroll || {};
    setError('');
    setFeedback('');
    setEditAmountModal({
      employee: emp,
      payroll: pay,
      newAmount: Number(pay.finalPayableSalary ?? emp?.structure?.baseMonthlySalary ?? 15000),
      reason: pay.ownerOverrideReason || '',
      updateBaseStructure: false,
      isOverridden: pay.ownerAmountOverride !== null && pay.ownerAmountOverride !== undefined
    });
  };

  const handleSaveEditedAmount = async (e, { resetToFormula = false } = {}) => {
    if (e?.preventDefault) e.preventDefault();
    if (!editAmountModal?.employee?.employeeId) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const empId = editAmountModal.employee.employeeId;
      const res = await api.put(`/payroll-performance/owner/payroll/${empId}/amount`, {
        month,
        newAmount: resetToFormula ? 0 : Number(editAmountModal.newAmount),
        reason: editAmountModal.reason?.trim() || undefined,
        updateBaseStructure: Boolean(editAmountModal.updateBaseStructure),
        resetToFormula
      });
      setEditAmountModal(null);
      setFeedback(res.data?.message || t('payrollPerf.salaryAmountUpdatedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const openPayWorkerModal = (emp, { changeUpi = false } = {}) => {
    const pay = emp?.payroll || {};
    setError('');
    setFeedback('');
    setPayWorkerModal({
      employee: emp,
      payroll: pay,
      amount: Number(pay.finalPayableSalary ?? emp?.structure?.baseMonthlySalary ?? 15000),
      upiVpa: '',
      accountHolderName: emp.fullName || emp.employeeId,
      changeUpi: !emp.upiVerified || changeUpi,
      notes: ''
    });
  };

  const handleSaveEmployeeUpiOnly = async () => {
    if (!payWorkerModal?.employee?.employeeId) return;
    if (!payWorkerModal.upiVpa?.trim()) {
      setError(t('payrollPerf.upiRequiredMsg'));
      return;
    }
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const empId = payWorkerModal.employee.employeeId;
      const res = await api.post(`/payroll-performance/owner/employees/${empId}/upi`, {
        upiVpa: payWorkerModal.upiVpa.trim(),
        accountHolderName: payWorkerModal.accountHolderName?.trim() || payWorkerModal.employee.fullName,
        verifyNow: true
      });
      setFeedback(res.data?.message || t('payrollPerf.upiVerifiedSuccess'));
      setPayWorkerModal((prev) =>
        prev
          ? {
              ...prev,
              changeUpi: false,
              upiVpa: '',
              employee: {
                ...prev.employee,
                upiVerified: true,
                upiStatus: 'VERIFIED',
                upiMasked: res.data?.upiDetails?.maskedVpa || prev.employee.upiMasked
              }
            }
          : null
      );
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.upiVerifyError'));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPaySingleEmployee = async (e) => {
    e.preventDefault();
    if (!payWorkerModal?.employee?.employeeId) return;
    const emp = payWorkerModal.employee;
    const pay = payWorkerModal.payroll || {};

    if ((!emp.upiVerified || payWorkerModal.changeUpi) && !payWorkerModal.upiVpa?.trim()) {
      setError(t('payrollPerf.upiRequiredMsg'));
      return;
    }

    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        month,
        approvalNotes: payWorkerModal.notes?.trim() || undefined
      };
      if (payWorkerModal.upiVpa?.trim()) {
        payload.upiVpa = payWorkerModal.upiVpa.trim();
        payload.accountHolderName = payWorkerModal.accountHolderName?.trim() || emp.fullName;
      }
      const origAmt = Number(pay.finalPayableSalary ?? 0);
      const nextAmt = Number(payWorkerModal.amount ?? origAmt);
      if (Math.abs(nextAmt - origAmt) >= 0.01) {
        payload.overrideAmount = nextAmt;
        payload.reason = payWorkerModal.notes?.trim() || `Owner updated salary from ₹${origAmt} to ₹${nextAmt} at payout`;
      }

      const res = await api.post(`/payroll-performance/owner/payroll/${emp.employeeId}/pay`, payload);
      setPayWorkerModal(null);
      setFeedback(res.data?.message || t('payrollPerf.approvePayCompleteMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
      await loadOwnerControl();
    } finally {
      setBusy(false);
    }
  };

  const handleRetryFailedPayout = async (txnId) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post(`/payroll-performance/owner/payouts/${txnId}/retry`, {});
      setFeedback(`${t('payrollPerf.retryDoneMsg')}: ${res.data?.transaction?.status || 'Retried'}`);
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSavePayoutSettings = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const payload = {
        provider: payoutCfgForm.provider,
        mode: payoutCfgForm.mode,
        sandboxBalance: Number(payoutCfgForm.sandboxBalance),
        payrollDayOfMonth: Number(payoutCfgForm.payrollDayOfMonth),
        cutoffDayOfMonth: Number(payoutCfgForm.cutoffDayOfMonth),
        autoPrepareDrafts: Boolean(payoutCfgForm.autoPrepareDrafts)
      };
      if (payoutCfgForm.cashfreeClientId.trim()) payload.cashfreeClientId = payoutCfgForm.cashfreeClientId.trim();
      if (payoutCfgForm.cashfreeClientSecret.trim()) payload.cashfreeClientSecret = payoutCfgForm.cashfreeClientSecret.trim();
      if (payoutCfgForm.razorpayxKeyId.trim()) payload.razorpayxKeyId = payoutCfgForm.razorpayxKeyId.trim();
      if (payoutCfgForm.razorpayxKeySecret.trim()) payload.razorpayxKeySecret = payoutCfgForm.razorpayxKeySecret.trim();
      if (payoutCfgForm.razorpayxAccountNumber.trim()) payload.razorpayxAccountNumber = payoutCfgForm.razorpayxAccountNumber.trim();

      const res = await api.put('/payroll-performance/owner/payout-settings', payload);
      setFeedback(res.data?.message || t('payrollPerf.payoutSettingsSavedMsg'));
      await loadOwnerControl();
    } catch (err) {
      setError(err.response?.data?.message || t('payrollPerf.submitError'));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return <SolarLoadingState label={t('payrollPerf.loadingOwner')} />;
  }

  const summary = data?.summary || {};
  const allEmployees = [...(data?.managers || []), ...(data?.workers || [])];
  const pendingAdjustments = (data?.adjustments || []).filter((a) => a.status === 'Pending');
  const searchTerm = payrollSearch.trim().toLowerCase();
  const filteredEmployees = allEmployees.filter((emp) => {
    const pay = emp.payroll || {};
    if (payrollFilter === 'manager' && emp.role !== 'manager') return false;
    if (payrollFilter === 'worker' && emp.role !== 'worker') return false;
    if (payrollFilter === 'paid' && pay.paymentStatus !== 'Paid') return false;
    if (payrollFilter === 'unpaid' && pay.paymentStatus === 'Paid') return false;
    if (searchTerm) {
      const hay = `${emp.fullName || ''} ${emp.employeeId || ''} ${emp.managerName || ''}`.toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6" data-testid="owner-salary-performance-control">
      {/* Top Header: Automated Payroll & UPI Payments */}
      <div className="p-5 sm:p-6 rounded-3xl bg-[#0B132B] text-white shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#FFB703]/20 text-[#FFB703] border border-[#FFB703]/40">
            <ShieldCheck className="w-3 h-3" />
            <span>{t('payrollPerf.ownerOnlyBadge')} • {data?.payoutConfig?.effectiveChannel?.toUpperCase() || 'SANDBOX'}</span>
          </span>
          <h2 className="text-xl font-black mt-2 text-white">{t('payrollPerf.automatedPayrollTitle')}</h2>
          <p className="text-xs text-slate-300 mt-0.5">{t('payrollPerf.ownerSubtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-bold text-white"
          />
          <button
            type="button"
            disabled={busy}
            onClick={handleApproveAndPayAll}
            data-testid="approve-and-pay-all-btn"
            className="px-4 py-2 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] text-xs font-black flex items-center gap-1.5 shadow-lg"
          >
            <Send className="w-4 h-4" />
            <span>{t('payrollPerf.approveAndPayBtn')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleGeneratePayroll}
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 text-xs font-bold flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t('payrollPerf.generateDraftPayrollBtn')}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleExportExcel}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            <span>{t('payrollPerf.exportExcelBtn')}</span>
          </button>
          <button
            type="button"
            onClick={loadOwnerControl}
            className="p-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-300"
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

      {/* Company KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <SolarKpiCard
          index={0}
          icon={Wallet}
          label={t('payrollPerf.monthlyPayrollTotal')}
          value={formatCurrency(summary.totalMonthlyPayroll ?? 0)}
          sub={`${t('payrollPerf.proposedShort')}: ${formatCurrency(summary.totalProposedSalary ?? 0)} • ${t('payrollPerf.approvedShort')}: ${formatCurrency(summary.totalApprovedSalary ?? 0)}`}
          accentColor="#FFB703"
        />
        <SolarKpiCard
          index={1}
          icon={Smartphone}
          label={t('payrollPerf.awaitingAndPaidLabel')}
          value={formatCurrency(summary.totalAmountSuccessfullyPaid ?? 0)}
          sub={`${t('payrollPerf.awaitingPaymentShort')}: ${formatCurrency(summary.totalAmountAwaitingPayment ?? 0)}`}
          accentColor="#10B981"
        />
        <SolarKpiCard
          index={2}
          icon={Users}
          label={`${t('payrollPerf.workforceActive')} (${month})`}
          value={`${summary.totalWorkers ?? 0} W / ${summary.totalManagers ?? 0} M`}
          sub={`${summary.totalCompletedPanels ?? 0}/${summary.totalTargetPanels ?? 0} ${t('payrollPerf.panelsUnit')} (${Number(summary.companyAchievementPct ?? 0).toFixed(1)}%)`}
          accentColor="#0B132B"
        />
        <SolarKpiCard
          index={3}
          icon={AlertTriangle}
          label={t('payrollPerf.balanceAndFailedLabel')}
          value={formatCurrency(data?.companyBalance?.availableBalance ?? 0)}
          sub={`${summary.failedTransactionsCount ?? 0} ${t('payrollPerf.failedTxnsShort')} • ${summary.pendingAdjustmentsCount ?? 0} ${t('payrollPerf.adjustmentsLabel')}`}
          accentColor={summary.insufficientFunds || summary.failedTransactionsCount > 0 ? '#F43F5E' : '#2563EB'}
        />
      </div>

      {summary.insufficientFunds && (
        <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2 font-bold">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            {t('payrollPerf.insufficientFundsBanner', {
              available: formatCurrency(data?.companyBalance?.availableBalance ?? 0),
              required: formatCurrency(summary.totalAmountAwaitingPayment ?? 0)
            })}
          </span>
        </div>
      )}

      {/* Navigation Sub-tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {[
          { id: 'payroll', label: t('payrollPerf.tabPayrollApproval'), icon: Wallet },
          { id: 'payouts', label: `${t('payrollPerf.tabUpiPayouts')} (${(data?.payoutTransactions || []).length})`, icon: Smartphone },
          { id: 'overview', label: t('payrollPerf.tabTeamPerf'), icon: Award },
          { id: 'config', label: t('payrollPerf.tabConfigAssign'), icon: Settings2 },
          { id: 'history', label: t('payrollPerf.tabHistoryAudit'), icon: History }
        ].map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 whitespace-nowrap ${
                active
                  ? 'bg-[#0B132B] text-[#FFB703]'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* SUB-TAB 1: PAYROLL CALCULATION & APPROVAL */}
      {subTab === 'payroll' && (
        <div className="space-y-4">
          {pendingAdjustments.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2.5">
              <h4 className="text-xs font-extrabold text-amber-800 dark:text-amber-300">
                {t('payrollPerf.pendingAdjustmentsTitle')} ({pendingAdjustments.length})
              </h4>
              <div className="space-y-2">
                {pendingAdjustments.map((adj) => (
                  <div
                    key={adj.adjustmentId}
                    className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-[#0B132B] dark:text-white">
                        {adj.employeeName} ({adj.employeeId})
                      </span>{' '}
                      —{' '}
                      <span className={adj.direction === 'addition' ? 'text-emerald-600 font-black' : 'text-rose-600 font-black'}>
                        {adj.direction === 'addition' ? '+' : '-'}{formatCurrency(adj.amount)} ({adj.adjustmentType})
                      </span>
                      <div className="text-[11px] text-slate-500">{adj.reason}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewAdjustment(adj.payrollId, adj.adjustmentId, 'Rejected')}
                        className="px-2.5 py-1 rounded-lg bg-rose-100 text-rose-700 font-bold"
                      >
                        {t('payrollPerf.rejectBtn')}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReviewAdjustment(adj.payrollId, adj.adjustmentId, 'Approved')}
                        className="px-3 py-1 rounded-lg bg-emerald-600 text-white font-bold"
                      >
                        {t('payrollPerf.approveBtn')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4">
            {/* Search & Role/Status Filter Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  type="text"
                  value={payrollSearch}
                  onChange={(e) => setPayrollSearch(e.target.value)}
                  placeholder={t('payrollPerf.searchEmployeesPlaceholder')}
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-800 dark:text-white placeholder-slate-400 focus:outline-none focus:border-[#FFB703]"
                />
              </div>
              <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-bold">
                {[
                  { id: 'all', label: `${t('payrollPerf.filterAll')} (${allEmployees.length})` },
                  { id: 'manager', label: `${t('payrollPerf.filterManagers')} (${(data?.managers || []).length})` },
                  { id: 'worker', label: `${t('payrollPerf.filterWorkers')} (${(data?.workers || []).length})` },
                  { id: 'unpaid', label: t('payrollPerf.filterUnpaid') },
                  { id: 'paid', label: t('payrollPerf.filterPaid') }
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setPayrollFilter(f.id)}
                    className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                      payrollFilter === f.id
                        ? 'bg-[#0B132B] text-[#FFB703]'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredEmployees.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                {t('payrollPerf.noEmployeesMatchFilter')}
              </div>
            ) : (
              <>
                {/* Desktop & Tablet Clean 5-Column Layout (zero horizontal clipping) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 uppercase tracking-wide">
                        <th className="py-2.5 pr-3">{t('payrollPerf.employeeCol')}</th>
                        <th className="py-2.5 pr-3">{t('payrollPerf.perfBreakdownCol')}</th>
                        <th className="py-2.5 pr-3">{t('payrollPerf.upiAndStatusCol')}</th>
                        <th className="py-2.5 pr-3">{t('payrollPerf.netPayableCol')}</th>
                        <th className="py-2.5 text-right">{t('payrollPerf.actionsCol')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {filteredEmployees.map((emp) => {
                        const pay = emp.payroll || {};
                        const isPersisted = pay.payrollId && !String(pay.payrollId).startsWith('PREVIEW-');
                        const isSettledOrProcessing = pay.paymentStatus === 'Paid' || pay.paymentStatus === 'Payment Processing';
                        const isOverridden = pay.ownerAmountOverride !== null && pay.ownerAmountOverride !== undefined;
                        return (
                          <tr key={emp.employeeId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35 transition-colors">
                            <td className="py-3.5 pr-3 align-top">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-[13px] text-[#0B132B] dark:text-white">{emp.fullName}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase ${
                                    emp.role === 'manager'
                                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                      : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  }`}
                                >
                                  {emp.role}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                                {emp.employeeId}{emp.managerName ? ` • Mgr: ${emp.managerName}` : ''}
                              </div>
                            </td>

                            <td className="py-3.5 pr-3 align-top">
                              <div className="font-semibold text-slate-800 dark:text-slate-200">
                                <strong>{pay.completedPanels ?? emp.targetRecord?.completedPanels ?? 0}</strong> /{' '}
                                {pay.targetPanels ?? emp.targetRecord?.effectiveTargetPanels ?? 0} panels{' '}
                                <span className="text-[11px] text-slate-500">
                                  ({Number(pay.achievementPct ?? 0).toFixed(1)}%)
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap">
                                Base {formatCurrency(pay.earnedFixedWages ?? 0)} • Bonus{' '}
                                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                  +{formatCurrency(pay.performanceIncentive ?? 0)}
                                </span>
                                {(Number(pay.approvedAdditionsTotal || 0) > 0 || Number(pay.approvedDeductionsApplied || 0) > 0) && (
                                  <>
                                    {' '}• Adj{' '}
                                    <span className="text-sky-600 dark:text-sky-400">+{formatCurrency(pay.approvedAdditionsTotal ?? 0)}</span>
                                    /<span className="text-rose-600 dark:text-rose-400">-{formatCurrency(pay.approvedDeductionsApplied ?? 0)}</span>
                                  </>
                                )}
                              </div>
                            </td>

                            <td className="py-3.5 pr-3 align-top space-y-1.5">
                              <div>
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    pay.paymentStatus === 'Paid'
                                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                      : pay.paymentStatus === 'Failed' || pay.paymentStatus === 'Reversed'
                                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                                        : pay.isLocked
                                          ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                                  }`}
                                >
                                  {pay.isLocked && <Lock className="w-2.5 h-2.5" />}
                                  <span>{pay.paymentStatus || pay.approvalStatus}</span>
                                </span>
                              </div>
                              <div>
                                <button
                                  type="button"
                                  disabled={busy || isSettledOrProcessing}
                                  onClick={() => openPayWorkerModal(emp, { changeUpi: true })}
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold transition-colors ${
                                    emp.upiVerified
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 font-mono'
                                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25'
                                  }`}
                                >
                                  {emp.upiVerified ? emp.upiMasked : `${t('payrollPerf.missingLabel')} • ${t('payrollPerf.addUpiAction')}`}
                                </button>
                              </div>
                              {pay.upiTransactionRef && (
                                <div className="text-[10px] font-mono text-slate-400">{pay.upiTransactionRef}</div>
                              )}
                            </td>

                            <td className="py-3.5 pr-3 align-top whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-black text-[#0B132B] dark:text-white tabular-nums">
                                  {formatCurrency(pay.finalPayableSalary ?? 0)}
                                </span>
                                {isOverridden && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300 text-[9px] font-bold">
                                    Edited
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3.5 align-top text-right">
                              {!isSettledOrProcessing ? (
                                <div className="flex flex-col items-end gap-1.5">
                                  <div className="flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => openEditAmountModal(emp)}
                                      className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                      <span>{t('payrollPerf.editAmountBtn')}</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => openPayWorkerModal(emp)}
                                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shadow-sm"
                                    >
                                      <CreditCard className="w-3 h-3" />
                                      <span>
                                        {pay.paymentStatus === 'Failed' || pay.paymentStatus === 'Reversed'
                                          ? t('payrollPerf.retryPayoutBtn')
                                          : t('payrollPerf.payNowBtn')}
                                      </span>
                                    </button>
                                  </div>
                                  {isPersisted && (
                                    <div className="flex items-center justify-end gap-1.5">
                                      {!pay.isLocked ? (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setError('');
                                              setAdjTargetPayroll(pay);
                                              setIsPostLockMode(false);
                                            }}
                                            className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 text-[10px] font-semibold hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                                          >
                                            {t('payrollPerf.adjustBtn')}
                                          </button>
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() => handleApproveAndLockPayroll(pay.payrollId)}
                                            className="px-2 py-0.5 rounded-md bg-[#0B132B] border border-[#FFB703]/40 text-[#FFB703] text-[10px] font-bold whitespace-nowrap"
                                          >
                                            {t('payrollPerf.approveLockBtn')}
                                          </button>
                                        </>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setError('');
                                            setAdjTargetPayroll(pay);
                                            setIsPostLockMode(true);
                                          }}
                                          className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold whitespace-nowrap"
                                        >
                                          {t('payrollPerf.postLockCorrectBtn')}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 text-[11px] font-extrabold">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>{pay.upiTransactionRef || pay.paymentStatus}</span>
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Clean Card Stack (< 768px) */}
                <div className="md:hidden space-y-3">
                  {filteredEmployees.map((emp) => {
                    const pay = emp.payroll || {};
                    const isPersisted = pay.payrollId && !String(pay.payrollId).startsWith('PREVIEW-');
                    const isSettledOrProcessing = pay.paymentStatus === 'Paid' || pay.paymentStatus === 'Payment Processing';
                    return (
                      <div
                        key={emp.employeeId}
                        className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-bold text-sm text-[#0B132B] dark:text-white">{emp.fullName}</div>
                            <div className="text-[11px] text-slate-400 font-mono">
                              {emp.employeeId} • {emp.role?.toUpperCase()}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-sm font-black text-[#0B132B] dark:text-white">
                              {formatCurrency(pay.finalPayableSalary ?? 0)}
                            </div>
                            <span className="text-[10px] font-bold text-slate-500">{pay.paymentStatus || pay.approvalStatus}</span>
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            {pay.completedPanels ?? 0}/{pay.targetPanels ?? 0} panels ({Number(pay.achievementPct ?? 0).toFixed(1)}%)
                          </span>
                          <button
                            type="button"
                            disabled={busy || isSettledOrProcessing}
                            onClick={() => openPayWorkerModal(emp, { changeUpi: true })}
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              emp.upiVerified ? 'bg-emerald-500/15 text-emerald-400 font-mono' : 'bg-amber-500/15 text-amber-400'
                            }`}
                          >
                            {emp.upiVerified ? emp.upiMasked : t('payrollPerf.addUpiAction')}
                          </button>
                        </div>

                        {!isSettledOrProcessing && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditAmountModal(emp)}
                              className="flex-1 py-1.5 px-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-white font-bold inline-flex items-center justify-center gap-1"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>{t('payrollPerf.editAmountBtn')}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openPayWorkerModal(emp)}
                              className="flex-1 py-1.5 px-2.5 rounded-xl bg-emerald-600 text-white font-extrabold inline-flex items-center justify-center gap-1"
                            >
                              <CreditCard className="w-3 h-3" />
                              <span>{t('payrollPerf.payNowBtn')}</span>
                            </button>
                            {isPersisted && !pay.isLocked && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjTargetPayroll(pay);
                                  setIsPostLockMode(false);
                                }}
                                className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[10px] font-bold"
                              >
                                {t('payrollPerf.adjustBtn')}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 1B: UPI PAYOUT TRANSACTIONS, RETRIES & WEBHOOK LOGS */}
      {subTab === 'payouts' && (
        <div className="space-y-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto space-y-3">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
              {t('payrollPerf.payoutTransactionsTitle')} ({month})
            </h3>
            <table className="w-full text-xs text-left min-w-[760px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 pr-3">Transaction ID</th>
                  <th className="py-2 pr-3">{t('payrollPerf.employeeCol')}</th>
                  <th className="py-2 pr-3">UPI ID</th>
                  <th className="py-2 pr-3">{t('payrollPerf.netPayableCol')}</th>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">{t('payrollPerf.statusCol')}</th>
                  <th className="py-2 pr-3">UTR / Error</th>
                  <th className="py-2">{t('payrollPerf.actionsCol')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(data?.payoutTransactions || []).map((tx) => (
                  <tr key={tx.transactionId}>
                    <td className="py-2.5 pr-3 font-mono text-[11px]">{tx.transactionId}</td>
                    <td className="py-2.5 pr-3 font-bold">{tx.employeeName} ({tx.employeeId})</td>
                    <td className="py-2.5 pr-3 font-mono">{tx.maskedVpa}</td>
                    <td className="py-2.5 pr-3 font-black">{formatCurrency(tx.amount)}</td>
                    <td className="py-2.5 pr-3 uppercase text-[10px] font-bold">{tx.provider}</td>
                    <td className="py-2.5 pr-3 font-extrabold">{tx.status}</td>
                    <td className="py-2.5 pr-3 text-[11px]">
                      {tx.utr ? <span className="font-mono text-emerald-600">{tx.utr}</span> : tx.failureReason || '—'}
                    </td>
                    <td className="py-2.5">
                      {(tx.status === 'FAILED' || tx.status === 'REVERSED') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleRetryFailedPayout(tx.transactionId)}
                          className="px-2.5 py-1 rounded-lg bg-[#0B132B] text-[#FFB703] text-[10px] font-extrabold flex items-center gap-1"
                        >
                          <RotateCw className="w-3 h-3" />
                          <span>{t('payrollPerf.retryPayoutBtn')}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: INDIVIDUAL & MANAGER TEAM PERFORMANCE */}
      {subTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">{t('payrollPerf.managerTeamsSummary')}</h3>
            {(data?.managers || []).map((mgr) => {
              const tgt = mgr.targetRecord || {};
              return (
                <div key={mgr.employeeId} className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-extrabold text-[#0B132B] dark:text-white">{mgr.fullName} ({mgr.employeeId})</div>
                      <div className="text-[11px] text-slate-500">{tgt.teamFormulaLabel}</div>
                    </div>
                    <div className="text-right">
                      <span className="text-base font-black text-[#0B132B] dark:text-[#FFB703]">
                        {Number(tgt.achievementPct || 0).toFixed(2)}%
                      </span>
                      <div className="text-[10px] text-slate-500">
                        {tgt.completedPanels ?? 0}/{tgt.effectiveTargetPanels ?? 0} panels
                      </div>
                    </div>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#FFB703]"
                      style={{ width: `${Math.min(100, Number(tgt.achievementPct || 0))}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">{t('payrollPerf.workersPerformanceSummary')}</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {(data?.workers || []).map((w) => {
                const tgt = w.targetRecord || {};
                return (
                  <div key={w.employeeId} className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-bold text-[#0B132B] dark:text-white">{w.fullName} ({w.employeeId})</div>
                      <div className="text-[10px] text-slate-500">
                        {w.managerName ? `Manager: ${w.managerName}` : 'Unassigned'} • {tgt.statusLabel}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-black text-[#0B132B] dark:text-white">
                        {tgt.completedPanels ?? 0} / {tgt.effectiveTargetPanels ?? 7}
                      </div>
                      <div className="text-[10px] text-emerald-600 font-bold">{Number(tgt.achievementPct || 0).toFixed(2)}%</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: CONFIGURABLE SALARIES, TARGETS & MANAGER ASSIGNMENTS */}
      {subTab === 'config' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form onSubmit={handleSaveStructure} className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
              <Settings2 className="w-4 h-4 text-[#FFB703]" />
              <span>{t('payrollPerf.configureSalariesTargets')}</span>
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.roleCol')}</label>
                <select
                  value={cfgForm.role}
                  onChange={(e) => {
                    const role = e.target.value;
                    setCfgForm((prev) => ({
                      ...prev,
                      role,
                      baseMonthlySalary: role === 'manager' ? 40000 : 15000,
                      milestoneBonusAt100Pct: role === 'manager' ? 2500 : 1000
                    }));
                  }}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="worker">Worker (Default ₹15,000 / 7 panels)</option>
                  <option value="manager">Manager (Default ₹40,000 / 7×workers)</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.optionalEmpOverride')}</label>
                <select
                  value={cfgForm.employeeId}
                  onChange={(e) => {
                    const selectedId = e.target.value;
                    const chosen = allEmployees.find((emp) => emp.employeeId === selectedId);
                    if (chosen?.structure) {
                      setCfgForm({
                        ...cfgForm,
                        employeeId: selectedId,
                        role: chosen.role || cfgForm.role,
                        baseMonthlySalary: Number(chosen.structure.baseMonthlySalary ?? 15000),
                        minimumLegalWage: Number(chosen.structure.minimumLegalWage ?? 15000),
                        defaultMonthlyPanelTarget: Number(chosen.structure.defaultMonthlyPanelTarget ?? 7),
                        incentivePerExtraPanel: Number(chosen.structure.incentivePerExtraPanel ?? 500),
                        milestoneBonusAt100Pct: Number(chosen.structure.milestoneBonusAt100Pct ?? 1000),
                        managerTeamTargetMultiplier: Number(chosen.structure.managerTeamTargetMultiplier ?? 7)
                      });
                    } else {
                      setCfgForm({ ...cfgForm, employeeId: selectedId });
                    }
                  }}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                >
                  <option value="">All ({cfgForm.role} role default)</option>
                  {allEmployees.map((e) => (
                    <option key={e.employeeId} value={e.employeeId}>
                      {e.employeeId} — {e.fullName}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.baseMonthlySalaryInput')}</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={cfgForm.baseMonthlySalary}
                  onChange={(e) => setCfgForm({ ...cfgForm, baseMonthlySalary: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.minLegalFloorInput')}</label>
                <input
                  type="number"
                  min={0}
                  required
                  value={cfgForm.minimumLegalWage}
                  onChange={(e) => setCfgForm({ ...cfgForm, minimumLegalWage: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.panelTargetInput')}</label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  required
                  value={cfgForm.defaultMonthlyPanelTarget}
                  onChange={(e) => setCfgForm({ ...cfgForm, defaultMonthlyPanelTarget: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.extraPanelIncentiveInput')}</label>
                <input
                  type="number"
                  min={0}
                  value={cfgForm.incentivePerExtraPanel}
                  onChange={(e) => setCfgForm({ ...cfgForm, incentivePerExtraPanel: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('payrollPerf.milestoneBonusInput')}</label>
                <input
                  type="number"
                  min={0}
                  value={cfgForm.milestoneBonusAt100Pct}
                  onChange={(e) => setCfgForm({ ...cfgForm, milestoneBonusAt100Pct: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
            </div>

            <input
              type="text"
              value={cfgForm.notes}
              onChange={(e) => setCfgForm({ ...cfgForm, notes: e.target.value })}
              placeholder={t('payrollPerf.configNotePlaceholder')}
              className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
            />

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold"
            >
              {t('payrollPerf.saveConfigBtn')}
            </button>
          </form>

          <form onSubmit={handleAssignManager} className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-[#FFB703]" />
              <span>{t('payrollPerf.assignWorkerManagerTitle')}</span>
            </h3>
            <p className="text-[11px] text-slate-500">{t('payrollPerf.assignWorkerManagerHint')}</p>

            <div>
              <label className="block font-bold mb-1">{t('payrollPerf.workerLabel')}</label>
              <select
                value={assignForm.workerId}
                onChange={(e) => setAssignForm({ ...assignForm, workerId: e.target.value })}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
              >
                {(data?.workers || []).map((w) => (
                  <option key={w.employeeId} value={w.employeeId}>
                    {w.employeeId} — {w.fullName} (Current: {w.managerId || 'Unassigned'})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold mb-1">{t('payrollPerf.assignedManager')}</label>
              <select
                value={assignForm.managerId}
                onChange={(e) => setAssignForm({ ...assignForm, managerId: e.target.value })}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
              >
                <option value="">{t('payrollPerf.unassignedOption')}</option>
                {(data?.managers || []).map((m) => (
                  <option key={m.employeeId} value={m.employeeId}>
                    {m.employeeId} — {m.fullName}
                  </option>
                ))}
              </select>
            </div>

            <input
              type="text"
              value={assignForm.reason}
              onChange={(e) => setAssignForm({ ...assignForm, reason: e.target.value })}
              placeholder={t('payrollPerf.assignmentReasonPlaceholder')}
              className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
            />

            <button
              type="submit"
              disabled={busy || !assignForm.workerId}
              className="w-full py-2.5 rounded-xl bg-[#FFB703] text-[#0B132B] font-extrabold"
            >
              {t('payrollPerf.saveAssignmentBtn')}
            </button>
          </form>

          {/* Payout Provider (Cashfree / RazorpayX / Sandbox) & Automated Payroll Dates */}
          <form onSubmit={handleSavePayoutSettings} className="lg:col-span-2 p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-[#FFB703]" />
              <span>{t('payrollPerf.payoutProviderAndScheduleTitle')}</span>
            </h3>
            <p className="text-[11px] text-slate-500">
              Supports Cashfree Payouts V2, RazorpayX UPI Fund Accounts &amp; Sandbox Simulation. Live payouts require KYB onboarding, corporate bank/account credentials &amp; sufficient funds.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              <div>
                <label className="block font-bold mb-1">Provider</label>
                <select
                  value={payoutCfgForm.provider}
                  onChange={(e) => setPayoutCfgForm({ ...payoutCfgForm, provider: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="sandbox">MRS Sandbox (Testing)</option>
                  <option value="cashfree">Cashfree Payouts V2</option>
                  <option value="razorpayx">RazorpayX Payouts</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Mode</label>
                <select
                  value={payoutCfgForm.mode}
                  onChange={(e) => setPayoutCfgForm({ ...payoutCfgForm, mode: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="sandbox">Sandbox</option>
                  <option value="live">Live Production</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">Sandbox Balance (₹)</label>
                <input
                  type="number"
                  min={0}
                  value={payoutCfgForm.sandboxBalance}
                  onChange={(e) => setPayoutCfgForm({ ...payoutCfgForm, sandboxBalance: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Cut-Off Day (1-31)</label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={payoutCfgForm.cutoffDayOfMonth}
                  onChange={(e) => setPayoutCfgForm({ ...payoutCfgForm, cutoffDayOfMonth: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">Payout Day (1-28)</label>
                <input
                  type="number"
                  min={1}
                  max={28}
                  value={payoutCfgForm.payrollDayOfMonth}
                  onChange={(e) => setPayoutCfgForm({ ...payoutCfgForm, payrollDayOfMonth: e.target.value })}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="px-5 py-2.5 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold"
            >
              {t('payrollPerf.savePayoutSettingsBtn')}
            </button>
          </form>
        </div>
      )}

      {/* SUB-TAB 4: PREVIOUS MONTHS & IMMUTABLE AUDIT LOG */}
      {subTab === 'history' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">{t('payrollPerf.previousMonthsRecords')}</h3>
            <div className="space-y-2">
              {(data?.previousMonthsSummary || []).map((mRow) => (
                <button
                  key={mRow.month}
                  type="button"
                  onClick={() => {
                    setMonth(mRow.month);
                    setSubTab('payroll');
                  }}
                  className="w-full p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-[#FFB703] flex items-center justify-between text-xs text-left"
                >
                  <div>
                    <div className="font-extrabold text-[#0B132B] dark:text-white">{mRow.month}</div>
                    <div className="text-[10px] text-slate-500">
                      {mRow.totalCompletedPanels}/{mRow.totalTargetPanels} panels ({Number(mRow.achievementPct).toFixed(1)}%)
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-black text-[#0B132B] dark:text-white">{formatCurrency(mRow.totalPayrollPayable)}</div>
                    <div className="text-[10px] text-emerald-600 font-bold">{mRow.lockedCount} locked</div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white">{t('payrollPerf.auditLogTitle')}</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {(data?.auditLogs || []).map((log) => (
                <div key={log.id} className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] font-black text-[#0B132B] dark:text-[#FFB703]">{log.action}</span>
                    <span className="text-[10px] text-slate-400">
                      {log.timestamp ? new Date(log.timestamp).toLocaleString() : ''}
                    </span>
                  </div>
                  <p className="text-slate-700 dark:text-slate-300">{log.notes}</p>
                  <p className="text-[10px] text-slate-400">
                    Actor: {log.actorName} {log.targetEmployeeId ? `• Target: ${log.targetEmployeeId}` : ''}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Owner Adjustment / Post-Lock Correction Modal */}
      {adjTargetPayroll && (
        <SolarModalShell isOpen maxWidth="max-w-md" onClose={() => setAdjTargetPayroll(null)}>
            <form onSubmit={handleSubmitOwnerAdjOrCorrection} className="p-5 space-y-3 text-xs text-slate-800 dark:text-slate-100">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <h4 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                  {isPostLockMode ? t('payrollPerf.postLockCorrectBtn') : t('payrollPerf.adjustBtn')} — {adjTargetPayroll.employeeName}
                </h4>
                <button type="button" onClick={() => setAdjTargetPayroll(null)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">✕</button>
              </div>
              {error && (
                <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-[11px] text-red-700 dark:text-red-300 font-semibold">
                  {error}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={adjForm.direction}
                  onChange={(e) => setAdjForm({ ...adjForm, direction: e.target.value })}
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold text-slate-900 dark:text-white"
                >
                  <option value="addition">{t('payrollPerf.additionLabel')}</option>
                  <option value="deduction">{t('payrollPerf.legalDeductionLabel')}</option>
                </select>
                <select
                  value={adjForm.adjustmentType}
                  onChange={(e) => setAdjForm({ ...adjForm, adjustmentType: e.target.value })}
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold text-slate-900 dark:text-white"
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
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold text-slate-900 dark:text-white"
              />
              <div>
                <label className="block text-[11px] font-bold mb-1 text-slate-600 dark:text-slate-300">
                  Reason * (minimum {isPostLockMode ? 6 : 4} characters)
                </label>
                <textarea
                  rows={2}
                  required
                  minLength={isPostLockMode ? 6 : 4}
                  value={adjForm.reason}
                  onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })}
                  placeholder={t('payrollPerf.adjustmentReasonPlaceholder')}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder-slate-400"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjTargetPayroll(null)}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-extrabold shadow-sm"
                >
                  {isPostLockMode ? t('payrollPerf.applyCorrectionBtn') : t('payrollPerf.saveAdjustmentBtn')}
                </button>
              </div>
            </form>
          </SolarModalShell>
        )}

        {/* Owner Direct Edit Salary Amount Modal */}
        {editAmountModal && (
          <SolarModalShell isOpen maxWidth="max-w-md" onClose={() => setEditAmountModal(null)}>
            <form onSubmit={(e) => handleSaveEditedAmount(e, { resetToFormula: false })} className="p-5 space-y-3 text-xs text-slate-800 dark:text-slate-100">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <div>
                  <h4 className="text-sm font-extrabold text-[#0B132B] dark:text-white">
                    {t('payrollPerf.editAmountModalTitle')} — {editAmountModal.employee.fullName}
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    {editAmountModal.employee.employeeId} • {editAmountModal.employee.role?.toUpperCase()} • {month}
                  </p>
                </div>
                <button type="button" onClick={() => setEditAmountModal(null)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">✕</button>
              </div>
              {error && (
                <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-[11px] text-red-700 dark:text-red-300 font-semibold">
                  {error}
                </div>
              )}

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div>
                  <div className="text-[10px] text-slate-500 uppercase font-bold">{t('payrollPerf.currentPayableLabel')}</div>
                  <div className="text-base font-black text-[#0B132B] dark:text-white">
                    {formatCurrency(editAmountModal.payroll?.finalPayableSalary || 0)}
                  </div>
                </div>
                <div className="text-right text-[11px] text-slate-500">
                  <div>{editAmountModal.payroll?.completedPanels ?? 0}/{editAmountModal.payroll?.targetPanels ?? 7} panels</div>
                  {editAmountModal.payroll?.isLocked && (
                    <span className="text-amber-600 font-bold">Locked (Audited Edit)</span>
                  )}
                </div>
              </div>

              <div>
                <label className="block font-bold mb-1 text-[#0B132B] dark:text-slate-200">
                  {t('payrollPerf.newSalaryAmountLabel')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={500000}
                  step="1"
                  required
                  value={editAmountModal.newAmount}
                  onChange={(e) => setEditAmountModal({ ...editAmountModal, newAmount: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-base font-black"
                />
              </div>

              <div>
                <label className="block font-bold mb-1 text-[#0B132B] dark:text-slate-200">
                  {t('payrollPerf.changeReasonOptionalLabel')}
                </label>
                <input
                  type="text"
                  value={editAmountModal.reason}
                  onChange={(e) => setEditAmountModal({ ...editAmountModal, reason: e.target.value })}
                  placeholder={t('payrollPerf.editAmountReasonPlaceholder')}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editAmountModal.updateBaseStructure}
                  onChange={(e) => setEditAmountModal({ ...editAmountModal, updateBaseStructure: e.target.checked })}
                  className="rounded border-slate-300"
                />
                <span>{t('payrollPerf.applyOngoingStructureLabel')}</span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {editAmountModal.isOverridden ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSaveEditedAmount(null, { resetToFormula: true })}
                    className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-800 font-bold"
                  >
                    {t('payrollPerf.resetFormulaBtn')}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditAmountModal(null)}
                    className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="px-4 py-2 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-extrabold shadow-sm"
                  >
                    {t('payrollPerf.saveAmountBtn')}
                  </button>
                </div>
              </div>
            </form>
          </SolarModalShell>
        )}

        {/* Owner Single-Employee Pay Now & UPI Verification Modal */}
        {payWorkerModal && (
          <SolarModalShell isOpen maxWidth="max-w-md" onClose={() => setPayWorkerModal(null)}>
            <form onSubmit={handleConfirmPaySingleEmployee} className="p-5 space-y-3 text-xs text-slate-800 dark:text-slate-100">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
                <div>
                  <h4 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-1.5">
                    <CreditCard className="w-4 h-4 text-emerald-600" />
                    <span>{t('payrollPerf.payModalTitle')} — {payWorkerModal.employee.fullName}</span>
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    {payWorkerModal.employee.employeeId} • {month} • Balance: {formatCurrency(data?.companyBalance?.availableBalance || 0)}
                  </p>
                </div>
                <button type="button" onClick={() => setPayWorkerModal(null)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white">✕</button>
              </div>
              {error && (
                <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-[11px] text-red-700 dark:text-red-300 font-semibold">
                  {error}
                </div>
              )}

              <div>
                <label className="block font-bold mb-1 text-[#0B132B] dark:text-slate-200">
                  {t('payrollPerf.amountToPayLabel')}
                </label>
                <input
                  type="number"
                  min={1}
                  max={500000}
                  step="1"
                  required
                  value={payWorkerModal.amount}
                  onChange={(e) => setPayWorkerModal({ ...payWorkerModal, amount: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-base font-black text-emerald-700 dark:text-emerald-400"
                />
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#0B132B] dark:text-white flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-[#FFB703]" />
                    <span>{t('payrollPerf.beneficiaryUpiSection')}</span>
                  </span>
                  {payWorkerModal.employee.upiVerified && (
                    <button
                      type="button"
                      onClick={() => setPayWorkerModal({ ...payWorkerModal, changeUpi: !payWorkerModal.changeUpi })}
                      className="text-[10px] font-bold text-sky-600 underline"
                    >
                      {payWorkerModal.changeUpi ? t('cancel') : t('payrollPerf.changeUpiLink')}
                    </button>
                  )}
                </div>

                {payWorkerModal.employee.upiVerified && !payWorkerModal.changeUpi ? (
                  <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between">
                    <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                      {payWorkerModal.employee.upiMasked}
                    </span>
                    <span className="text-[10px] font-extrabold text-emerald-600">
                      {t('payrollPerf.upiVerifiedBadge')}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {!payWorkerModal.employee.upiVerified && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300 font-semibold">
                        {t('payrollPerf.ownerEnterUpiHint')}
                      </p>
                    )}
                    <input
                      type="text"
                      value={payWorkerModal.upiVpa}
                      onChange={(e) => setPayWorkerModal({ ...payWorkerModal, upiVpa: e.target.value })}
                      placeholder="e.g. name@okaxis or mobile@ybl"
                      className="w-full p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono"
                    />
                    <input
                      type="text"
                      value={payWorkerModal.accountHolderName}
                      onChange={(e) => setPayWorkerModal({ ...payWorkerModal, accountHolderName: e.target.value })}
                      placeholder={t('payrollPerf.upiHolderLabel')}
                      className="w-full p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700"
                    />
                  </div>
                )}
              </div>

              <input
                type="text"
                value={payWorkerModal.notes}
                onChange={(e) => setPayWorkerModal({ ...payWorkerModal, notes: e.target.value })}
                placeholder={t('payrollPerf.payoutNotesPlaceholder')}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPayWorkerModal(null)}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold"
                >
                  {t('cancel')}
                </button>
                {payWorkerModal.upiVpa?.trim() && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveEmployeeUpiOnly}
                    className="px-3 py-1.5 rounded-xl bg-amber-100 text-amber-900 font-bold"
                  >
                    {t('payrollPerf.verifyUpiOnlyBtn')}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {t('payrollPerf.confirmPayNowBtn')} ({formatCurrency(payWorkerModal.amount || 0)})
                  </span>
                </button>
              </div>
            </form>
          </SolarModalShell>
        )}
    </div>
  );
}
