import { db } from '../database/db.js';
import {
  ALLOWED_EMI_DURATIONS,
  MAX_ANNUAL_INTEREST_RATE,
  recalculateCustomerEmiStatus,
  toPaise,
  toRupees,
  validateAnnualInterestRate
} from './calculations.js';

export const EMI_CONFIG_KEY = 'emi_config';

export const DEFAULT_EMI_SETTINGS = {
  key: EMI_CONFIG_KEY,
  defaultAnnualInterestRate: 12,
  maxAnnualInterestRate: MAX_ANNUAL_INTEREST_RATE,
  allowedDurations: [...ALLOWED_EMI_DURATIONS],
  lateFeePercentPerDay: 1,
  gracePeriodDays: 0,
  autoRemindersEnabled: true,
  reminderDaysBeforeDue: [7, 3, 0],
  systemNote: 'Battery-free grid-tied rooftop solar financing (Strict max 20% p.a. cap)'
};

export async function getEmiSettings() {
  const existing = await db.findOne('settings', { key: EMI_CONFIG_KEY }).catch(() => null);
  const maxRate = Math.min(
    MAX_ANNUAL_INTEREST_RATE,
    Math.max(0, Number(existing?.maxAnnualInterestRate ?? DEFAULT_EMI_SETTINGS.maxAnnualInterestRate))
  );
  const defaultRate = Math.min(
    maxRate,
    Math.max(0, Number(existing?.defaultAnnualInterestRate ?? DEFAULT_EMI_SETTINGS.defaultAnnualInterestRate))
  );
  const allowedDurations = Array.isArray(existing?.allowedDurations) && existing.allowedDurations.length > 0
    ? existing.allowedDurations.filter((d) => ALLOWED_EMI_DURATIONS.includes(Number(d))).map(Number)
    : [...ALLOWED_EMI_DURATIONS];

  return {
    ...DEFAULT_EMI_SETTINGS,
    ...(existing || {}),
    defaultAnnualInterestRate: Math.round(defaultRate * 10000) / 10000,
    maxAnnualInterestRate: Math.round(maxRate * 10000) / 10000,
    hardCapAnnualInterestRate: MAX_ANNUAL_INTEREST_RATE,
    allowedDurations: allowedDurations.length > 0 ? allowedDurations : [...ALLOWED_EMI_DURATIONS],
    lateFeePercentPerDay: Number(existing?.lateFeePercentPerDay ?? 1),
    gracePeriodDays: Number(existing?.gracePeriodDays ?? 0),
    autoRemindersEnabled: existing?.autoRemindersEnabled !== false
  };
}

export async function saveEmiSettings(input, updatedBy = 'admin') {
  const requestedMax = input.maxAnnualInterestRate !== undefined
    ? validateAnnualInterestRate(input.maxAnnualInterestRate)
    : MAX_ANNUAL_INTEREST_RATE;

  const requestedDefault = validateAnnualInterestRate(input.defaultAnnualInterestRate);
  if (requestedDefault > requestedMax) {
    throw new Error(`Default annual interest rate (${requestedDefault}%) cannot exceed configured maximum (${requestedMax}%)`);
  }

  const normalizedDurations = Array.isArray(input.allowedDurations) && input.allowedDurations.length > 0
    ? Array.from(new Set(input.allowedDurations.map(Number).filter((d) => ALLOWED_EMI_DURATIONS.includes(d)))).sort((a, b) => a - b)
    : [...ALLOWED_EMI_DURATIONS];

  const payload = {
    key: EMI_CONFIG_KEY,
    defaultAnnualInterestRate: requestedDefault,
    maxAnnualInterestRate: requestedMax,
    allowedDurations: normalizedDurations.length > 0 ? normalizedDurations : [...ALLOWED_EMI_DURATIONS],
    lateFeePercentPerDay: Math.min(5, Math.max(0, Number(input.lateFeePercentPerDay ?? 1))),
    gracePeriodDays: Math.min(15, Math.max(0, Math.trunc(Number(input.gracePeriodDays ?? 0)))),
    autoRemindersEnabled: input.autoRemindersEnabled !== false,
    reminderDaysBeforeDue: [7, 3, 0],
    updatedBy,
    updatedAt: new Date().toISOString()
  };

  const existing = await db.findOne('settings', { key: EMI_CONFIG_KEY }).catch(() => null);
  if (existing?._id) {
    await db.updateOne('settings', { _id: existing._id }, payload);
  } else {
    await db.create('settings', payload);
  }

  return getEmiSettings();
}

