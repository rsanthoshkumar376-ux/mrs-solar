import React, { useEffect, useState } from 'react';
import {
  Landmark, ShieldCheck, AlertTriangle, CheckCircle2, XCircle,
  Calculator, FileSpreadsheet, Clock, Settings as SettingsIcon,
  Sliders, History, Edit3, X, Percent
} from 'lucide-react';
import api from '../utils/api.js';
import { formatCurrency, formatDate } from '../utils/format.js';
import { ALLOWED_EMI_DURATIONS, MAX_ANNUAL_INTEREST_RATE, calculateReducingBalanceEmi } from '../utils/emiCalculator.js';
import SmartEmiCalculatorPanel from './SmartEmiCalculatorPanel.jsx';

export default function OwnerEmiManagementPanel({ onPortfolioUpdated = null, lang = 'en' }) {
  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState(null);
  const [subTab, setSubTab] = useState('overview'); // 'overview' | 'utr' | 'applications' | 'customers' | 'audits' | 'calculator'
  const [feedback, setFeedback] = useState(null); // { type: 'success'|'error', text }

  // Interest Policy State
  const [defaultRate, setDefaultRate] = useState('12');
  const [maxRate, setMaxRate] = useState('20');
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Term Revision Modal
  const [termModalCustomer, setTermModalCustomer] = useState(null);
  const [termRate, setTermRate] = useState('12');
  const [termDuration, setTermDuration] = useState('24');
  const [termLoanAmount, setTermLoanAmount] = useState('');
  const [termDownPayment, setTermDownPayment] = useState('0');
  const [termReason, setTermReason] = useState('');
  const [termAgreed, setTermAgreed] = useState(false);
  const [termAgreementRef, setTermAgreementRef] = useState('');
  const [savingTerms, setSavingTerms] = useState(false);

  // Reject UTR Modal
  const [rejectingUtr, setRejectingUtr] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [processingUtrKey, setProcessingUtrKey] = useState('');

  // Approve Application override inputs
  const [appOverrides, setAppOverrides] = useState({});

  const fetchPortfolioReport = async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/emi/portfolio-report');
      setReport(res.data);
      if (res.data?.settings) {
        setDefaultRate(String(res.data.settings.defaultAnnualInterestRate ?? 12));
        setMaxRate(String(res.data.settings.maxAnnualInterestRate ?? 20));
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Failed to load Smart EMI report' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPortfolioReport();
  }, []);

  const notifyParent = () => {
    if (onPortfolioUpdated) onPortfolioUpdated();
  };

  const handleSaveInterestPolicy = async (e) => {
    e.preventDefault();
    setFeedback(null);
    const numDefault = Number(defaultRate);
    const numMax = Number(maxRate);
    if (!Number.isFinite(numMax) || numMax < 0 || numMax > MAX_ANNUAL_INTEREST_RATE) {
      setFeedback({ type: 'error', text: `Maximum annual interest rate cannot exceed ${MAX_ANNUAL_INTEREST_RATE}% per annum.` });
      return;
    }
    if (!Number.isFinite(numDefault) || numDefault < 0 || numDefault > numMax) {
      setFeedback({ type: 'error', text: `Default annual interest rate must be between 0% and ${numMax}% per annum.` });
      return;
    }
    setSavingPolicy(true);
    try {
      const res = await api.put('/admin/emi/settings', {
        defaultAnnualInterestRate: numDefault,
        maxAnnualInterestRate: numMax
      });
      setFeedback({ type: 'success', text: res.data?.message || 'Interest rate policy updated.' });
      await fetchPortfolioReport();
      notifyParent();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Failed to update interest policy.' });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleVerifyUtrPaid = async (item) => {
    setProcessingUtrKey(`${item.customerId}-${item.emiNumber}`);
    setFeedback(null);
    try {
      const res = await api.post('/admin/payments/mark-paid', {
        customerId: item.customerId,
        emiNumber: item.emiNumber,
        utrNumber: item.submittedUtr,
        paymentDate: new Date().toISOString().split('T')[0],
        remarks: `Owner verified ${item.paymentApp || 'UPI'} UTR ${item.submittedUtr}`
      });
      setFeedback({ type: 'success', text: res.data?.message || `EMI #${item.emiNumber} verified & marked Paid.` });
      await fetchPortfolioReport();
      notifyParent();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Verification failed.' });
    } finally {
      setProcessingUtrKey('');
    }
  };

  const handleConfirmRejectUtr = async (e) => {
    e.preventDefault();
    if (!rejectingUtr) return;
    setProcessingUtrKey(`${rejectingUtr.customerId}-${rejectingUtr.emiNumber}`);
    setFeedback(null);
    try {
      const res = await api.post('/admin/payments/reject-utr', {
        customerId: rejectingUtr.customerId,
        emiNumber: rejectingUtr.emiNumber,
        utrNumber: rejectingUtr.submittedUtr,
        reason: rejectReason.trim()
      });
      setFeedback({ type: 'success', text: res.data?.message || 'UTR rejected; EMI stays unpaid.' });
      setRejectingUtr(null);
      setRejectReason('');
      await fetchPortfolioReport();
      notifyParent();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Failed to reject UTR.' });
    } finally {
      setProcessingUtrKey('');
    }
  };

  const handleReviewApplication = async (app, decision) => {
    setFeedback(null);
    const ov = appOverrides[app.applicationId] || {};
    try {
      const res = await api.post(`/admin/loan-applications/${app.applicationId}/review`, {
        decision,
        annualInterestRate: ov.rate !== undefined ? Number(ov.rate) : Number(app.annualInterestRate),
        emiDuration: ov.duration !== undefined ? Number(ov.duration) : Number(app.emiDuration),
        downPayment: ov.downPayment !== undefined ? Number(ov.downPayment) : Number(app.downPayment || 0),
        reviewNotes: ov.notes || (decision === 'approve' ? 'Approved by Owner' : 'Declined by Owner')
      });
      setFeedback({ type: 'success', text: res.data?.message || `Loan application ${decision}d.` });
      await fetchPortfolioReport();
      notifyParent();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Failed to process loan application.' });
    }
  };

  const openTermModal = (cust) => {
    setTermModalCustomer(cust);
    setTermRate(String(Math.min(20, Number(cust.annualInterestRate || 12))));
    setTermDuration(String(ALLOWED_EMI_DURATIONS.includes(Number(cust.emiDuration)) ? cust.emiDuration : 24));
    setTermLoanAmount(String(cust.loanAmount || 100000));
    setTermDownPayment(String(cust.downPayment || 0));
    setTermReason('');
    setTermAgreed(false);
    setTermAgreementRef('');
  };

  const handleSaveTermRevision = async (e) => {
    e.preventDefault();
    if (!termModalCustomer) return;
    const rate = Number(termRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > MAX_ANNUAL_INTEREST_RATE) {
      setFeedback({ type: 'error', text: `Interest rate must stay within 0% to ${MAX_ANNUAL_INTEREST_RATE}% p.a.` });
      return;
    }
    setSavingTerms(true);
    setFeedback(null);
    try {
      const res = await api.put(`/admin/customers/${termModalCustomer.customerId}/loan-terms`, {
        annualInterestRate: rate,
        emiDuration: Number(termDuration),
        loanAmount: Number(termLoanAmount),
        downPayment: Number(termDownPayment || 0),
        reason: termReason.trim(),
        customerAgreed: termAgreed,
        agreementReference: termAgreementRef.trim()
      });
      setFeedback({ type: 'success', text: res.data?.message || 'Loan revision processed.' });
      setTermModalCustomer(null);
      await fetchPortfolioReport();
      notifyParent();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.message || 'Failed to save loan revision.' });
    } finally {
      setSavingTerms(false);
    }
  };

  const summary = report?.summary || {};
  const pendingUtrs = report?.pendingUtrSubmissions || [];
  const loanApplications = report?.loanApplications || [];
  const customers = report?.customerWiseDetails || [];
  const monthlyReport = report?.monthlyCollectionReport || [];
  const auditLogs = report?.auditLogs || [];

  const termPreview = termModalCustomer
    ? calculateReducingBalanceEmi({
        loanAmount: Number(termLoanAmount || 0),
        annualInterestRate: Number(termRate),
        durationMonths: Number(termDuration || 24)
      })
    : null;

  return (
    <div className="glass-premium rounded-3xl p-5 sm:p-7 shadow-sm space-y-6 border border-teal-500/20">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200/60 dark:border-slate-800/60">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 rounded-2xl bg-teal-50 dark:bg-teal-950/60 text-teal-600 dark:text-teal-400">
            <Landmark className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-lg sm:text-xl font-black text-slate-800 dark:text-white">
                {lang === 'ta' ? 'ஸ்மார்ட் EMI & சூரிய கடன் மேலாண்மை' : 'Smart EMI & Solar Loan Management Console'}
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                Max Cap: 20% p.a. • Battery-Free
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Owner governance: set 0%–20% annual rates, verify customer UTRs, approve loan applications, track collections & audit term agreements.
            </p>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'overview', label: 'Rate Policy & Monthly Report' },
            { id: 'utr', label: `Verify UTR (${pendingUtrs.length})` },
            { id: 'applications', label: `Loan Applications (${loanApplications.filter((a) => a.status === 'Pending Owner Approval').length})` },
            { id: 'customers', label: `Customer Loans (${customers.length})` },
            { id: 'audits', label: `Audit Logs (${auditLogs.length})` },
            { id: 'calculator', label: 'EMI Calculator' }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                subTab === tab.id
                  ? 'bg-teal-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {feedback && (
        <div className={`p-3.5 rounded-2xl text-xs font-bold flex items-center justify-between border ${
          feedback.type === 'success'
            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
            : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
        }`}>
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)}><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Summary KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-800/60">
          <span className="text-[10px] font-bold uppercase text-slate-400 block">Active Solar Loans</span>
          <span className="text-xl font-black text-slate-800 dark:text-white font-mono mt-1 block">{loading ? '...' : summary.totalActiveLoans || 0}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200/60 dark:border-slate-800/60">
          <span className="text-[10px] font-bold uppercase text-slate-400 block">Expected EMI Total</span>
          <span className="text-base sm:text-lg font-black text-slate-800 dark:text-white font-mono mt-1 block">{formatCurrency(summary.totalExpectedEmiAmount || 0, false)}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/60 dark:border-emerald-800/40">
          <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Total EMI Collected</span>
          <span className="text-base sm:text-lg font-black text-emerald-700 dark:text-emerald-300 font-mono mt-1 block">{formatCurrency(summary.totalCollectedAmount || 0, false)}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-800/40">
          <span className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-400 block">Total Pending EMI</span>
          <span className="text-base sm:text-lg font-black text-amber-700 dark:text-amber-300 font-mono mt-1 block">{formatCurrency(summary.totalPendingEmiAmount || 0, false)}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200/60 dark:border-rose-800/40">
          <span className="text-[10px] font-bold uppercase text-rose-700 dark:text-rose-400 block">Total Overdue EMI</span>
          <span className="text-base sm:text-lg font-black text-rose-700 dark:text-rose-300 font-mono mt-1 block">{formatCurrency(summary.totalOverdueEmiAmount || 0, false)}</span>
        </div>
        <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/20 border border-indigo-200/60 dark:border-indigo-800/40">
          <span className="text-[10px] font-bold uppercase text-indigo-700 dark:text-indigo-400 block">Expected / Earned Interest</span>
          <span className="text-sm sm:text-base font-black text-indigo-700 dark:text-indigo-300 font-mono mt-1 block">
            {formatCurrency(summary.totalInterestIncomeExpected || 0, false)}
          </span>
          <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-semibold">
            Realized: {formatCurrency(summary.totalInterestIncomeRealized || 0, false)}
          </span>
        </div>
      </div>

      {/* TAB 1: RATE POLICY & MONTHLY COLLECTION REPORT */}
      {subTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Owner Interest Rate Governance */}
          <form onSubmit={handleSaveInterestPolicy} className="lg:col-span-5 p-5 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center space-x-2">
              <Sliders className="w-4 h-4 text-teal-600" />
              <h4 className="font-bold text-sm text-slate-800 dark:text-white">
                Owner Interest Rate Governance (0% – 20% p.a.)
              </h4>
            </div>
            <p className="text-xs text-slate-500">
              System hard cap strictly locks interest rates at 20% per annum. No manager or customer can exceed this limit.
            </p>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">Default Rate (% p.a.)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="25"
                  value={defaultRate}
                  onChange={(e) => setDefaultRate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-white outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">Owner Ceiling (&le; 20% p.a.)</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="25"
                  value={maxRate}
                  onChange={(e) => setMaxRate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-white outline-none focus:border-teal-500"
                />
              </div>
            </div>
            {Number(maxRate) > 20 || Number(defaultRate) > 20 ? (
              <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                Violation blocked: Maximum permitted interest rate is 20% per annum.
              </p>
            ) : null}
            <button
              type="submit"
              disabled={savingPolicy}
              className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold transition-colors"
            >
              {savingPolicy ? 'Saving Policy...' : 'Save Owner Interest Rate Policy'}
            </button>
          </form>

          {/* Monthly Collection & Interest Income Report */}
          <div className="lg:col-span-7 p-5 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="font-bold text-sm text-slate-800 dark:text-white flex items-center space-x-2">
              <FileSpreadsheet className="w-4 h-4 text-teal-600" />
              <span>Monthly Collection & Interest Income Report</span>
            </h4>
            <div className="overflow-x-auto max-h-60 overflow-y-auto rounded-xl border border-slate-200/70 dark:border-slate-800">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-100 dark:bg-slate-900 text-slate-500 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2">Month</th>
                    <th className="px-3 py-2 text-right">Receipts</th>
                    <th className="px-3 py-2 text-right">Collected</th>
                    <th className="px-3 py-2 text-right">Principal</th>
                    <th className="px-3 py-2 text-right">Interest Income</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {monthlyReport.length === 0 ? (
                    <tr><td colSpan="5" className="px-3 py-6 text-center text-slate-400">No verified monthly collections logged yet.</td></tr>
                  ) : monthlyReport.map((m) => (
                    <tr key={m.month} className="hover:bg-white/60 dark:hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-mono font-bold text-slate-700 dark:text-slate-200">{m.month}</td>
                      <td className="px-3 py-2 text-right">{m.paymentsCount}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">{formatCurrency(m.totalCollected)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatCurrency(m.principalCollected)}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-indigo-600 dark:text-indigo-400">{formatCurrency(m.interestEarned)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PENDING UTR VERIFICATION QUEUE */}
      {subTab === 'utr' && (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            Customer-submitted UTRs are never auto-marked Paid. Verify bank credit first before approving or rejecting.
          </p>
          {pendingUtrs.length === 0 ? (
            <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900/40 text-xs text-slate-400">
              No pending UTR submissions awaiting verification.
            </div>
          ) : (
            <div className="space-y-2.5">
              {pendingUtrs.map((item) => {
                const key = `${item.customerId}-${item.emiNumber}`;
                return (
                  <div key={key} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-amber-200 dark:border-amber-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-bold text-slate-800 dark:text-white">
                        {item.fullName} ({item.customerId}) — EMI #{item.emiNumber} ({formatCurrency(item.dueAmount)})
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        UTR: <strong className="font-mono text-teal-600 dark:text-teal-400">{item.submittedUtr}</strong> &bull;
                        Method: <strong>{item.paymentApp}</strong> &bull;
                        Ref: <span className="font-mono">{item.paymentReference}</span>
                      </p>
                    </div>
                    <div className="flex items-center space-x-2 shrink-0">
                      <button
                        type="button"
                        disabled={processingUtrKey === key}
                        onClick={() => handleVerifyUtrPaid(item)}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center space-x-1 disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Verify & Mark Paid</span>
                      </button>
                      <button
                        type="button"
                        disabled={processingUtrKey === key}
                        onClick={() => {
                          setRejectingUtr(item);
                          setRejectReason('UTR not credited in bank statement');
                        }}
                        className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center space-x-1 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject UTR</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: LOAN APPLICATIONS APPROVAL QUEUE */}
      {subTab === 'applications' && (
        <div className="space-y-3">
          {loanApplications.length === 0 ? (
            <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900/40 text-xs text-slate-400">
              No solar loan applications submitted yet.
            </div>
          ) : (
            loanApplications.map((app) => {
              const ov = appOverrides[app.applicationId] || {};
              const isPending = app.status === 'Pending Owner Approval';
              return (
                <div key={app._id || app.applicationId} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-teal-600 dark:text-teal-400">{app.applicationId}</span>
                      <h5 className="font-bold text-sm text-slate-800 dark:text-white">
                        {app.customerName} ({app.customerId})
                      </h5>
                      <p className="text-slate-500">
                        Cost: {formatCurrency(app.solarCost)} &bull; Down: {formatCurrency(app.downPayment)} &bull; Principal: <strong>{formatCurrency(app.loanAmount)}</strong> &bull; Rate: <strong>{app.annualInterestRate}% p.a.</strong> &bull; Duration: <strong>{app.emiDuration}m</strong> &bull; EMI: <strong>{formatCurrency(app.monthlyEmi)}</strong>
                      </p>
                    </div>
                    <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase ${
                      app.status.includes('Approved') ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : app.status === 'Rejected' ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                      : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
                    }`}>
                      {app.status}
                    </span>
                  </div>
                  {isPending && (
                    <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        max="20"
                        placeholder={`Rate % (≤20): ${app.annualInterestRate}`}
                        value={ov.rate ?? app.annualInterestRate}
                        onChange={(e) => setAppOverrides((prev) => ({ ...prev, [app.applicationId]: { ...ov, rate: e.target.value } }))}
                        className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                      />
                      <select
                        value={ov.duration ?? app.emiDuration}
                        onChange={(e) => setAppOverrides((prev) => ({ ...prev, [app.applicationId]: { ...ov, duration: e.target.value } }))}
                        className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                      >
                        {ALLOWED_EMI_DURATIONS.map((m) => (
                          <option key={m} value={m}>{m} Months</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        placeholder={`Down Pay: ${app.downPayment}`}
                        value={ov.downPayment ?? app.downPayment}
                        onChange={(e) => setAppOverrides((prev) => ({ ...prev, [app.applicationId]: { ...ov, downPayment: e.target.value } }))}
                        className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                      />
                      <button
                        type="button"
                        onClick={() => handleReviewApplication(app, 'approve')}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                      >
                        Approve Loan
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReviewApplication(app, 'reject')}
                        className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold"
                      >
                        Reject Loan
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 4: CUSTOMER-WISE LOAN DETAILS & TERM REVISION */}
      {subTab === 'customers' && (
        <div className="overflow-x-auto max-h-96 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-500 uppercase text-[10px] sticky top-0">
              <tr>
                <th className="px-3.5 py-2.5">Customer</th>
                <th className="px-3.5 py-2.5 text-right">Loan Amt</th>
                <th className="px-3.5 py-2.5">Rate</th>
                <th className="px-3.5 py-2.5 text-right">Monthly EMI</th>
                <th className="px-3.5 py-2.5 text-right">Paid</th>
                <th className="px-3.5 py-2.5 text-right">Pending / Overdue</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5 text-right">Terms Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {customers.map((c) => (
                <tr key={c.customerId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3.5 py-2.5">
                    <p className="font-bold text-slate-800 dark:text-white">{c.fullName}</p>
                    <p className="font-mono text-[10px] text-teal-600 dark:text-teal-400">{c.customerId}</p>
                  </td>
                  <td className="px-3.5 py-2.5 text-right font-mono font-bold">{formatCurrency(c.loanAmount, false)}</td>
                  <td className="px-3.5 py-2.5 font-semibold text-indigo-600 dark:text-indigo-400">{c.rateDisplay}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono">{formatCurrency(c.monthlyEmi)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono text-emerald-600 dark:text-emerald-400">{formatCurrency(c.totalAmountPaid, false)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono">
                    <span className="text-amber-600">{formatCurrency(c.totalPendingAmount, false)}</span>
                    {c.totalOverdueAmount > 0 && (
                      <span className="block text-[10px] text-rose-600 font-bold">OD: {formatCurrency(c.totalOverdueAmount, false)}</span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      c.paymentStatus === 'Paid' ? 'bg-emerald-50 text-emerald-700'
                      : c.paymentStatus === 'Overdue' ? 'bg-rose-50 text-rose-700'
                      : 'bg-amber-50 text-amber-700'
                    }`}>{c.paymentStatus}</span>
                    {c.pendingTermRevision?.status === 'Pending Customer Agreement' && (
                      <span className="block text-[9px] text-amber-600 font-bold mt-0.5">Awaiting Consent</span>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => openTermModal(c)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-teal-50 dark:hover:bg-teal-950/50 text-slate-700 dark:text-slate-200 font-bold inline-flex items-center space-x-1"
                    >
                      <Edit3 className="w-3 h-3" />
                      <span>Adjust Terms</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 5: AUDIT LOGS */}
      {subTab === 'audits' && (
        <div className="max-h-72 overflow-y-auto space-y-2">
          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">No loan or interest rate audit events recorded yet.</p>
          ) : auditLogs.map((log, i) => (
            <div key={log._id || i} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200/60 dark:border-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-mono font-bold text-teal-600 dark:text-teal-400">{log.action}</span>
                <span className="text-slate-500 ml-2">Target: <strong>{log.targetCustomerId || 'SYSTEM'}</strong> • By: <strong>{log.adminUser || 'Owner'}</strong></span>
                <p className="text-[11px] text-slate-500 mt-0.5 font-mono">{JSON.stringify(log.details || {})}</p>
              </div>
              <span className="text-[10px] text-slate-400 font-mono">{formatDate(log.timestamp || log.createdAt)}</span>
            </div>
          ))}
        </div>
      )}

      {/* TAB 6: INTERACTIVE CALCULATOR */}
      {subTab === 'calculator' && (
        <SmartEmiCalculatorPanel
          initialAnnualRate={Number(report?.settings?.defaultAnnualInterestRate ?? 12)}
          maxAnnualRate={Number(report?.settings?.maxAnnualInterestRate ?? 20)}
          lang={lang}
        />
      )}

      {/* REJECT UTR MODAL */}
      {rejectingUtr && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-slate-900/60 backdrop-blur-sm">
          <form onSubmit={handleConfirmRejectUtr} className="w-full max-w-md bg-white dark:bg-slate-950 rounded-3xl p-6 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4">
            <h4 className="font-bold text-base text-slate-800 dark:text-white">
              Reject Unverified UTR — {rejectingUtr.customerId}
            </h4>
            <p className="text-xs text-slate-500">
              EMI #{rejectingUtr.emiNumber} will remain unpaid, and customer will be notified to submit a verified transaction reference.
            </p>
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejecting UTR..."
              className="w-full p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs outline-none focus:border-rose-500"
            />
            <div className="flex space-x-2">
              <button type="button" onClick={() => setRejectingUtr(null)} className="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold">
                Cancel
              </button>
              <button type="submit" className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold">
                Confirm Reject UTR
              </button>
            </div>
          </form>
        </div>
      )}

      {/* AUTHORIZED LOAN TERM REVISION MODAL */}
      {termModalCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-slate-900/60 backdrop-blur-sm overflow-y-auto">
          <form onSubmit={handleSaveTermRevision} className="w-full max-w-lg bg-white dark:bg-slate-950 rounded-3xl p-6 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4 my-6">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-base text-slate-800 dark:text-white">
                Adjust Loan Terms — {termModalCustomer.fullName} ({termModalCustomer.customerId})
              </h4>
              <button type="button" onClick={() => setTermModalCustomer(null)}><X className="w-4 h-4 text-slate-400" /></button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-bold text-slate-500 mb-1">Loan Principal (₹)</label>
                <input type="number" required min="1" value={termLoanAmount} onChange={(e) => setTermLoanAmount(e.target.value)} className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-bold" />
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Down Payment (₹)</label>
                <input type="number" min="0" value={termDownPayment} onChange={(e) => setTermDownPayment(e.target.value)} className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-bold" />
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Annual Rate (0–20% p.a.)</label>
                <input type="number" step="0.1" required min="0" max="25" value={termRate} onChange={(e) => setTermRate(e.target.value)} className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-bold" />
              </div>
              <div>
                <label className="block font-bold text-slate-500 mb-1">Duration (Months)</label>
                <select value={termDuration} onChange={(e) => setTermDuration(e.target.value)} className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-bold">
                  {ALLOWED_EMI_DURATIONS.map((m) => <option key={m} value={m}>{m} Months</option>)}
                </select>
              </div>
            </div>
            {termPreview && (
              <div className={`p-3 rounded-xl text-xs border ${termPreview.valid ? 'bg-teal-50/70 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800' : 'bg-rose-50 border-rose-300 text-rose-700'}`}>
                {termPreview.valid ? (
                  <span>
                    New Monthly EMI: <strong>{formatCurrency(termPreview.monthlyEmi)}</strong> &bull;
                    Total Interest: <strong>{formatCurrency(termPreview.totalInterest)}</strong> &bull;
                    Total Repayment: <strong>{formatCurrency(termPreview.totalRepayment)}</strong>
                  </span>
                ) : termPreview.error}
              </div>
            )}
            <div className="text-xs">
              <label className="block font-bold text-slate-500 mb-1">Authorization Reason (Logged in Audit Trail) *</label>
              <input type="text" required minLength={5} value={termReason} onChange={(e) => setTermReason(e.target.value)} placeholder="e.g. Customer requested lower rate / tenure restructuring" className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800" />
            </div>
            <label className="flex items-start space-x-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={termAgreed} onChange={(e) => setTermAgreed(e.target.checked)} className="mt-0.5" />
              <span>
                Customer has already signed/confirmed agreement (Leave unchecked to send proposal to Customer Portal for customer consent first).
              </span>
            </label>
            {termAgreed && (
              <input
                type="text"
                value={termAgreementRef}
                onChange={(e) => setTermAgreementRef(e.target.value)}
                placeholder="Customer signed agreement reference / consent note"
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
              />
            )}
            <div className="flex space-x-2 pt-2">
              <button type="button" onClick={() => setTermModalCustomer(null)} className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold">
                Cancel
              </button>
              <button type="submit" disabled={savingTerms || (termPreview && !termPreview.valid)} className="flex-1 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold disabled:opacity-50">
                {savingTerms ? 'Saving...' : termAgreed ? 'Apply Agreed Terms' : 'Propose for Customer Consent'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
