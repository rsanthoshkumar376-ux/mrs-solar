import React, { useMemo, useState, useEffect } from 'react';
import {
  Calculator, ShieldCheck, AlertTriangle, CheckCircle2,
  Calendar, Percent, Landmark, FileSpreadsheet, ArrowRight, Sun
} from 'lucide-react';
import { formatCurrency } from '../utils/format.js';
import {
  ALLOWED_EMI_DURATIONS,
  MAX_ANNUAL_INTEREST_RATE,
  calculateReducingBalanceEmi
} from '../utils/emiCalculator.js';

export default function SmartEmiCalculatorPanel({
  initialSolarCost = 120000,
  initialDownPayment = 20000,
  initialAnnualRate = 12,
  maxAnnualRate = MAX_ANNUAL_INTEREST_RATE,
  initialDuration = 24,
  allowLoanApplication = false,
  onSubmitLoanApplication = null,
  submittingApplication = false,
  lang = 'en',
  compact = false
}) {
  const isTa = lang === 'ta';
  const effectiveMax = Math.min(MAX_ANNUAL_INTEREST_RATE, Math.max(0, Number(maxAnnualRate) || MAX_ANNUAL_INTEREST_RATE));

  const [solarCost, setSolarCost] = useState(String(initialSolarCost));
  const [downPayment, setDownPayment] = useState(String(initialDownPayment));
  const [manualLoanOverride, setManualLoanOverride] = useState('');
  const [annualRateInput, setAnnualRateInput] = useState(String(Math.min(effectiveMax, Number(initialAnnualRate) || 0)));
  const [durationMonths, setDurationMonths] = useState(
    ALLOWED_EMI_DURATIONS.includes(Number(initialDuration)) ? Number(initialDuration) : 24
  );
  const [showFullSchedule, setShowFullSchedule] = useState(false);
  const [customerAgreed, setCustomerAgreed] = useState(false);
  const [remarks, setRemarks] = useState('');

  useEffect(() => {
    setAnnualRateInput((prev) => {
      const n = Number(prev);
      if (Number.isFinite(n) && n > effectiveMax) return String(effectiveMax);
      return prev;
    });
  }, [effectiveMax]);

  const numericCost = Math.max(0, Number(solarCost) || 0);
  const numericDown = Math.max(0, Number(downPayment) || 0);
  const computedPrincipal = manualLoanOverride !== ''
    ? Math.max(0, Number(manualLoanOverride) || 0)
    : Math.max(0, numericCost - numericDown);

  const numericRate = Number(annualRateInput);
  const rateOverLimit = annualRateInput !== '' && (!Number.isFinite(numericRate) || numericRate > effectiveMax || numericRate < 0);
  const downExceedsCost = manualLoanOverride === '' && numericCost > 0 && numericDown >= numericCost;

  const calculation = useMemo(() => {
    return calculateReducingBalanceEmi({
      solarCost: numericCost,
      downPayment: numericDown,
      loanAmount: computedPrincipal,
      annualInterestRate: Number.isFinite(numericRate) ? numericRate : -1,
      durationMonths
    });
  }, [numericCost, numericDown, computedPrincipal, numericRate, durationMonths]);

  const loadReferenceExample = () => {
    setSolarCost('100000');
    setDownPayment('0');
    setManualLoanOverride('100000');
    setAnnualRateInput('20');
    setDurationMonths(24);
    setShowFullSchedule(true);
    setCustomerAgreed(false);
  };

  const handleCostChange = (v) => {
    setSolarCost(v);
    setManualLoanOverride('');
  };

  const handleDownChange = (v) => {
    setDownPayment(v);
    setManualLoanOverride('');
  };

  const handleApply = async (e) => {
    e.preventDefault();
    if (!onSubmitLoanApplication || rateOverLimit || !calculation.valid || calculation.principal <= 0 || !customerAgreed) {
      return;
    }
    await onSubmitLoanApplication({
      solarCost: numericCost || calculation.principal,
      downPayment: manualLoanOverride !== '' ? Math.max(0, (numericCost || calculation.principal) - calculation.principal) : numericDown,
      loanAmount: calculation.principal,
      annualInterestRate: calculation.annualInterestRate,
      emiDuration: calculation.durationMonths,
      customerAgreed: true,
      remarks: remarks.trim()
    });
    setCustomerAgreed(false);
    setRemarks('');
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-6 shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 rounded-2xl bg-teal-50 dark:bg-teal-950/50 text-teal-600 dark:text-teal-400">
            <Calculator className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-black text-base sm:text-lg text-slate-800 dark:text-white">
                {isTa ? 'ஸ்மார்ட் EMI & சூரிய கடன் கணிப்பான்' : 'Smart EMI & Solar Loan Calculator'}
              </h3>
              <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 flex items-center space-x-1">
                <Sun className="w-3 h-3" />
                <span>{isTa ? 'பேட்டரி இல்லாத ஆன்-கிரிட் சோலார்' : 'Battery-Free Grid-Tied Solar'}</span>
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isTa
                ? `குறைப்பு இருப்பு (Reducing Balance) முறை • அதிகபட்ச வட்டி: ஆண்டிற்கு ${effectiveMax}%`
                : `Reducing-balance EMI engine • Strict maximum cap: ${effectiveMax}% p.a. (Supports 0% interest)`}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadReferenceExample}
          className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-xs font-bold hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors self-start sm:self-auto"
        >
          ₹1,00,000 @ 20% / 24m Example
        </button>
      </div>

      {/* Inputs + Live Breakdown */}
      <div className={`grid grid-cols-1 ${compact ? '' : 'lg:grid-cols-12'} gap-5`}>
        {/* Left Inputs */}
        <div className={`${compact ? '' : 'lg:col-span-5'} space-y-4`}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                {isTa ? 'சோலார் நிறுவல் செலவு (₹)' : 'Solar Installation Cost (₹)'}
              </label>
              <input
                type="number"
                min="0"
                step="1000"
                aria-label="Solar Installation Cost"
                value={solarCost}
                onChange={(e) => handleCostChange(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-white outline-none focus:border-teal-500"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                {isTa ? 'முன்பணம் (₹)' : 'Down Payment (₹)'}
              </label>
              <input
                type="number"
                min="0"
                step="1000"
                aria-label="Customer Down Payment"
                value={downPayment}
                onChange={(e) => handleDownChange(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-white outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <div className="text-xs">
            <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
              {isTa ? 'நிகர கடன் தொகை (₹ Principal)' : 'Net Loan Principal Amount (₹)'}
            </label>
            <input
              type="number"
              min="0"
              step="1000"
              aria-label="Loan Amount"
              value={manualLoanOverride !== '' ? manualLoanOverride : String(computedPrincipal)}
              onChange={(e) => setManualLoanOverride(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-bold text-teal-600 dark:text-teal-400 outline-none focus:border-teal-500"
            />
            {downExceedsCost && (
              <p className="text-[11px] text-rose-500 mt-1 font-semibold">
                Down payment cannot equal or exceed total installation cost.
              </p>
            )}
          </div>

          {/* Annual Interest Rate (0% - 20% strict cap) */}
          <div className="text-xs space-y-2">
            <div className="flex items-center justify-between">
              <label className="font-bold text-slate-600 dark:text-slate-300 flex items-center space-x-1">
                <Percent className="w-3.5 h-3.5 text-teal-600" />
                <span>{isTa ? 'ஆண்டு வட்டி விகிதம் (% p.a.)' : 'Annual Interest Rate (% p.a.)'}</span>
              </label>
              <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                Max Allowed: {effectiveMax}% p.a.
              </span>
            </div>

            <div className="flex items-center space-x-3">
              <input
                type="range"
                min="0"
                max={effectiveMax}
                step="0.25"
                value={Math.min(effectiveMax, Math.max(0, Number.isFinite(numericRate) ? numericRate : 0))}
                onChange={(e) => setAnnualRateInput(e.target.value)}
                className="flex-1 accent-teal-600 cursor-pointer"
              />
              <input
                type="number"
                min="0"
                max="30"
                step="0.01"
                aria-label="Annual Interest Rate"
                value={annualRateInput}
                onChange={(e) => setAnnualRateInput(e.target.value)}
                className={`w-24 px-3 py-2 rounded-xl border font-black text-center outline-none ${
                  rateOverLimit
                    ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-500 text-rose-600 dark:text-rose-400'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-800 dark:text-white focus:border-teal-500'
                }`}
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[0, 5, 10, 15, 20].filter((r) => r <= effectiveMax).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setAnnualRateInput(String(r))}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                    Number(annualRateInput) === r
                      ? 'bg-teal-600 text-white border-teal-600'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {r}%
                </button>
              ))}
            </div>

            {rateOverLimit && (
              <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-300 text-[11px] font-bold flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Interest rate cannot exceed {effectiveMax}% per annum (maximum permitted limit).</span>
              </div>
            )}
          </div>

          {/* Duration Selector */}
          <div className="text-xs space-y-1.5">
            <label className="block font-bold text-slate-600 dark:text-slate-300 flex items-center space-x-1">
              <Calendar className="w-3.5 h-3.5 text-teal-600" />
              <span>{isTa ? 'கடன் காலம் (மாதங்கள்)' : 'Loan Duration (Months)'}</span>
            </label>
            <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5">
              {ALLOWED_EMI_DURATIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDurationMonths(m)}
                  className={`py-2 rounded-xl text-xs font-extrabold border transition-all ${
                    durationMonths === m
                      ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-teal-400'
                  }`}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Breakdown Card */}
        <div className={`${compact ? '' : 'lg:col-span-7'} flex flex-col justify-between space-y-4`}>
          <div className="p-5 rounded-2xl bg-gradient-to-br from-slate-900 via-slate-900 to-teal-950 text-white space-y-4 border border-slate-800 shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-teal-300 font-bold">
                  {isTa ? 'மாதாந்திர EMI தொகை' : 'Estimated Monthly EMI'}
                </p>
                <p className="text-3xl sm:text-4xl font-black text-white mt-0.5 font-mono">
                  {formatCurrency(calculation.monthlyEmi)}
                </p>
              </div>
              <div className="text-right">
                <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{calculation.valid ? `${calculation.annualInterestRate}% p.a. (${calculation.monthlyRatePct}%/mo)` : 'Rate Limit Exceeded'}</span>
                </span>
                <p className="text-[11px] text-slate-400 mt-1">
                  {durationMonths} monthly installments
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-3 border-t border-slate-800 text-xs">
              <div className="p-2.5 rounded-xl bg-white/5 border border-white/10">
                <span className="text-[10px] uppercase text-slate-400 block">Principal Loan</span>
                <span className="text-sm font-black text-white font-mono">{formatCurrency(calculation.principal)}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5 border border-white/10">
                <span className="text-[10px] uppercase text-amber-300 block">Total Interest</span>
                <span className="text-sm font-black text-amber-300 font-mono">{formatCurrency(calculation.totalInterest)}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5 border border-white/10">
                <span className="text-[10px] uppercase text-teal-300 block">Total Repayment</span>
                <span className="text-sm font-black text-teal-300 font-mono">{formatCurrency(calculation.totalRepayment)}</span>
              </div>
              <div className="p-2.5 rounded-xl bg-white/5 border border-white/10">
                <span className="text-[10px] uppercase text-slate-400 block">Opening Balance</span>
                <span className="text-sm font-black text-slate-200 font-mono">{formatCurrency(calculation.remainingBalance)}</span>
              </div>
            </div>

            {/* Principal vs Interest Ratio Bar */}
            {calculation.totalRepayment > 0 && (
              <div className="space-y-1">
                <div className="h-2.5 rounded-full overflow-hidden bg-slate-800 flex">
                  <div
                    className="bg-teal-400 h-full transition-all"
                    style={{ width: `${Math.round((calculation.principal / calculation.totalRepayment) * 100)}%` }}
                  />
                  <div
                    className="bg-amber-400 h-full transition-all"
                    style={{ width: `${Math.round((calculation.totalInterest / calculation.totalRepayment) * 100)}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] text-slate-400 font-semibold">
                  <span>Principal: {Math.round((calculation.principal / calculation.totalRepayment) * 100)}%</span>
                  <span>Interest: {Math.round((calculation.totalInterest / calculation.totalRepayment) * 100)}%</span>
                </div>
              </div>
            )}
          </div>

          {/* Schedule Toggle + Transparent Disclosure Agreement */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowFullSchedule((s) => !s)}
              disabled={!calculation.schedule.length}
              className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center space-x-1.5 transition-colors disabled:opacity-50"
            >
              <FileSpreadsheet className="w-4 h-4 text-teal-600" />
              <span>{showFullSchedule ? 'Hide Month-by-Month Schedule' : `View Full ${durationMonths}-Month Schedule`}</span>
            </button>
            <span className="text-[11px] text-slate-500">
              {Number(annualRateInput) === 0 ? '0% No-Cost EMI: EMI = Principal / Months' : 'Formula: P × r × (1+r)^n / ((1+r)^n - 1)'}
            </span>
          </div>

          {allowLoanApplication && calculation.valid && calculation.principal > 0 && !downExceedsCost && (
            <form onSubmit={handleApply} className="p-4 rounded-2xl bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/60 space-y-3">
              <div className="flex items-center space-x-2 text-xs font-bold text-teal-800 dark:text-teal-300">
                <Landmark className="w-4 h-4" />
                <span>Apply for Solar Loan with Transparent Pre-Acceptance Disclosure</span>
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Principal: <strong>{formatCurrency(calculation.principal)}</strong> &bull;
                Interest Rate: <strong>{calculation.annualInterestRate}% p.a.</strong> &bull;
                Total Interest: <strong>{formatCurrency(calculation.totalInterest)}</strong> &bull;
                Total Repayment: <strong>{formatCurrency(calculation.totalRepayment)}</strong> ({durationMonths} EMIs of <strong>{formatCurrency(calculation.monthlyEmi)}</strong>/mo).
              </p>
              <input
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Optional note (e.g. Rooftop upgrade / preferred billing date)"
                className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-teal-200 dark:border-slate-700 text-xs outline-none focus:border-teal-500"
              />
              <label className="flex items-start space-x-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={customerAgreed}
                  onChange={(e) => setCustomerAgreed(e.target.checked)}
                  className="mt-0.5 rounded text-teal-600 focus:ring-teal-500"
                />
                <span>
                  I have reviewed the annual interest rate ({calculation.annualInterestRate}% p.a.), principal, total interest, and total repayment, and agree to apply for Owner approval.
                </span>
              </label>
              <button
                type="submit"
                disabled={!customerAgreed || submittingApplication || rateOverLimit}
                className="w-full py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white font-bold text-xs flex items-center justify-center space-x-2 transition-colors shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{submittingApplication ? 'Submitting Loan Application...' : 'Agree & Submit Solar Loan Application'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Full Month-by-Month Schedule Table */}
      {showFullSchedule && calculation.schedule.length > 0 && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden animate-fade-in">
          <div className="bg-slate-50 dark:bg-slate-950 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs font-bold text-slate-700 dark:text-slate-200">
            <span>Complete Repayment Schedule ({calculation.durationMonths} Months @ {calculation.annualInterestRate}% p.a.)</span>
            <span className="font-mono text-teal-600 dark:text-teal-400">
              Total Interest: {formatCurrency(calculation.totalInterest)}
            </span>
          </div>
          <div className="max-h-72 overflow-y-auto overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-900 text-slate-500 dark:text-slate-400 sticky top-0 text-[11px] uppercase">
                <tr>
                  <th className="px-3 py-2">Month</th>
                  <th className="px-3 py-2">Due Date</th>
                  <th className="px-3 py-2 text-right">EMI</th>
                  <th className="px-3 py-2 text-right">Principal</th>
                  <th className="px-3 py-2 text-right">Interest</th>
                  <th className="px-3 py-2 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {calculation.schedule.map((row) => (
                  <tr key={row.emiNumber} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2 font-bold text-slate-700 dark:text-slate-200">#{row.emiNumber}</td>
                    <td className="px-3 py-2 text-slate-500 font-mono">{row.dueDate}</td>
                    <td className="px-3 py-2 text-right font-bold text-slate-800 dark:text-white font-mono">{formatCurrency(row.emiAmount)}</td>
                    <td className="px-3 py-2 text-right text-teal-600 dark:text-teal-400 font-mono">{formatCurrency(row.principalPaid)}</td>
                    <td className="px-3 py-2 text-right text-amber-600 dark:text-amber-400 font-mono">{formatCurrency(row.interestPaid)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-slate-700 dark:text-slate-300 font-mono">{formatCurrency(row.remainingBalance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