export function resolveAnnualInterestInfo(customer) {
  const raw = Number(customer?.interestRate ?? 0);
  if (customer?.interestRateType === 'annual') {
    return {
      rateType: 'annual',
      displayRate: raw,
      displayLabel: `${raw}% p.a.`,
      annualRate: raw,
      monthlyRatePct: Math.round((raw / 12) * 10000) / 10000
    };
  }
  const annualEquiv = customer?.annualInterestRate !== undefined
    ? Number(customer.annualInterestRate)
    : Math.round(raw * 12 * 100) / 100;
  return {
    rateType: 'monthly',
    displayRate: raw,
    displayLabel: `${raw}% / mo (~${annualEquiv}% p.a.)`,
    annualRate: annualEquiv,
    monthlyRatePct: raw
  };
}

export function computeCustomerLoanSnapshot(customer, asOfDate = new Date()) {
  const live = recalculateCustomerEmiStatus(customer, asOfDate);
  const schedule = Array.isArray(live.emiSchedule) ? live.emiSchedule : [];
  const rateInfo = resolveAnnualInterestInfo(live);

  let expectedTotalPaise = 0;
  let paidTotalPaise = 0;
  let pendingAmountPaise = 0;
  let overdueAmountPaise = 0;
  let totalInterestExpectedPaise = 0;
  let realizedInterestPaise = 0;
  let remainingPrincipalPaise = 0;
  let paidCount = 0;
  let pendingCount = 0;
  let overdueCount = 0;
  let partiallyPaidCount = 0;
  let nextUnpaidEmi = null;

  for (const emi of schedule) {
    const emiPaise = toPaise(emi.emiAmount || 0);
    const interestPaise = toPaise(emi.interestPaid || 0);
    const principalPartPaise = toPaise(emi.principalPaid || 0);
    const paidPaise = toPaise(emi.paidAmount || 0);
    const lateFeePaise = toPaise(emi.lateFee || 0);

    expectedTotalPaise += emiPaise;
    totalInterestExpectedPaise += interestPaise;

    if (emi.status === 'Paid') {
      paidCount++;
      paidTotalPaise += paidPaise > 0 ? paidPaise : emiPaise + lateFeePaise;
      realizedInterestPaise += interestPaise;
    } else {
      const remainingOnEmiPaise = Math.max(0, (emiPaise - paidPaise) + lateFeePaise);
      if (paidPaise > 0 && emi.status !== 'Overdue') {
        partiallyPaidCount++;
      } else if (emi.status === 'Partially Paid') {
        partiallyPaidCount++;
      }
      if (emi.status === 'Overdue') {
        overdueCount++;
        overdueAmountPaise += remainingOnEmiPaise;
      } else {
        pendingCount++;
        pendingAmountPaise += remainingOnEmiPaise;
      }
      paidTotalPaise += paidPaise;
      remainingPrincipalPaise += principalPartPaise;
      if (!nextUnpaidEmi) {
        nextUnpaidEmi = emi;
      }
    }
  }

  const hasPendingUtr = Boolean(
    live.submittedUtr &&
    live.utrStatus !== 'Rejected' &&
    Number(live.requestingEmi) > 0
  );

  return {
    customerId: live.customerId,
    fullName: live.fullName,
    mobileNumber: live.mobileNumber,
    email: live.email || null,
    district: live.district || '',
    solarCapacity: Number(live.solarCapacity || 0),
    solarCost: Number(live.solarCost || 0),
    downPayment: Number(live.downPayment || 0),
    loanAmount: Number(live.loanAmount || 0),
    monthlyEmi: Number(live.monthlyEmi || schedule[0]?.emiAmount || 0),
    emiDuration: Number(live.emiDuration || schedule.length || 0),
    loanStatus: live.loanStatus || 'Active',
    paymentStatus: live.paymentStatus || 'Pending',
    rateInfo,
    paidCount,
    pendingCount,
    overdueCount,
    partiallyPaidCount,
    totalExpectedRepayment: toRupees(expectedTotalPaise),
    totalAmountPaid: toRupees(paidTotalPaise),
    totalPendingAmount: toRupees(pendingAmountPaise),
    totalOverdueAmount: toRupees(overdueAmountPaise),
    remainingBalance: toRupees(pendingAmountPaise + overdueAmountPaise),
    remainingPrincipal: toRupees(remainingPrincipalPaise),
    totalInterestExpected: toRupees(totalInterestExpectedPaise),
    realizedInterest: toRupees(realizedInterestPaise),
    latePaymentCharges: Number(live.latePaymentCharges || 0),
    nextDueDate: nextUnpaidEmi?.dueDate || null,
    nextEmiNumber: nextUnpaidEmi?.emiNumber || null,
    nextEmiAmount: nextUnpaidEmi ? Number(nextUnpaidEmi.totalOutstanding ?? nextUnpaidEmi.emiAmount ?? 0) : 0,
    hasPendingUtr,
    submittedUtr: live.submittedUtr || null,
    submittedUtrAt: live.submittedUtrAt || null,
    submittedPaymentApp: live.submittedPaymentApp || null,
    submittedPaymentReference: live.submittedPaymentReference || null,
    requestingEmi: live.requestingEmi || null,
    utrStatus: live.utrStatus || null,
    pendingTermRevision: live.pendingTermRevision || null,
    assignedWorkerId: live.assignedWorkerId || null,
    assignedWorkerName: live.assignedWorkerName || null,
    liveCustomer: live
  };
}

export async function isDuplicateUtr(utrNumber, excludeCustomerId = null, excludeEmiNumber = null) {
  const cleanUtr = String(utrNumber || '').trim().toUpperCase();
  if (!cleanUtr) return { duplicate: false };

  const [allPayments, allCustomers] = await Promise.all([
    db.find('payments'),
    db.find('customers')
  ]);

  const matchedPayment = allPayments.find((p) => {
    const pUtr = String(p.utrNumber || '').trim().toUpperCase();
    if (!pUtr || pUtr !== cleanUtr) return false;
    if (
      excludeCustomerId &&
      p.customerId === excludeCustomerId &&
      excludeEmiNumber !== null &&
      Number(p.emiNumber) === Number(excludeEmiNumber)
    ) {
      return false;
    }
    return true;
  });

  if (matchedPayment) {
    return {
      duplicate: true,
      source: 'payments',
      customerId: matchedPayment.customerId,
      emiNumber: matchedPayment.emiNumber,
      receiptId: matchedPayment.receiptId
    };
  }

  for (const c of allCustomers) {
    if (
      c.submittedUtr &&
      c.utrStatus !== 'Rejected' &&
      String(c.submittedUtr).trim().toUpperCase() === cleanUtr
    ) {
      const sameCustomerSameEmi =
        excludeCustomerId &&
        c.customerId === excludeCustomerId &&
        excludeEmiNumber !== null &&
        Number(c.requestingEmi) === Number(excludeEmiNumber);
      if (!sameCustomerSameEmi) {
        return {
          duplicate: true,
          source: 'pending_verification',
          customerId: c.customerId,
          emiNumber: c.requestingEmi
        };
      }
    }
    for (const e of c.emiSchedule || []) {
      const eUtr = String(e.utrNumber || '').trim().toUpperCase();
      if (eUtr && eUtr === cleanUtr) {
        if (
          !(
            excludeCustomerId &&
            c.customerId === excludeCustomerId &&
            excludeEmiNumber !== null &&
            Number(e.emiNumber) === Number(excludeEmiNumber)
          )
        ) {
          return {
            duplicate: true,
            source: 'emi_schedule',
            customerId: c.customerId,
            emiNumber: e.emiNumber
          };
        }
      }
    }
  }

  return { duplicate: false };
}

export function renderDownloadableReceiptHtml({ payment, customer }) {
  const esc = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const paidAmt = Number(payment.paidAmount || 0);
  const baseEmi = Number(payment.baseEmiAmount || paidAmt);
  const lateFee = Number(payment.lateFeePaid || 0);
  const principal = Number(payment.principalPaid || 0);
  const interest = Number(payment.interestPaid || 0);
  const receiptId = payment.receiptId || `REC-${payment.emiNumber || 'EMI'}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MRS SOLAR Payment Receipt - ${esc(receiptId)}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background: #f8fafc; color: #0f172a; margin: 0; padding: 24px; }
    .card { max-width: 720px; margin: 0 auto; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 16px; padding: 28px; box-shadow: 0 8px 24px rgba(15,23,42,0.06); }
    .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 20px; }
    .brand { font-size: 20px; font-weight: 800; color: #0d9488; letter-spacing: 0.4px; }
    .sub { font-size: 12px; color: #64748b; margin-top: 4px; }
    .badge { display: inline-block; background: #dcfce7; color: #166534; font-size: 11px; font-weight: 700; padding: 5px 10px; border-radius: 999px; border: 1px solid #86efac; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; font-size: 13px; margin-bottom: 20px; }
    .label { font-size: 11px; font-weight: 700; color: #64748b; text-transform: uppercase; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
    th { background: #f1f5f9; color: #475569; font-size: 11px; text-transform: uppercase; }
    .total { margin-top: 18px; padding: 14px 16px; background: #0f172a; color: #ffffff; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; }
    .footer { margin-top: 20px; font-size: 11px; color: #64748b; display: flex; justify-content: space-between; }
    @media print { body { background: #fff; padding: 0; } .card { border: none; box-shadow: none; } }
  </style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div>
        <div class="brand">MRS SOLAR &bull; Smart Loan Ledger</div>
        <div class="sub">Battery-Free Grid-Tied Rooftop Solar Financing Receipt</div>
      </div>
      <div style="text-align:right">
        <span class="badge">${esc(payment.status || 'Paid & Verified')}</span>
        <div style="font-family:monospace;font-weight:700;font-size:13px;margin-top:6px">${esc(receiptId)}</div>
      </div>
    </div>
    <div class="grid">
      <div>
        <div class="label">Customer Details</div>
        <div style="font-weight:700;margin-top:4px">${esc(customer?.fullName || payment.customerName)}</div>
        <div>Customer ID: <strong>${esc(customer?.customerId || payment.customerId)}</strong></div>
        ${customer?.mobileNumber ? `<div>Phone: ${esc(customer.mobileNumber)}</div>` : ''}
      </div>
      <div style="text-align:right">
        <div class="label">Payment Metadata</div>
        <div style="margin-top:4px">Installment: <strong>EMI #${esc(payment.emiNumber)}</strong></div>
        <div>Payment Date: <strong>${esc(payment.paymentDate || '-')}</strong></div>
        ${payment.utrNumber ? `<div>UTR / Ref: <strong style="font-family:monospace">${esc(payment.utrNumber)}</strong></div>` : ''}
        ${payment.paymentReference ? `<div>Ref Code: <strong style="font-family:monospace">${esc(payment.paymentReference)}</strong></div>` : ''}
      </div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Description</th>
          <th style="text-align:right">Amount (INR)</th>
        </tr>
      </thead>
      <tbody>
        <tr><td>Principal Component</td><td style="text-align:right">&#8377;${principal.toLocaleString('en-IN')}</td></tr>
        <tr><td>Interest Component</td><td style="text-align:right">&#8377;${interest.toLocaleString('en-IN')}</td></tr>
        <tr><td>Base EMI Installment</td><td style="text-align:right">&#8377;${baseEmi.toLocaleString('en-IN')}</td></tr>
        <tr><td>Late Payment Penalty</td><td style="text-align:right">&#8377;${lateFee.toLocaleString('en-IN')}</td></tr>
      </tbody>
    </table>
    <div class="total">
      <div>
        <div style="font-size:11px;text-transform:uppercase;color:#94a3b8">Total Verified Payment</div>
        <div style="font-size:12px;color:#cbd5e1">${esc(payment.remarks || 'Verified solar loan installment payment')}</div>
      </div>
      <div style="font-size:24px;font-weight:800">&#8377;${paidAmt.toLocaleString('en-IN')}</div>
    </div>
    <div class="footer">
      <span>Generated by MRS SOLAR Finance System</span>
      <span>Verified Authorized Electronic Receipt</span>
    </div>
  </div>
</body>
</html>`;
}
