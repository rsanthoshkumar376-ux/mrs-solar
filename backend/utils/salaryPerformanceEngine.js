import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { db } from '../database/db.js';
import { sendEmail } from './email.js';
import { getISTDateString } from './scheduler.js';
import {
  decryptUpiVpa,
  getCompanyPayoutBalance,
  getPayoutProviderConfig,
  initiateUpiPayout,
  maskUpiVpa,
  sanitizePayoutConfigForFrontend
} from './payoutProvider.js';

const inFlightBatchPayments = new Map();

export const DEFAULT_WORKER_CONFIG = {
  structureId: 'STR-WORKER-DEFAULT',
  scope: 'role_default',
  role: 'worker',
  employeeId: null,
  month: null,
  baseMonthlySalary: 15000,
  minimumLegalWage: 15000,
  defaultMonthlyPanelTarget: 7,
  incentivePerExtraPanel: 500,
  milestoneBonusAt100Pct: 1000,
  managerTeamTargetMultiplier: 7,
  managerResponsibilityWeightPct: 20
};

export const DEFAULT_MANAGER_CONFIG = {
  structureId: 'STR-MANAGER-DEFAULT',
  scope: 'role_default',
  role: 'manager',
  employeeId: null,
  month: null,
  baseMonthlySalary: 40000,
  minimumLegalWage: 15000,
  defaultMonthlyPanelTarget: 7,
  incentivePerExtraPanel: 250,
  milestoneBonusAt100Pct: 2500,
  managerTeamTargetMultiplier: 7,
  managerResponsibilityWeightPct: 20
};

export function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function getCurrentISTMonth() {
  return getISTDateString(new Date()).slice(0, 7);
}

export function normalizeEmployeeRole(role) {
  const r = String(role || 'worker').trim().toLowerCase();
  if (r === 'manager' || r === 'supervisor') return 'manager';
  if (r === 'admin') return 'admin';
  return 'worker';
}

export function isEmployeeActive(emp) {
  if (!emp) return false;
  const s = String(emp.status || 'active').trim().toLowerCase();
  return !['inactive', 'terminated', 'suspended', 'disabled'].includes(s);
}

/**
 * Deduplicates employees array by `employeeId`, preferring active and newest-updated records
 * so legacy seed duplicates never produce double target/payroll calculations or duplicate payouts.
 */
export function deduplicateEmployees(employees = []) {
  const byId = new Map();
  for (const emp of employees || []) {
    if (!emp?.employeeId) continue;
    const prev = byId.get(emp.employeeId);
    if (!prev) {
      byId.set(emp.employeeId, emp);
      continue;
    }
    const prevActive = isEmployeeActive(prev);
    const currActive = isEmployeeActive(emp);
    if (currActive && !prevActive) {
      byId.set(emp.employeeId, emp);
    } else if (currActive === prevActive) {
      const prevTs = Date.parse(prev.updatedAt || prev.createdAt || 0) || 0;
      const currTs = Date.parse(emp.updatedAt || emp.createdAt || 0) || 0;
      if (currTs >= prevTs) byId.set(emp.employeeId, emp);
    }
  }
  return Array.from(byId.values());
}

export function getDaysInMonth(monthStr) {
  const [y, m] = String(monthStr || getCurrentISTMonth()).split('-').map(Number);
  if (!y || !m) return 30;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function parseMonthBounds(monthStr) {
  const daysInMonth = getDaysInMonth(monthStr);
  const startDate = `${monthStr}-01`;
  const endDate = `${monthStr}-${String(daysInMonth).padStart(2, '0')}`;
  return { startDate, endDate, daysInMonth };
}

export function countOverlappingLeaveDays(leave, monthStart, monthEnd) {
  if (!leave || String(leave.status || '').toLowerCase() !== 'approved') return 0;
  const lStart = String(leave.startDate || '').slice(0, 10);
  const lEnd = String(leave.endDate || leave.startDate || '').slice(0, 10);
  if (!lStart || !lEnd || lEnd < monthStart || lStart > monthEnd) return 0;

  const effStart = lStart > monthStart ? lStart : monthStart;
  const effEnd = lEnd < monthEnd ? lEnd : monthEnd;
  const sTime = Date.parse(`${effStart}T00:00:00Z`);
  const eTime = Date.parse(`${effEnd}T00:00:00Z`);
  if (!Number.isFinite(sTime) || !Number.isFinite(eTime) || eTime < sTime) return 0;
  return Math.floor((eTime - sTime) / 86400000) + 1;
}

/**
 * Ensures Owner-configurable default salary & target structures exist in DB without overwriting edits.
 */
export async function ensureDefaultSalaryStructures() {
  const existing = await db.find('salary_structures');
  const list = Array.isArray(existing) ? existing : [];
  const hasWorker = list.some((s) => !s.employeeId && !s.month && normalizeEmployeeRole(s.role) === 'worker');
  const hasManager = list.some((s) => !s.employeeId && !s.month && normalizeEmployeeRole(s.role) === 'manager');

  const nowIso = new Date().toISOString();
  if (!hasWorker) {
    await db.create('salary_structures', {
      ...DEFAULT_WORKER_CONFIG,
      notes: 'Default Worker structure: ₹15,000 fixed salary & 7 verified panels/month target',
      updatedBy: 'SYSTEM_DEFAULT',
      createdAt: nowIso,
      updatedAt: nowIso
    });
  }
  if (!hasManager) {
    await db.create('salary_structures', {
      ...DEFAULT_MANAGER_CONFIG,
      notes: 'Default Manager structure: ₹40,000 fixed salary & 7 × active assigned workers team target',
      updatedBy: 'SYSTEM_DEFAULT',
      createdAt: nowIso,
      updatedAt: nowIso
    });
  }
  return await db.find('salary_structures');
}

/**
 * Resolves effective salary & target structure with explicit override precedence:
 * 1) employeeId + month, 2) employeeId (global), 3) role + month, 4) role (global), 5) built-in default.
 */
export function resolveSalaryStructure(employee, month, structures = []) {
  const empId = employee?.employeeId || null;
  const normRole = normalizeEmployeeRole(employee?.role);
  const fallback = normRole === 'manager' ? DEFAULT_MANAGER_CONFIG : DEFAULT_WORKER_CONFIG;
  const list = Array.isArray(structures) ? structures : [];

  const empMonthMatch = empId && month ? list.find((s) => s.employeeId === empId && s.month === month) : null;
  const empGlobalMatch = empId ? list.find((s) => s.employeeId === empId && !s.month) : null;
  const roleMonthMatch = month
    ? list.find((s) => !s.employeeId && s.month === month && normalizeEmployeeRole(s.role) === normRole)
    : null;
  const roleGlobalMatch = list.find((s) => !s.employeeId && !s.month && normalizeEmployeeRole(s.role) === normRole);

  const chosen = empMonthMatch || empGlobalMatch || roleMonthMatch || roleGlobalMatch || fallback;

  return {
    structureId: chosen.structureId || fallback.structureId,
    scope: empMonthMatch || empGlobalMatch ? 'individual' : 'role_default',
    role: normRole,
    employeeId: chosen.employeeId || null,
    month: chosen.month || null,
    baseMonthlySalary: Number(chosen.baseMonthlySalary ?? fallback.baseMonthlySalary),
    minimumLegalWage: Number(chosen.minimumLegalWage ?? fallback.minimumLegalWage),
    defaultMonthlyPanelTarget: Number(chosen.defaultMonthlyPanelTarget ?? fallback.defaultMonthlyPanelTarget),
    incentivePerExtraPanel: Number(chosen.incentivePerExtraPanel ?? fallback.incentivePerExtraPanel),
    milestoneBonusAt100Pct: Number(chosen.milestoneBonusAt100Pct ?? fallback.milestoneBonusAt100Pct),
    managerTeamTargetMultiplier: Number(chosen.managerTeamTargetMultiplier ?? fallback.managerTeamTargetMultiplier),
    managerResponsibilityWeightPct: Number(
      chosen.managerResponsibilityWeightPct ?? fallback.managerResponsibilityWeightPct
    ),
    managerialEvaluationScore:
      chosen.managerialEvaluationScore !== undefined && chosen.managerialEvaluationScore !== null
        ? Number(chosen.managerialEvaluationScore)
        : null,
    notes: chosen.notes || ''
  };
}

/**
 * Evaluates joining date, approved leave days, active days, and attendance logs for fair pro-rata expectations.
 */
export function evaluateMonthExceptions({ employee, month, leaves = [], attendance = [] }) {
  const { startDate, endDate, daysInMonth } = parseMonthBounds(month);
  const active = isEmployeeActive(employee);

  let activeStartDay = 1;
  let isMidMonthJoiner = false;
  if (employee?.joiningDate) {
    const joinStr = String(employee.joiningDate).slice(0, 10);
    if (joinStr > endDate) {
      return {
        isActiveInMonth: false,
        daysInMonth,
        activeDaysInMonth: 0,
        approvedLeaveDays: 0,
        effectiveWorkingDays: 0,
        attendanceDaysPresent: 0,
        prorationFactor: 0,
        fixedSalaryProrationFactor: 0,
        isMidMonthJoiner: false,
        exceptionNotes: `Joining date (${joinStr}) is after ${month}`
      };
    }
    if (joinStr >= startDate && joinStr <= endDate) {
      const parsedDay = Number(joinStr.slice(8, 10));
      if (parsedDay > 1 && parsedDay <= daysInMonth) {
        activeStartDay = parsedDay;
        isMidMonthJoiner = true;
      }
    }
  }

  const activeDaysInMonth = active ? Math.max(0, daysInMonth - activeStartDay + 1) : 0;

  let approvedLeaveDays = 0;
  for (const lv of leaves || []) {
    if (lv.employeeId !== employee?.employeeId) continue;
    approvedLeaveDays += countOverlappingLeaveDays(lv, startDate, endDate);
  }
  approvedLeaveDays = Math.min(activeDaysInMonth, approvedLeaveDays);

  const attendanceSet = new Set();
  for (const att of attendance || []) {
    if (att.employeeId !== employee?.employeeId) continue;
    const dStr = String(att.date || att.checkInTime || '').slice(0, 10);
    if (dStr >= startDate && dStr <= endDate && String(att.status || 'Present').toLowerCase() !== 'absent') {
      attendanceSet.add(dStr);
    }
  }

  const effectiveWorkingDays = Math.max(0, activeDaysInMonth - approvedLeaveDays);
  const prorationFactor = daysInMonth > 0 ? round2(effectiveWorkingDays / daysInMonth) : 1;
  // Paid approved leave never reduces fixed monthly salary; only mid-month joining prorates calendar tenure
  const fixedSalaryProrationFactor = daysInMonth > 0 ? round2(activeDaysInMonth / daysInMonth) : 1;

  const notes = [];
  if (!active) notes.push(`Employee status is "${employee?.status || 'inactive'}"`);
  if (isMidMonthJoiner) notes.push(`Mid-month joiner (${activeDaysInMonth}/${daysInMonth} calendar days)`);
  if (approvedLeaveDays > 0) notes.push(`${approvedLeaveDays} approved leave day(s) factored into target pace`);

  return {
    isActiveInMonth: active && activeDaysInMonth > 0,
    daysInMonth,
    activeDaysInMonth,
    approvedLeaveDays,
    effectiveWorkingDays,
    attendanceDaysPresent: attendanceSet.size,
    prorationFactor,
    fixedSalaryProrationFactor,
    isMidMonthJoiner,
    exceptionNotes: notes.join(' | ')
  };
}

/**
 * Pure compliant salary calculator:
 * - Separates Fixed Monthly Wages, Performance Incentive, Documented Additions & Legal Deductions.
 * - NEVER auto-deducts earned fixed wages for missed solar panel targets.
 * - Enforces configured legal minimum wage floor on net payable amount.
 */
export function computeEmployeePayrollBreakdown({
  employee,
  month,
  structure,
  targetRecord,
  monthExceptions,
  adjustments = [],
  managerialScoreOverride = null
}) {
  const role = normalizeEmployeeRole(employee?.role);
  const baseMonthlySalary = round2(structure?.baseMonthlySalary ?? (role === 'manager' ? 40000 : 15000));
  const minimumLegalWage = round2(structure?.minimumLegalWage ?? 15000);

  const salaryProrationFactor =
    monthExceptions?.fixedSalaryProrationFactor !== undefined
      ? Number(monthExceptions.fixedSalaryProrationFactor)
      : 1;

  // 1. Fixed monthly wages (earned pro-rata for active tenure; NEVER reduced for missed panel target)
  const earnedFixedWages = monthExceptions?.isMidMonthJoiner
    ? Math.round(baseMonthlySalary * salaryProrationFactor)
    : baseMonthlySalary;

  const legalMinimumFloor = monthExceptions?.isMidMonthJoiner
    ? Math.round(minimumLegalWage * salaryProrationFactor)
    : minimumLegalWage;

  // 2. Performance-linked positive incentive (only verified/approved installations count)
  const effectiveTarget = Math.max(0, Number(targetRecord?.effectiveTargetPanels ?? 0));
  const completedPanels = Math.max(0, Number(targetRecord?.completedPanels ?? 0));
  const achievementPct = effectiveTarget > 0 ? round2((completedPanels / effectiveTarget) * 100) : 0;
  const extraPanels = Math.max(0, completedPanels - effectiveTarget);

  const milestoneBonusAt100Pct = round2(structure?.milestoneBonusAt100Pct ?? (role === 'manager' ? 2500 : 1000));
  const incentivePerExtraPanel = round2(structure?.incentivePerExtraPanel ?? (role === 'manager' ? 250 : 500));

  let managerialScore = null;
  let weightedPerformanceScore = achievementPct;
  if (role === 'manager') {
    const respWeight = Math.min(100, Math.max(0, Number(structure?.managerResponsibilityWeightPct ?? 20))) / 100;
    const rawMgrScore =
      managerialScoreOverride !== null && managerialScoreOverride !== undefined
        ? Number(managerialScoreOverride)
        : structure?.managerialEvaluationScore !== null && structure?.managerialEvaluationScore !== undefined
          ? Number(structure.managerialEvaluationScore)
          : targetRecord?.managerialScore !== null && targetRecord?.managerialScore !== undefined
            ? Number(targetRecord.managerialScore)
            : 100;
    managerialScore = round2(Math.min(100, Math.max(0, rawMgrScore)));
    weightedPerformanceScore = round2(
      Math.min(150, achievementPct) * (1 - respWeight) + managerialScore * respWeight
    );
  }

  const qualifiedForMilestone =
    role === 'manager'
      ? effectiveTarget > 0 && achievementPct >= 100 && (managerialScore === null || managerialScore >= 60)
      : effectiveTarget > 0 && achievementPct >= 100;

  const milestoneBonusAmount = qualifiedForMilestone ? milestoneBonusAt100Pct : 0;
  const extraPanelBonusAmount = extraPanels > 0 ? round2(extraPanels * incentivePerExtraPanel) : 0;
  const performanceIncentive = round2(milestoneBonusAmount + extraPanelBonusAmount);

  // 3. Documented & legally permitted Owner-approved adjustments only
  const approvedAdjustments = (adjustments || []).filter((a) => String(a.status) === 'Approved');
  const pendingAdjustments = (adjustments || []).filter((a) => String(a.status) === 'Pending');

  const approvedAdditionsTotal = round2(
    approvedAdjustments
      .filter((a) => a.direction === 'addition')
      .reduce((sum, a) => sum + (Number(a.amount) || 0), 0)
  );

  const approvedDeductionsRequested = round2(
    approvedAdjustments
      .filter((a) => a.direction === 'deduction')
      .reduce((sum, a) => sum + (Number(a.amount) || 0), 0)
  );

  const grossPayableBeforeDeductions = round2(
    earnedFixedWages + performanceIncentive + approvedAdditionsTotal
  );

  const rawNetPayable = round2(grossPayableBeforeDeductions - approvedDeductionsRequested);

  // Compliance guard: NEVER reduce net payable wages below applicable legal minimum wage floor
  let finalPayableSalary = rawNetPayable;
  let approvedDeductionsApplied = approvedDeductionsRequested;
  let wageFloorApplied = false;
  let complianceNote =
    'Compliant: Fixed monthly wages protected (zero panel-shortfall deductions); performance incentive calculated on verified installations only.';

  if (monthExceptions?.isActiveInMonth !== false && grossPayableBeforeDeductions >= legalMinimumFloor && rawNetPayable < legalMinimumFloor) {
    finalPayableSalary = legalMinimumFloor;
    approvedDeductionsApplied = round2(Math.max(0, grossPayableBeforeDeductions - legalMinimumFloor));
    wageFloorApplied = true;
    complianceNote = `Legal wage floor applied: Approved deductions capped from ₹${approvedDeductionsRequested.toLocaleString('en-IN')} to ₹${approvedDeductionsApplied.toLocaleString('en-IN')} to protect the statutory minimum floor of ₹${legalMinimumFloor.toLocaleString('en-IN')}.`;
  } else if (finalPayableSalary < 0) {
    finalPayableSalary = 0;
  }

  const formulaParts = [
    `Fixed Wages: ₹${earnedFixedWages.toLocaleString('en-IN')}${
      monthExceptions?.isMidMonthJoiner
        ? ` (pro-rated ${monthExceptions.activeDaysInMonth}/${monthExceptions.daysInMonth} days of ₹${baseMonthlySalary.toLocaleString('en-IN')})`
        : ` (Base ₹${baseMonthlySalary.toLocaleString('en-IN')})`
    }`,
    `Performance Incentive: ₹${performanceIncentive.toLocaleString('en-IN')} [100% Milestone ₹${milestoneBonusAmount.toLocaleString('en-IN')} + Extra Verified Panels (${extraPanels} × ₹${incentivePerExtraPanel.toLocaleString('en-IN')})]`,
    approvedAdditionsTotal > 0 ? `Approved Additions: +₹${approvedAdditionsTotal.toLocaleString('en-IN')}` : null,
    approvedDeductionsApplied > 0 ? `Approved Legal Deductions: -₹${approvedDeductionsApplied.toLocaleString('en-IN')}` : null
  ].filter(Boolean);

  return {
    employeeId: employee.employeeId,
    employeeName: employee.fullName || employee.name || employee.employeeId,
    role,
    managerId: employee.managerId || null,
    month,
    structureId: structure?.structureId || null,
    originalBaseSalary: baseMonthlySalary,
    earnedFixedWages,
    performanceIncentive,
    milestoneBonusAmount,
    extraPanelBonusAmount,
    extraPanelsCount: extraPanels,
    approvedAdditionsTotal,
    approvedDeductionsRequested,
    approvedDeductionsApplied,
    grossPayableBeforeDeductions,
    legalMinimumFloor,
    wageFloorApplied,
    finalPayableSalary: round2(finalPayableSalary),
    pendingAdjustmentsCount: pendingAdjustments.length,
    targetPanels: effectiveTarget,
    completedPanels,
    pendingPanels: Number(targetRecord?.pendingPanels ?? 0),
    rejectedPanels: Number(targetRecord?.rejectedPanels ?? 0),
    achievementPct,
    managerialScore,
    weightedPerformanceScore,
    calculationFormula: `${formulaParts.join(' | ')} => Final Payable: ₹${round2(finalPayableSalary).toLocaleString('en-IN')}`,
    complianceNote
  };
}

/**
 * Generates an immutable deduplicated notification and optional email dispatch.
 */
export async function emitDeduplicatedNotification({
  dedupeKey,
  recipientId,
  role,
  type,
  title,
  message,
  metadata = {},
  emailOptions = null
}) {
  if (!type) return null;
  if (dedupeKey) {
    const existing = await db.findOne('notifications', { dedupeKey });
    if (existing) return existing;
  }

  const notif = await db.create('notifications', {
    notificationId: `NTF-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    dedupeKey: dedupeKey || null,
    recipientId: recipientId || null,
    employeeId: recipientId || null,
    role: role || 'worker',
    type,
    title,
    message,
    metadata,
    read: false,
    createdAt: new Date().toISOString()
  });

  if (emailOptions?.to && String(emailOptions.to).includes('@')) {
    sendEmail(
      {
        to: emailOptions.to,
        subject: emailOptions.subject || `MRS SOLAR • ${title}`,
        html: emailOptions.html || buildBrandEmailHtml(title, message, metadata),
        text: `${title}\n\n${message}`
      },
      title,
      {
        recipientName: emailOptions.recipientName || recipientId || 'Team Member',
        recipientRole: role || 'worker',
        targetId: recipientId || type,
        templateType: type,
        idempotencyKey: dedupeKey || `${type}:${recipientId}:${Date.now()}`
      }
    ).catch((err) => {
      console.warn(`[PayrollNotification] Optional email skipped (${type}):`, err?.message);
    });
  }

  return notif;
}

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildBrandEmailHtml(title, message, metadata = {}) {
  const detailsRows = Object.entries(metadata || {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && typeof v !== 'object')
    .slice(0, 8)
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:12px;">${escapeHtml(k)}</td><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#0B132B;font-weight:700;font-size:12px;">${escapeHtml(v)}</td></tr>`
    )
    .join('');

  return `
  <div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#ffffff;">
    <div style="background:#0B132B;padding:20px 24px;border-bottom:4px solid #FFB703;">
      <div style="color:#FFB703;font-size:11px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;">MRS SOLAR • Performance &amp; Payroll</div>
      <h2 style="color:#ffffff;margin:6px 0 0;font-size:18px;">${escapeHtml(title)}</h2>
    </div>
    <div style="padding:22px 24px;color:#1e293b;font-size:14px;line-height:1.6;">
      <p style="margin-top:0;">${escapeHtml(message)}</p>
      ${detailsRows ? `<table style="width:100%;border-collapse:collapse;margin-top:14px;background:#f8fafc;border-radius:8px;">${detailsRows}</table>` : ''}
      <p style="margin:20px 0 0;font-size:12px;color:#64748b;">Log in to your MRS SOLAR Portal to view live verified installation panels and payroll statements.</p>
    </div>
  </div>`;
}

/**
 * Computes expected pace & behind-target flag fairly given elapsed month ratio and approved leaves.
 */
export function evaluatePaceStatus({
  month,
  effectiveTargetPanels,
  completedPanels,
  referenceDateStr = getISTDateString(new Date())
}) {
  const target = Math.max(0, Number(effectiveTargetPanels) || 0);
  const completed = Math.max(0, Number(completedPanels) || 0);
  const achievementPct = target > 0 ? round2((completed / target) * 100) : 0;

  if (target === 0) {
    return { achievementPct: 0, expectedPacePct: 0, isBehindTarget: false, statusLabel: 'No Active Target' };
  }
  if (achievementPct >= 100) {
    return { achievementPct, expectedPacePct: 100, isBehindTarget: false, statusLabel: 'Target Achieved' };
  }

  const currentMonth = referenceDateStr.slice(0, 7);
  if (month < currentMonth) {
    return {
      achievementPct,
      expectedPacePct: 100,
      isBehindTarget: completed < target,
      statusLabel: completed < target ? 'Behind Target' : 'Target Achieved'
    };
  }
  if (month > currentMonth) {
    return { achievementPct, expectedPacePct: 0, isBehindTarget: false, statusLabel: 'Scheduled' };
  }

  const dayOfMonth = Math.max(1, Number(referenceDateStr.slice(8, 10)) || 1);
  const daysInMonth = getDaysInMonth(month);
  const elapsedFraction = dayOfMonth / daysInMonth;
  const expectedPacePct = round2(elapsedFraction * 100);

  // Flag behind target when past Day 10 of month and tracking >= 20% behind linear pace
  const isBehindTarget = dayOfMonth >= 10 && achievementPct < Math.max(0, expectedPacePct - 20);
  return {
    achievementPct,
    expectedPacePct,
    isBehindTarget,
    statusLabel: isBehindTarget ? 'Behind Target' : achievementPct >= 75 ? 'Near Target' : 'On Track'
  };
}

/**
 * Computes daily and weekly verified/submitted panel progress series for charts & dashboards.
 */
export function buildDailyWeeklyProgress(verifications = [], month, targetPanels = 7) {
  const daysInMonth = getDaysInMonth(month);
  const weeklyBuckets = [
    { week: 'Week 1 (1–7)', startDay: 1, endDay: 7, approvedPanels: 0, pendingPanels: 0, installations: 0 },
    { week: 'Week 2 (8–14)', startDay: 8, endDay: 14, approvedPanels: 0, pendingPanels: 0, installations: 0 },
    { week: 'Week 3 (15–21)', startDay: 15, endDay: 21, approvedPanels: 0, pendingPanels: 0, installations: 0 },
    { week: `Week 4 (22–${daysInMonth})`, startDay: 22, endDay: daysInMonth, approvedPanels: 0, pendingPanels: 0, installations: 0 }
  ];

  const dailyMap = new Map();
  for (const v of verifications) {
    if (String(v.installationMonth || String(v.installationDate || '').slice(0, 7)) !== month) continue;
    const dateKey = String(v.installationDate || '').slice(0, 10);
    const dayNum = Number(dateKey.slice(8, 10)) || 1;
    const status = String(v.status || 'Pending');
    const approved = status === 'Approved' ? Number(v.panelsVerified || v.panelsCount || 0) : 0;
    const pending = status === 'Pending' || status === 'Submitted' ? Number(v.panelsCount || 0) : 0;
    const rejected = status === 'Rejected' ? Number(v.panelsCount || 0) : 0;

    if (!dailyMap.has(dateKey)) {
      dailyMap.set(dateKey, { date: dateKey, approvedPanels: 0, pendingPanels: 0, rejectedPanels: 0, count: 0 });
    }
    const dayRec = dailyMap.get(dateKey);
    dayRec.approvedPanels += approved;
    dayRec.pendingPanels += pending;
    dayRec.rejectedPanels += rejected;
    dayRec.count += 1;

    const wIdx = dayNum <= 7 ? 0 : dayNum <= 14 ? 1 : dayNum <= 21 ? 2 : 3;
    weeklyBuckets[wIdx].approvedPanels += approved;
    weeklyBuckets[wIdx].pendingPanels += pending;
    weeklyBuckets[wIdx].installations += 1;
  }

  const daily = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  let cumulative = 0;
  for (const b of weeklyBuckets) {
    cumulative += b.approvedPanels;
    b.cumulativeApproved = cumulative;
    b.cumulativeAchievementPct = targetPanels > 0 ? round2((cumulative / targetPanels) * 100) : 0;
  }

  return { daily, weekly: weeklyBuckets };
}

/**
 * Synchronizes `employee_monthly_targets` and emits deduplicated progress / alert notifications.
 * Strictly counts ONLY `status === 'Approved'` installation_verifications toward `completedPanels`.
 */
export async function syncMonthlyTargetsAndAlerts({
  month = getCurrentISTMonth(),
  overwriteCustom = false,
  employeeIds = null,
  actor = { name: 'System', employeeId: 'SYSTEM' },
  suppressAlerts = false
} = {}) {
  const structures = await ensureDefaultSalaryStructures();
  const [employees, verifications, leaves, attendance, existingTargets, users] = await Promise.all([
    db.find('employees'),
    db.find('installation_verifications'),
    db.find('leave_requests'),
    db.find('attendance'),
    db.find('employee_monthly_targets', { month }),
    db.find('users')
  ]);

  const userByEmpId = new Map();
  for (const u of users || []) {
    if (u.employeeId) userByEmpId.set(u.employeeId, u);
  }

  const filterSet = Array.isArray(employeeIds) && employeeIds.length > 0 ? new Set(employeeIds) : null;
  const monthVerifications = (verifications || []).filter(
    (v) => (v.installationMonth || String(v.installationDate || '').slice(0, 7)) === month
  );

  const uniqueEmps = deduplicateEmployees(employees || []);
  const workers = uniqueEmps.filter((e) => normalizeEmployeeRole(e.role) === 'worker');
  const managers = uniqueEmps.filter((e) => normalizeEmployeeRole(e.role) === 'manager');

  const existingByEmp = new Map((existingTargets || []).map((t) => [t.employeeId, t]));
  const updatedWorkerTargets = new Map();
  const savedTargets = [];
  const alertsTriggered = [];

  // Pass 1: Worker targets (default 7 solar panels/month, configurable + leave/joining aware)
  for (const emp of workers) {
    if (filterSet && !filterSet.has(emp.employeeId)) {
      const prev = existingByEmp.get(emp.employeeId);
      if (prev) updatedWorkerTargets.set(emp.employeeId, prev);
      continue;
    }

    const structure = resolveSalaryStructure(emp, month, structures);
    const exceptions = evaluateMonthExceptions({ employee: emp, month, leaves, attendance });
    const prev = existingByEmp.get(emp.employeeId);

    const configuredTarget = structure.defaultMonthlyPanelTarget;
    let effectiveTarget = exceptions.isActiveInMonth
      ? Math.max(1, Math.round(configuredTarget * exceptions.prorationFactor))
      : 0;
    if (prev?.isCustomTarget && !overwriteCustom && Number.isFinite(Number(prev.effectiveTargetPanels))) {
      effectiveTarget = Number(prev.effectiveTargetPanels);
    }

    const empVers = monthVerifications.filter((v) => v.workerId === emp.employeeId);
    const completedPanels = empVers
      .filter((v) => v.status === 'Approved')
      .reduce((s, v) => s + (Number(v.panelsVerified || v.panelsCount) || 0), 0);
    const pendingPanels = empVers
      .filter((v) => v.status === 'Pending' || v.status === 'Submitted')
      .reduce((s, v) => s + (Number(v.panelsCount) || 0), 0);
    const rejectedPanels = empVers
      .filter((v) => v.status === 'Rejected')
      .reduce((s, v) => s + (Number(v.panelsCount) || 0), 0);

    const remainingPanels = Math.max(0, effectiveTarget - completedPanels);
    const pace = evaluatePaceStatus({ month, effectiveTargetPanels: effectiveTarget, completedPanels });
    const prevCompleted = Number(prev?.completedPanels || 0);
    const nowIso = new Date().toISOString();

    const recordData = {
      targetId: prev?.targetId || `EMT-${month}-${emp.employeeId}`,
      month,
      employeeId: emp.employeeId,
      employeeName: emp.fullName || emp.employeeId,
      role: 'worker',
      managerId: emp.managerId || null,
      structureId: structure.structureId,
      baseMonthlySalary: structure.baseMonthlySalary,
      configuredTargetPanels: configuredTarget,
      effectiveTargetPanels: effectiveTarget,
      completedPanels,
      pendingPanels,
      rejectedPanels,
      remainingPanels,
      achievementPct: pace.achievementPct,
      expectedPacePct: pace.expectedPacePct,
      isBehindTarget: exceptions.isActiveInMonth ? pace.isBehindTarget : false,
      statusLabel: exceptions.isActiveInMonth ? pace.statusLabel : 'Inactive',
      approvedCount: completedPanels,
      activeDaysInMonth: exceptions.activeDaysInMonth,
      approvedLeaveDays: exceptions.approvedLeaveDays,
      prorationFactor: exceptions.prorationFactor,
      exceptionNotes: exceptions.exceptionNotes,
      isCustomTarget: prev?.isCustomTarget && !overwriteCustom ? Boolean(prev.isCustomTarget) : false,
      updatedBy: actor?.employeeId || actor?.name || 'SYSTEM',
      updatedAt: nowIso
    };

    const isUnchanged =
      prev &&
      Number(prev.effectiveTargetPanels) === Number(recordData.effectiveTargetPanels) &&
      Number(prev.completedPanels) === Number(recordData.completedPanels) &&
      Number(prev.pendingPanels) === Number(recordData.pendingPanels) &&
      Number(prev.rejectedPanels) === Number(recordData.rejectedPanels) &&
      Number(prev.baseMonthlySalary) === Number(recordData.baseMonthlySalary) &&
      Number(prev.activeWorkersCount ?? 0) === Number(recordData.activeWorkersCount ?? 0) &&
      (prev.managerId || null) === (recordData.managerId || null) &&
      prev.statusLabel === recordData.statusLabel &&
      Boolean(prev.isBehindTarget) === Boolean(recordData.isBehindTarget);

    let saved;
    if (isUnchanged) {
      saved = prev;
    } else if (prev) {
      saved = await db.updateOne('employee_monthly_targets', { _id: prev._id }, recordData);
    } else {
      saved = await db.create('employee_monthly_targets', { ...recordData, createdAt: nowIso });
    }
    updatedWorkerTargets.set(emp.employeeId, saved);
    savedTargets.push(saved);

    if (!suppressAlerts && exceptions.isActiveInMonth) {
      const empEmail = emp.email || userByEmpId.get(emp.employeeId)?.email;
      if (!prev) {
        const n = await emitDeduplicatedNotification({
          dedupeKey: `TARGET_ASSIGNED:${month}:${emp.employeeId}`,
          recipientId: emp.employeeId,
          role: 'worker',
          type: 'MONTHLY_TARGET_ASSIGNED',
          title: `Monthly Target Assigned (${month})`,
          message: `Your verified solar installation target for ${month} is ${effectiveTarget} panels.`,
          metadata: { month, targetPanels: effectiveTarget, baseSalary: structure.baseMonthlySalary },
          emailOptions: empEmail ? { to: empEmail, recipientName: emp.fullName } : null
        });
        if (n) alertsTriggered.push(n.type);
      }

      if (pace.achievementPct >= 50 && pace.achievementPct < 75) {
        await emitDeduplicatedNotification({
          dedupeKey: `MILESTONE_50:${month}:${emp.employeeId}`,
          recipientId: emp.employeeId,
          role: 'worker',
          type: 'TARGET_MILESTONE_50',
          title: `50% Target Milestone Reached (${month})`,
          message: `Great pace! You have completed ${completedPanels}/${effectiveTarget} verified panels (${pace.achievementPct}%).`,
          metadata: { month, completedPanels, effectiveTarget, achievementPct: pace.achievementPct }
        });
      }
      if (pace.achievementPct >= 75 && pace.achievementPct < 100) {
        await emitDeduplicatedNotification({
          dedupeKey: `MILESTONE_75:${month}:${emp.employeeId}`,
          recipientId: emp.employeeId,
          role: 'worker',
          type: 'TARGET_MILESTONE_75',
          title: `75% Target Milestone Reached (${month})`,
          message: `Almost there! ${completedPanels}/${effectiveTarget} verified panels completed (${pace.achievementPct}%).`,
          metadata: { month, completedPanels, effectiveTarget, achievementPct: pace.achievementPct }
        });
      }
      if (pace.achievementPct >= 100 && (prevCompleted < effectiveTarget || !prev)) {
        await emitDeduplicatedNotification({
          dedupeKey: `MILESTONE_100:${month}:${emp.employeeId}`,
          recipientId: emp.employeeId,
          role: 'worker',
          type: 'TARGET_MILESTONE_100',
          title: `100% Monthly Target Achieved (${month})!`,
          message: `Congratulations! You reached ${completedPanels}/${effectiveTarget} verified solar panels (${pace.achievementPct}%).`,
          metadata: { month, completedPanels, effectiveTarget, achievementPct: pace.achievementPct },
          emailOptions: empEmail ? { to: empEmail, recipientName: emp.fullName } : null
        });
        if (emp.managerId) {
          await emitDeduplicatedNotification({
            dedupeKey: `WORKER_100_MGR:${month}:${emp.employeeId}`,
            recipientId: emp.managerId,
            role: 'manager',
            type: 'TARGET_MILESTONE_100',
            title: `${emp.fullName} Achieved 100% Target`,
            message: `${emp.fullName} (${emp.employeeId}) reached ${completedPanels}/${effectiveTarget} verified panels for ${month}.`,
            metadata: { month, workerId: emp.employeeId, completedPanels, effectiveTarget }
          });
        }
      }
      if (pace.isBehindTarget) {
        await emitDeduplicatedNotification({
          dedupeKey: `WORKER_BEHIND:${month}:${emp.employeeId}`,
          recipientId: emp.employeeId,
          role: 'worker',
          type: 'WORKER_BEHIND_TARGET',
          title: `Behind Monthly Target Pace (${month})`,
          message: `Current progress is ${completedPanels}/${effectiveTarget} verified panels (${pace.achievementPct}% vs expected ${pace.expectedPacePct}%).`,
          metadata: { month, completedPanels, effectiveTarget, remainingPanels }
        });
        if (emp.managerId) {
          await emitDeduplicatedNotification({
            dedupeKey: `WORKER_BEHIND_MGR:${month}:${emp.employeeId}`,
            recipientId: emp.managerId,
            role: 'manager',
            type: 'WORKER_BEHIND_TARGET',
            title: `Worker Behind Target: ${emp.fullName}`,
            message: `${emp.fullName} (${emp.employeeId}) is at ${completedPanels}/${effectiveTarget} verified panels (${pace.achievementPct}%) for ${month}.`,
            metadata: { month, workerId: emp.employeeId, completedPanels, effectiveTarget }
          });
        }
      }
    }
  }

  // Pass 2: Manager team targets (7 × active assigned workers, or sum of assigned active worker targets)
  for (const mgr of managers) {
    if (filterSet && !filterSet.has(mgr.employeeId)) continue;

    const structure = resolveSalaryStructure(mgr, month, structures);
    const exceptions = evaluateMonthExceptions({ employee: mgr, month, leaves, attendance });
    const prev = existingByEmp.get(mgr.employeeId);

    const activeAssignedWorkers = workers.filter(
      (w) => w.managerId === mgr.employeeId && isEmployeeActive(w)
    );
    const multiplier = structure.managerTeamTargetMultiplier || 7;

    let summedWorkerTarget = 0;
    let summedCompleted = 0;
    let summedPending = 0;
    let summedRejected = 0;

    for (const w of activeAssignedWorkers) {
      const wt = updatedWorkerTargets.get(w.employeeId);
      if (wt) {
        summedWorkerTarget += Number(wt.effectiveTargetPanels || 0);
        summedCompleted += Number(wt.completedPanels || 0);
        summedPending += Number(wt.pendingPanels || 0);
        summedRejected += Number(wt.rejectedPanels || 0);
      } else {
        summedWorkerTarget += multiplier;
      }
    }

    // Fallback to formula multiplier × activeAssignedWorkers if summed is 0 when active workers exist
    const formulaTeamTarget =
      summedWorkerTarget > 0 ? summedWorkerTarget : activeAssignedWorkers.length * multiplier;

    // Also include any verified team installations tagged to managerId if worker not currently active in team map
    const activeWorkerIds = new Set(activeAssignedWorkers.map((w) => w.employeeId));
    for (const v of monthVerifications) {
      if (v.managerId === mgr.employeeId && !activeWorkerIds.has(v.workerId)) {
        if (v.status === 'Approved') summedCompleted += Number(v.panelsVerified || v.panelsCount || 0);
        else if (v.status === 'Pending' || v.status === 'Submitted') summedPending += Number(v.panelsCount || 0);
        else if (v.status === 'Rejected') summedRejected += Number(v.panelsCount || 0);
      }
    }

    const remainingPanels = Math.max(0, formulaTeamTarget - summedCompleted);
    const pace = evaluatePaceStatus({
      month,
      effectiveTargetPanels: formulaTeamTarget,
      completedPanels: summedCompleted
    });

    // Managerial responsibility score blended with team verification responsiveness
    const pendingReviewCount = summedPending > 0 ? Math.min(20, Math.round(summedPending / 2)) : 0;
    const defaultRespScore =
      structure.managerialEvaluationScore !== null
        ? structure.managerialEvaluationScore
        : Math.max(70, 100 - pendingReviewCount);

    const nowIso = new Date().toISOString();
    const recordData = {
      targetId: prev?.targetId || `EMT-${month}-${mgr.employeeId}`,
      month,
      employeeId: mgr.employeeId,
      employeeName: mgr.fullName || mgr.employeeId,
      role: 'manager',
      managerId: null,
      structureId: structure.structureId,
      baseMonthlySalary: structure.baseMonthlySalary,
      activeWorkersCount: activeAssignedWorkers.length,
      perWorkerMultiplier: multiplier,
      teamFormulaLabel: `${multiplier} × ${activeAssignedWorkers.length} active workers`,
      configuredTargetPanels: activeAssignedWorkers.length * multiplier,
      effectiveTargetPanels: formulaTeamTarget,
      completedPanels: summedCompleted,
      pendingPanels: summedPending,
      rejectedPanels: summedRejected,
      remainingPanels,
      achievementPct: pace.achievementPct,
      expectedPacePct: pace.expectedPacePct,
      isBehindTarget: exceptions.isActiveInMonth ? pace.isBehindTarget : false,
      statusLabel: exceptions.isActiveInMonth ? pace.statusLabel : 'Inactive',
      managerialScore: round2(defaultRespScore),
      approvedCount: summedCompleted,
      activeDaysInMonth: exceptions.activeDaysInMonth,
      approvedLeaveDays: exceptions.approvedLeaveDays,
      prorationFactor: exceptions.prorationFactor,
      exceptionNotes: exceptions.exceptionNotes,
      updatedBy: actor?.employeeId || actor?.name || 'SYSTEM',
      updatedAt: nowIso
    };

    const isUnchanged =
      prev &&
      Number(prev.effectiveTargetPanels) === Number(recordData.effectiveTargetPanels) &&
      Number(prev.completedPanels) === Number(recordData.completedPanels) &&
      Number(prev.pendingPanels) === Number(recordData.pendingPanels) &&
      Number(prev.rejectedPanels) === Number(recordData.rejectedPanels) &&
      Number(prev.baseMonthlySalary) === Number(recordData.baseMonthlySalary) &&
      Number(prev.activeWorkersCount ?? 0) === Number(recordData.activeWorkersCount ?? 0) &&
      (prev.managerId || null) === (recordData.managerId || null) &&
      prev.statusLabel === recordData.statusLabel &&
      Boolean(prev.isBehindTarget) === Boolean(recordData.isBehindTarget);

    let saved;
    if (isUnchanged) {
      saved = prev;
    } else if (prev) {
      saved = await db.updateOne('employee_monthly_targets', { _id: prev._id }, recordData);
    } else {
      saved = await db.create('employee_monthly_targets', { ...recordData, createdAt: nowIso });
    }
    savedTargets.push(saved);

    if (!suppressAlerts && exceptions.isActiveInMonth) {
      const mgrEmail = mgr.email || userByEmpId.get(mgr.employeeId)?.email;
      if (!prev) {
        await emitDeduplicatedNotification({
          dedupeKey: `TARGET_ASSIGNED:${month}:${mgr.employeeId}`,
          recipientId: mgr.employeeId,
          role: 'manager',
          type: 'MONTHLY_TARGET_ASSIGNED',
          title: `Monthly Team Target Assigned (${month})`,
          message: `Your team target for ${month} is ${formulaTeamTarget} panels (${multiplier} × ${activeAssignedWorkers.length} active workers).`,
          metadata: { month, teamTargetPanels: formulaTeamTarget, activeWorkers: activeAssignedWorkers.length },
          emailOptions: mgrEmail ? { to: mgrEmail, recipientName: mgr.fullName } : null
        });
      }
      if (pace.isBehindTarget) {
        await emitDeduplicatedNotification({
          dedupeKey: `MGR_TEAM_BEHIND:${month}:${mgr.employeeId}`,
          recipientId: mgr.employeeId,
          role: 'manager',
          type: 'MANAGER_TEAM_BEHIND_TARGET',
          title: `Team Behind Monthly Target (${month})`,
          message: `Team verified completion is ${summedCompleted}/${formulaTeamTarget} panels (${pace.achievementPct}% vs expected ${pace.expectedPacePct}%).`,
          metadata: { month, completedPanels: summedCompleted, teamTargetPanels: formulaTeamTarget }
        });
        await emitDeduplicatedNotification({
          dedupeKey: `OWNER_TEAM_BEHIND:${month}:${mgr.employeeId}`,
          recipientId: 'ADMIN',
          role: 'admin',
          type: 'MANAGER_TEAM_BEHIND_TARGET',
          title: `Manager Team Behind Target: ${mgr.fullName}`,
          message: `${mgr.fullName}'s team is at ${summedCompleted}/${formulaTeamTarget} panels (${pace.achievementPct}%) for ${month}.`,
          metadata: { month, managerId: mgr.employeeId, completedPanels: summedCompleted, teamTargetPanels: formulaTeamTarget }
        });
      }
    }
  }

  return { month, targets: savedTargets, alertsTriggered };
}

/**
 * Generates / refreshes `monthly_performance` + draft `payroll_records` for `YYYY-MM`.
 * Preserves already Finalized/Approved/Locked payroll records unless explicitly amended via Owner post-lock correction.
 */
export async function generateMonthlyPerformanceAndDraftPayroll({
  month = getCurrentISTMonth(),
  employeeIds = null,
  managerEvaluationScores = {},
  actor = { employeeId: 'ADMIN', fullName: 'Owner', role: 'admin' },
  suppressNotifications = false
} = {}) {
  await syncMonthlyTargetsAndAlerts({ month, actor, suppressAlerts: suppressNotifications });

  const [structures, employees, targets, leaves, attendance, adjustments, existingPayrolls, existingPerf] =
    await Promise.all([
      db.find('salary_structures'),
      db.find('employees'),
      db.find('employee_monthly_targets', { month }),
      db.find('leave_requests'),
      db.find('attendance'),
      db.find('payroll_adjustments', { month }),
      db.find('payroll_records', { month }),
      db.find('monthly_performance', { month })
    ]);

  const filterSet = Array.isArray(employeeIds) && employeeIds.length > 0 ? new Set(employeeIds) : null;
  const targetByEmp = new Map((targets || []).map((t) => [t.employeeId, t]));
  const payrollByEmp = new Map((existingPayrolls || []).map((p) => [p.employeeId, p]));
  const perfByEmp = new Map((existingPerf || []).map((p) => [p.employeeId, p]));

  const generatedPerf = [];
  const generatedPayrolls = [];
  const nowIso = new Date().toISOString();

  for (const emp of deduplicateEmployees(employees || [])) {
    const normRole = normalizeEmployeeRole(emp.role);
    if (normRole !== 'worker' && normRole !== 'manager') continue;
    if (filterSet && !filterSet.has(emp.employeeId)) continue;

    const structure = resolveSalaryStructure(emp, month, structures);
    const exceptions = evaluateMonthExceptions({ employee: emp, month, leaves, attendance });
    const targetRecord = targetByEmp.get(emp.employeeId) || {
      effectiveTargetPanels: 0,
      completedPanels: 0,
      pendingPanels: 0,
      rejectedPanels: 0,
      achievementPct: 0
    };
    const empAdjustments = (adjustments || []).filter((a) => a.employeeId === emp.employeeId);
    const mgrOverride =
      managerEvaluationScores && managerEvaluationScores[emp.employeeId] !== undefined
        ? Number(managerEvaluationScores[emp.employeeId])
        : null;

    const breakdown = computeEmployeePayrollBreakdown({
      employee: emp,
      month,
      structure,
      targetRecord,
      monthExceptions: exceptions,
      adjustments: empAdjustments,
      managerialScoreOverride: mgrOverride
    });

    const perfPayload = {
      performanceId: perfByEmp.get(emp.employeeId)?.performanceId || `PERF-${month}-${emp.employeeId}`,
      month,
      employeeId: emp.employeeId,
      employeeName: emp.fullName || emp.employeeId,
      role: normRole,
      managerId: emp.managerId || null,
      targetPanels: breakdown.targetPanels,
      completedPanels: breakdown.completedPanels,
      pendingPanels: breakdown.pendingPanels,
      rejectedPanels: breakdown.rejectedPanels,
      remainingPanels: Math.max(0, breakdown.targetPanels - breakdown.completedPanels),
      achievementPct: breakdown.achievementPct,
      managerialScore: breakdown.managerialScore,
      weightedPerformanceScore: breakdown.weightedPerformanceScore,
      activeDaysInMonth: exceptions.activeDaysInMonth,
      approvedLeaveDays: exceptions.approvedLeaveDays,
      attendanceDaysPresent: exceptions.attendanceDaysPresent,
      exceptionNotes: exceptions.exceptionNotes,
      generatedAt: nowIso,
      generatedBy: actor?.employeeId || actor?.fullName || 'SYSTEM'
    };

    const existingP = perfByEmp.get(emp.employeeId);
    const savedPerf = existingP
      ? await db.updateOne('monthly_performance', { _id: existingP._id }, perfPayload)
      : await db.create('monthly_performance', { ...perfPayload, createdAt: nowIso });
    generatedPerf.push(savedPerf);

    const existingPay = payrollByEmp.get(emp.employeeId);
    if (existingPay?.isLocked || existingPay?.approvalStatus === 'Approved') {
      // Do not silently mutate already approved/locked payroll records
      generatedPayrolls.push(existingPay);
      continue;
    }

    const hasDelta =
      existingPay?.ownerAdjustmentDelta !== null && existingPay?.ownerAdjustmentDelta !== undefined;
    const resolvedFinalPayable = hasDelta
      ? Math.max(0, round2(breakdown.finalPayableSalary + Number(existingPay.ownerAdjustmentDelta)))
      : breakdown.finalPayableSalary;

    const payPayload = {
      payrollId: existingPay?.payrollId || `PAY-${month}-${emp.employeeId}`,
      month,
      employeeId: emp.employeeId,
      employeeName: emp.fullName || emp.employeeId,
      role: normRole,
      managerId: emp.managerId || null,
      structureId: breakdown.structureId,
      originalBaseSalary: breakdown.originalBaseSalary,
      earnedFixedWages: breakdown.earnedFixedWages,
      performanceIncentive: breakdown.performanceIncentive,
      milestoneBonusAmount: breakdown.milestoneBonusAmount,
      extraPanelBonusAmount: breakdown.extraPanelBonusAmount,
      extraPanelsCount: breakdown.extraPanelsCount,
      approvedAdditionsTotal: breakdown.approvedAdditionsTotal,
      approvedDeductionsRequested: breakdown.approvedDeductionsRequested,
      approvedDeductionsApplied: breakdown.approvedDeductionsApplied,
      grossPayableBeforeDeductions: breakdown.grossPayableBeforeDeductions,
      legalMinimumFloor: breakdown.legalMinimumFloor,
      wageFloorApplied: breakdown.wageFloorApplied,
      formulaComputedSalary: breakdown.finalPayableSalary,
      ownerAdjustmentDelta: hasDelta ? round2(Number(existingPay.ownerAdjustmentDelta)) : null,
      ownerAmountOverride: hasDelta ? resolvedFinalPayable : null,
      ownerOverrideReason: hasDelta ? existingPay.ownerOverrideReason || null : null,
      ownerOverrideAt: hasDelta ? existingPay.ownerOverrideAt || null : null,
      ownerOverrideBy: hasDelta ? existingPay.ownerOverrideBy || null : null,
      finalPayableSalary: resolvedFinalPayable,
      proposedSalary:
        existingPay?.proposedSalary !== undefined && existingPay?.managerSubmittedAt
          ? Number(existingPay.proposedSalary)
          : resolvedFinalPayable,
      proposedVariableBonus: Number(existingPay?.proposedVariableBonus || 0),
      managerSubmittedAt: existingPay?.managerSubmittedAt || null,
      managerSubmittedById: existingPay?.managerSubmittedById || null,
      managerProposalNotes: existingPay?.managerProposalNotes || '',
      paymentStatus: existingPay?.paymentStatus || 'Unpaid',
      paymentDate: existingPay?.paymentDate || null,
      upiTransactionRef: existingPay?.upiTransactionRef || null,
      pendingAdjustmentsCount: breakdown.pendingAdjustmentsCount,
      targetPanels: breakdown.targetPanels,
      completedPanels: breakdown.completedPanels,
      achievementPct: breakdown.achievementPct,
      managerialScore: breakdown.managerialScore,
      weightedPerformanceScore: breakdown.weightedPerformanceScore,
      calculationFormula: breakdown.calculationFormula,
      complianceNote: breakdown.complianceNote,
      approvalStatus: existingPay?.approvalStatus === 'Approved' ? 'Approved' : existingPay?.managerSubmittedAt ? 'Submitted by Manager' : 'Draft Awaiting Owner Approval',
      isLocked: false,
      generatedAt: nowIso,
      generatedBy: actor?.employeeId || actor?.fullName || 'SYSTEM'
    };

    const savedPay = existingPay
      ? await db.updateOne('payroll_records', { _id: existingPay._id }, payPayload)
      : await db.create('payroll_records', { ...payPayload, createdAt: nowIso });
    generatedPayrolls.push(savedPay);

    if (!suppressNotifications) {
      await emitDeduplicatedNotification({
        dedupeKey: `SALARY_CALCULATED:${month}:${emp.employeeId}:${nowIso.slice(0, 10)}`,
        recipientId: emp.employeeId,
        role: normRole,
        type: normRole === 'manager' ? 'MANAGER_OWN_SALARY_CALCULATED' : 'SALARY_CALCULATED',
        title:
          normRole === 'manager'
            ? `Your Manager Salary Calculated (${month})`
            : `Monthly Salary Calculated (${month})`,
        message: `Proposed net salary for ${month}: ₹${Number(savedPay.finalPayableSalary).toLocaleString('en-IN')} (${savedPay.completedPanels}/${savedPay.targetPanels} verified panels).`,
        metadata: { month, payrollId: savedPay.payrollId, proposedSalary: savedPay.finalPayableSalary }
      });
    }
  }

  if (!suppressNotifications && generatedPayrolls.length > 0) {
    await emitDeduplicatedNotification({
      dedupeKey: `REPORT_GENERATED:${month}:${nowIso.slice(0, 10)}`,
      recipientId: 'ADMIN',
      role: 'admin',
      type: 'MONTHLY_PERFORMANCE_REPORT_GENERATED',
      title: `Monthly Performance & Draft Payroll Ready (${month})`,
      message: `${generatedPayrolls.length} employee payroll & verified target performance records were generated for ${month} and await Owner approval.`,
      metadata: { month, employeesEvaluated: generatedPayrolls.length }
    });

    await emitDeduplicatedNotification({
      dedupeKey: `SALARY_AWAITING_APPROVAL:${month}:${nowIso.slice(0, 10)}`,
      recipientId: 'ADMIN',
      role: 'admin',
      type: 'SALARY_AWAITING_APPROVAL',
      title: `Salary Approval Required (${month})`,
      message: `Draft salaries for ${month} are ready for Owner review, adjustment approval, and final lock.`,
      metadata: { month, draftCount: generatedPayrolls.filter((p) => !p.isLocked).length }
    });
  }

  return {
    month,
    performanceRecords: generatedPerf,
    payrollRecords: generatedPayrolls
  };
}

/**
 * Generates a branded multi-sheet ExcelJS workbook (.xlsx Buffer) for Payroll, Targets, Verifications & Audit History.
 */
export async function buildPayrollPerformanceExcelBuffer({
  month,
  scope = 'owner',
  managerId = null,
  actorLabel = 'Owner'
} = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'MRS SOLAR Workforce & Payroll Engine';
  workbook.created = new Date();

  const BRAND_NAVY = 'FF0B132B';
  const BRAND_AMBER = 'FFFFB703';
  const SLATE_HEAD = 'FF1E293B';
  const INR_FMT = '"₹"#,##0.00';
  const INT_FMT = '#,##0';
  const PCT_FMT = '0.00"%"';

  const [payrolls, targets, verifications, adjustments, approvals] = await Promise.all([
    db.find('payroll_records', month ? { month } : {}),
    db.find('employee_monthly_targets', month ? { month } : {}),
    db.find('installation_verifications', month ? { installationMonth: month } : {}),
    db.find('payroll_adjustments', month ? { month } : {}),
    db.find('payroll_approvals', month ? { month } : {})
  ]);

  const employees = await db.find('employees');
  const teamIds = new Set(
    scope === 'manager' && managerId
      ? (employees || []).filter((e) => e.managerId === managerId || e.employeeId === managerId).map((e) => e.employeeId)
      : []
  );

  const filterRow = (empId, mgrId) => {
    if (scope === 'owner') return true;
    return teamIds.has(empId) || mgrId === managerId;
  };

  const scPayrolls = (payrolls || []).filter((r) => filterRow(r.employeeId, r.managerId));
  const scTargets = (targets || []).filter((r) => filterRow(r.employeeId, r.managerId));
  const scVerifs = (verifications || []).filter((r) => filterRow(r.workerId, r.managerId));

  const addSheetTable = (title, sheetName, columns, rows) => {
    const ws = workbook.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 4 }] });
    const lastCol = ws.getColumn(columns.length).letter;

    ws.mergeCells(`A1:${lastCol}1`);
    const tCell = ws.getCell('A1');
    tCell.value = `MRS SOLAR • ${title} (${month || 'All Months'})`;
    tCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_NAVY } };
    tCell.alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getRow(1).height = 28;

    ws.mergeCells(`A2:${lastCol}2`);
    const subCell = ws.getCell('A2');
    subCell.value = `Exported by: ${actorLabel} | Scope: ${scope.toUpperCase()} | Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`;
    subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: BRAND_NAVY } };
    subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_AMBER } };
    ws.getRow(2).height = 20;

    ws.columns = columns.map((c) => ({ key: c.key, width: c.width || 18 }));
    const headerRow = ws.getRow(4);
    headerRow.height = 24;
    columns.forEach((col, i) => {
      const cell = headerRow.getCell(i + 1);
      cell.value = col.header;
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SLATE_HEAD } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });

    rows.forEach((rowObj, idx) => {
      const r = ws.getRow(5 + idx);
      r.height = 20;
      columns.forEach((col, cIdx) => {
        const c = r.getCell(cIdx + 1);
        const raw = rowObj[col.key];
        if (col.type === 'currency') {
          c.value = Number(raw) || 0;
          c.numFmt = INR_FMT;
          c.alignment = { vertical: 'middle', horizontal: 'right' };
        } else if (col.type === 'int') {
          c.value = Math.round(Number(raw) || 0);
          c.numFmt = INT_FMT;
          c.alignment = { vertical: 'middle', horizontal: 'right' };
        } else if (col.type === 'percent') {
          c.value = Number(raw) || 0;
          c.numFmt = PCT_FMT;
          c.alignment = { vertical: 'middle', horizontal: 'right' };
        } else {
          c.value = raw === null || raw === undefined ? '—' : String(raw);
          c.alignment = { vertical: 'middle', horizontal: 'left' };
        }
        c.border = {
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });
    });

    if (rows.length > 0) {
      const totRow = ws.getRow(5 + rows.length);
      totRow.height = 22;
      columns.forEach((col, cIdx) => {
        const c = totRow.getCell(cIdx + 1);
        c.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_NAVY } };
        if (cIdx === 0) {
          c.value = 'TOTAL / SUMMARY';
        } else if (col.sum === 'sum') {
          const sumVal = rows.reduce((s, r) => s + (Number(r[col.key]) || 0), 0);
          c.value = sumVal;
          c.numFmt = col.type === 'currency' ? INR_FMT : INT_FMT;
          c.alignment = { vertical: 'middle', horizontal: 'right' };
        } else if (col.sum === 'avg') {
          const avgVal = rows.reduce((s, r) => s + (Number(r[col.key]) || 0), 0) / rows.length;
          c.value = round2(avgVal);
          c.numFmt = PCT_FMT;
          c.alignment = { vertical: 'middle', horizontal: 'right' };
        } else {
          c.value = '';
        }
      });
    }
  };

  addSheetTable(
    'Monthly Payroll & Compliant Salary Report',
    'Monthly Payroll',
    [
      { header: 'Month', key: 'month', width: 12 },
      { header: 'Employee ID', key: 'employeeId', width: 15 },
      { header: 'Employee Name', key: 'employeeName', width: 22 },
      { header: 'Role', key: 'role', width: 12 },
      { header: 'Manager ID', key: 'managerId', width: 14 },
      { header: 'Base Salary', key: 'originalBaseSalary', width: 16, type: 'currency', sum: 'sum' },
      { header: 'Earned Fixed Wages', key: 'earnedFixedWages', width: 18, type: 'currency', sum: 'sum' },
      { header: 'Performance Incentive', key: 'performanceIncentive', width: 20, type: 'currency', sum: 'sum' },
      { header: 'Approved Additions', key: 'approvedAdditionsTotal', width: 18, type: 'currency', sum: 'sum' },
      { header: 'Legal Deductions', key: 'approvedDeductionsApplied', width: 16, type: 'currency', sum: 'sum' },
      { header: 'Net Final Payable', key: 'finalPayableSalary', width: 18, type: 'currency', sum: 'sum' },
      { header: 'Target Panels', key: 'targetPanels', width: 14, type: 'int', sum: 'sum' },
      { header: 'Verified Panels', key: 'completedPanels', width: 15, type: 'int', sum: 'sum' },
      { header: 'Achievement %', key: 'achievementPct', width: 15, type: 'percent', sum: 'avg' },
      { header: 'Approval Status', key: 'approvalStatus', width: 24 }
    ],
    scPayrolls
  );

  addSheetTable(
    'Target Performance Breakdown',
    'Target Performance',
    [
      { header: 'Month', key: 'month', width: 12 },
      { header: 'Employee ID', key: 'employeeId', width: 15 },
      { header: 'Name', key: 'employeeName', width: 22 },
      { header: 'Role', key: 'role', width: 12 },
      { header: 'Manager ID', key: 'managerId', width: 14 },
      { header: 'Target Panels', key: 'effectiveTargetPanels', width: 15, type: 'int', sum: 'sum' },
      { header: 'Verified Completed', key: 'completedPanels', width: 18, type: 'int', sum: 'sum' },
      { header: 'Pending Verification', key: 'pendingPanels', width: 18, type: 'int', sum: 'sum' },
      { header: 'Rejected Panels', key: 'rejectedPanels', width: 15, type: 'int', sum: 'sum' },
      { header: 'Remaining Panels', key: 'remainingPanels', width: 16, type: 'int', sum: 'sum' },
      { header: 'Achievement %', key: 'achievementPct', width: 15, type: 'percent', sum: 'avg' },
      { header: 'Pace Status', key: 'statusLabel', width: 16 }
    ],
    scTargets
  );

  addSheetTable(
    'Solar Panel Installation Verifications',
    'Installation Verifications',
    [
      { header: 'Verification ID', key: 'verificationId', width: 20 },
      { header: 'Date', key: 'installationDate', width: 14 },
      { header: 'Customer ID', key: 'customerId', width: 16 },
      { header: 'Customer Name', key: 'customerName', width: 24 },
      { header: 'Worker ID', key: 'workerId', width: 14 },
      { header: 'Worker Name', key: 'workerName', width: 20 },
      { header: 'Manager ID', key: 'managerId', width: 14 },
      { header: 'Submitted Panels', key: 'panelsCount', width: 16, type: 'int', sum: 'sum' },
      { header: 'Verified Panels', key: 'panelsVerified', width: 16, type: 'int', sum: 'sum' },
      { header: 'Status', key: 'status', width: 14 },
      { header: 'Approved By', key: 'approvedByName', width: 18 },
      { header: 'Review Notes', key: 'reviewNotes', width: 28 }
    ],
    scVerifs
  );

  if (scope === 'owner') {
    const auditRows = [
      ...(adjustments || []).map((a) => ({
        month: a.month,
        recordType: `Adjustment (${a.direction})`,
        employeeId: a.employeeId,
        amount: a.amount,
        status: a.status,
        actor: a.reviewedByName || a.requestedByName || '—',
        reason: a.reason || '',
        timestamp: a.reviewedAt || a.createdAt || ''
      })),
      ...(approvals || []).map((ap) => ({
        month: ap.month,
        recordType: ap.action || 'Payroll Approval',
        employeeId: ap.employeeId,
        amount: ap.finalPayableSalary || 0,
        status: ap.status || 'Approved',
        actor: ap.approvedByName || 'Owner',
        reason: ap.notes || '',
        timestamp: ap.createdAt || ''
      }))
    ];

    addSheetTable(
      'Adjustments, Final Approvals & Audit History',
      'Audit & Approvals',
      [
        { header: 'Month', key: 'month', width: 12 },
        { header: 'Event Type', key: 'recordType', width: 22 },
        { header: 'Employee ID', key: 'employeeId', width: 16 },
        { header: 'Amount', key: 'amount', width: 16, type: 'currency', sum: 'sum' },
        { header: 'Status', key: 'status', width: 18 },
        { header: 'Authorized By', key: 'actor', width: 20 },
        { header: 'Documented Reason / Notes', key: 'reason', width: 38 },
        { header: 'Timestamp', key: 'timestamp', width: 24 }
      ],
      auditRows
    );
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const stamp = month || getCurrentISTMonth();
  return {
    buffer: Buffer.from(buffer),
    fileName: `MRS_SOLAR_Payroll_Performance_${stamp}_${scope.toUpperCase()}.xlsx`
  };
}

// ─── PAYROLL SCHEDULE, MANAGER SUBMISSION, AUTOMATED UPI PAYOUT & WEBHOOKS ────

export async function getPayrollScheduleConfig() {
  let cfg = null;
  try {
    cfg = await db.findOne('settings', { key: 'payroll_schedule' });
  } catch {}
  return {
    cutoffDayOfMonth: Number(cfg?.cutoffDayOfMonth ?? 28),
    payrollDayOfMonth: Number(cfg?.payrollDayOfMonth ?? 1),
    autoPrepareDrafts: cfg?.autoPrepareDrafts !== false,
    autoSendReminders: cfg?.autoSendReminders !== false,
    updatedAt: cfg?.updatedAt || null
  };
}

export async function updatePayrollScheduleConfig(updates = {}, actor = {}) {
  const existing = await db.findOne('settings', { key: 'payroll_schedule' }).catch(() => null);
  const nowIso = new Date().toISOString();
  const next = {
    key: 'payroll_schedule',
    cutoffDayOfMonth: Math.min(31, Math.max(1, Number(updates.cutoffDayOfMonth ?? existing?.cutoffDayOfMonth ?? 28))),
    payrollDayOfMonth: Math.min(28, Math.max(1, Number(updates.payrollDayOfMonth ?? existing?.payrollDayOfMonth ?? 1))),
    autoPrepareDrafts: updates.autoPrepareDrafts !== undefined ? Boolean(updates.autoPrepareDrafts) : existing?.autoPrepareDrafts !== false,
    autoSendReminders: updates.autoSendReminders !== undefined ? Boolean(updates.autoSendReminders) : existing?.autoSendReminders !== false,
    updatedBy: actor?.employeeId || actor?.username || 'admin',
    updatedAt: nowIso
  };
  if (existing) {
    return await db.updateOne('settings', { _id: existing._id }, next);
  }
  return await db.create('settings', { ...next, createdAt: nowIso });
}

/**
 * Evaluates Manager's comprehensive performance score using team installations,
 * worker performance, task completion rate, verification responsiveness & attendance.
 */
export async function computeManagerHolisticScore({ managerId, month }) {
  const [employees, tasks, verifications, attendance, targets] = await Promise.all([
    db.find('employees'),
    db.find('tasks'),
    db.find('installation_verifications'),
    db.find('attendance'),
    db.find('employee_monthly_targets', { month })
  ]);

  const teamWorkerIds = new Set(
    (employees || []).filter((e) => normalizeEmployeeRole(e.role) === 'worker' && e.managerId === managerId).map((e) => e.employeeId)
  );
  const teamTasks = (tasks || []).filter((t) => teamWorkerIds.has(t.assignedToId));
  const completedTasks = teamTasks.filter((t) => String(t.status) === 'Approved' || String(t.status) === 'Completed').length;
  const taskScore = teamTasks.length > 0 ? round2((completedTasks / teamTasks.length) * 100) : 95;

  const teamVerifs = (verifications || []).filter(
    (v) =>
      (v.installationMonth || String(v.installationDate || '').slice(0, 7)) === month &&
      (v.managerId === managerId || teamWorkerIds.has(v.workerId))
  );
  const reviewedVerifs = teamVerifs.filter((v) => v.status === 'Approved' || v.status === 'Rejected').length;
  const verificationScore = teamVerifs.length > 0 ? round2((reviewedVerifs / teamVerifs.length) * 100) : 100;

  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(getDaysInMonth(month)).padStart(2, '0')}`;
  const mgrAttendanceCount = new Set(
    (attendance || [])
      .filter((a) => a.employeeId === managerId && String(a.date || '').slice(0, 10) >= monthStart && String(a.date || '').slice(0, 10) <= monthEnd)
      .map((a) => String(a.date || '').slice(0, 10))
  ).size;
  const attendanceScore = mgrAttendanceCount > 0 ? Math.min(100, round2((mgrAttendanceCount / 22) * 100)) : 95;

  const mgrTarget = (targets || []).find((t) => t.employeeId === managerId);
  const teamAchPct = Number(mgrTarget?.achievementPct || 0);

  const managerialScore = round2(taskScore * 0.4 + verificationScore * 0.4 + attendanceScore * 0.2);

  return {
    teamAchievementPct: teamAchPct,
    taskManagementScore: taskScore,
    verificationSlaScore: verificationScore,
    attendanceScore,
    managerialScore
  };
}

/**
 * Manager prepares & submits complete team worker payroll to Owner while auto-calculating Manager's own salary.
 */
export async function submitManagerTeamPayroll({
  managerId,
  month = getCurrentISTMonth(),
  proposals = [],
  managerNotes = '',
  actor = {}
}) {
  const [employees, structures, leaves, attendance] = await Promise.all([
    db.find('employees'),
    ensureDefaultSalaryStructures(),
    db.find('leave_requests'),
    db.find('attendance')
  ]);

  const manager = (employees || []).find((e) => e.employeeId === managerId && normalizeEmployeeRole(e.role) === 'manager');
  if (!manager) {
    const err = new Error('Manager profile not found');
    err.statusCode = 404;
    throw err;
  }

  const assignedWorkers = deduplicateEmployees(employees || []).filter(
    (e) => normalizeEmployeeRole(e.role) === 'worker' && e.managerId === managerId
  );
  const assignedIds = new Set(assignedWorkers.map((w) => w.employeeId));

  // Verify manager does not modify own salary or out-of-team employees
  for (const prop of proposals || []) {
    if (prop.employeeId === managerId) {
      const err = new Error('Managers cannot propose or approve their own salary');
      err.statusCode = 403;
      throw err;
    }
    if (!assignedIds.has(prop.employeeId)) {
      const err = new Error(`Worker ${prop.employeeId} is not assigned to your team`);
      err.statusCode = 403;
      throw err;
    }
    if (Number(prop.proposedVariableBonus || 0) > 0 && (!prop.adjustmentReason || prop.adjustmentReason.trim().length < 4)) {
      const err = new Error(`A documented reason is required for variable pay bonus on worker ${prop.employeeId}`);
      err.statusCode = 400;
      throw err;
    }
  }

  const mgrMetrics = await computeManagerHolisticScore({ managerId, month });

  // Generate fresh draft performance & payroll records for assigned workers + manager
  await generateMonthlyPerformanceAndDraftPayroll({
    month,
    employeeIds: [...Array.from(assignedIds), managerId],
    managerEvaluationScores: { [managerId]: mgrMetrics.managerialScore },
    actor,
    suppressNotifications: true
  });

  const [payrolls, upiRecords] = await Promise.all([
    db.find('payroll_records', { month }),
    db.find('employee_upi_details')
  ]);

  const proposalMap = new Map((proposals || []).map((p) => [p.employeeId, p]));
  const upiByEmp = new Map((upiRecords || []).map((u) => [u.employeeId, u]));
  const nowIso = new Date().toISOString();
  const submittedWorkerPayrolls = [];

  for (const w of assignedWorkers) {
    const payRec = (payrolls || []).find((p) => p.employeeId === w.employeeId);
    if (!payRec || payRec.isLocked) continue;

    const prop = proposalMap.get(w.employeeId);
    if (prop && Number(prop.proposedVariableBonus || 0) > 0) {
      // Create documented variable bonus adjustment if not already identical this round
      const adj = await db.create('payroll_adjustments', {
        adjustmentId: `MGRADJ-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: payRec.payrollId,
        month,
        employeeId: w.employeeId,
        employeeName: w.fullName || w.employeeId,
        adjustmentType: 'incentive',
        direction: 'addition',
        amount: Number(prop.proposedVariableBonus),
        reason: prop.adjustmentReason.trim(),
        formulaNote: 'Manager Team Payroll Performance Policy Proposal',
        legalBasis: 'Policy Performance Incentive',
        status: 'Approved', // Policy-bounded positive incentive proposed by manager; Owner retains final Approve & Pay lock!
        isManagerProposedPolicyBonus: true,
        isPostLockCorrection: false,
        requestedById: managerId,
        requestedByName: manager.fullName || managerId,
        requestedByRole: 'manager',
        reviewedById: managerId,
        reviewedByName: `${manager.fullName || managerId} (Policy Bonus)`,
        reviewedAt: nowIso,
        reviewNotes: prop.managerNotes || 'Included in manager team payroll submission',
        createdAt: nowIso
      });
    }

    // Recompute compliant breakdown so proposed additions are factored accurately & wage floor enforced
    const allAdjs = await db.find('payroll_adjustments', { payrollId: payRec.payrollId });
    const structure = resolveSalaryStructure(w, month, structures);
    const exc = evaluateMonthExceptions({ employee: w, month, leaves, attendance });
    const targetRec = await db.findOne('employee_monthly_targets', { month, employeeId: w.employeeId });
    const breakdown = computeEmployeePayrollBreakdown({
      employee: w,
      month,
      structure,
      targetRecord: targetRec || { effectiveTargetPanels: payRec.targetPanels, completedPanels: payRec.completedPanels },
      monthExceptions: exc,
      adjustments: allAdjs || []
    });

    const updatedPay = await db.updateOne(
      'payroll_records',
      { _id: payRec._id },
      {
        earnedFixedWages: breakdown.earnedFixedWages,
        performanceIncentive: breakdown.performanceIncentive,
        approvedAdditionsTotal: breakdown.approvedAdditionsTotal,
        approvedDeductionsApplied: breakdown.approvedDeductionsApplied,
        finalPayableSalary: breakdown.finalPayableSalary,
        proposedSalary: breakdown.finalPayableSalary,
        proposedVariableBonus: Number(prop?.proposedVariableBonus || 0),
        managerSubmittedAt: nowIso,
        managerSubmittedById: managerId,
        managerProposalNotes: prop?.managerNotes || managerNotes || 'Prepared and verified by Manager',
        approvalStatus: 'Submitted by Manager',
        calculationFormula: breakdown.calculationFormula,
        complianceNote: breakdown.complianceNote,
        upiVerified: upiByEmp.get(w.employeeId)?.verificationStatus === 'VERIFIED',
        updatedAt: nowIso
      }
    );
    submittedWorkerPayrolls.push(updatedPay);
  }

  // Separately update/prepare Manager's own monthly salary record
  const mgrPayroll = (payrolls || []).find((p) => p.employeeId === managerId);
  let updatedMgrPayroll = mgrPayroll;
  if (mgrPayroll && !mgrPayroll.isLocked) {
    updatedMgrPayroll = await db.updateOne(
      'payroll_records',
      { _id: mgrPayroll._id },
      {
        managerialScore: mgrMetrics.managerialScore,
        taskManagementScore: mgrMetrics.taskManagementScore,
        verificationSlaScore: mgrMetrics.verificationSlaScore,
        attendanceScore: mgrMetrics.attendanceScore,
        approvalStatus: 'Awaiting Owner Authorization',
        upiVerified: upiByEmp.get(managerId)?.verificationStatus === 'VERIFIED',
        updatedAt: nowIso
      }
    );
  }

  const teamTotal = round2(submittedWorkerPayrolls.reduce((s, p) => s + (Number(p.finalPayableSalary) || 0), 0));
  const consolidatedTotal = round2(teamTotal + (Number(updatedMgrPayroll?.finalPayableSalary) || 0));

  const batch = await db.create('payroll_batches', {
    batchId: `MGRBAT-${month}-${managerId}-${Date.now().toString().slice(-4)}`,
    batchType: 'MANAGER_TEAM_SUBMISSION',
    month,
    managerId,
    managerName: manager.fullName || managerId,
    workerCount: submittedWorkerPayrolls.length,
    workerTotalAmount: teamTotal,
    managerSalaryAmount: Number(updatedMgrPayroll?.finalPayableSalary || 0),
    consolidatedTotalAmount: consolidatedTotal,
    notes: managerNotes || 'Monthly team payroll verified & submitted for Owner authorization',
    status: 'Awaiting Owner Approval',
    submittedAt: nowIso,
    createdAt: nowIso
  });

  // Notifications for Manager & Owner
  await emitDeduplicatedNotification({
    dedupeKey: `MGR_PAYROLL_SUBMITTED:${batch.batchId}`,
    recipientId: managerId,
    role: 'manager',
    type: 'WORKER_PAYROLL_SUBMITTED',
    title: `Team Payroll Submitted (${month})`,
    message: `Submitted ${submittedWorkerPayrolls.length} worker salaries totaling ₹${teamTotal.toLocaleString('en-IN')} to Owner for approval.`,
    metadata: { month, batchId: batch.batchId, workerCount: submittedWorkerPayrolls.length, teamTotal }
  });

  if (updatedMgrPayroll) {
    await emitDeduplicatedNotification({
      dedupeKey: `MGR_OWN_SALARY_CALC:${month}:${managerId}:${nowIso.slice(0, 10)}`,
      recipientId: managerId,
      role: 'manager',
      type: 'MANAGER_OWN_SALARY_CALCULATED',
      title: `Your Manager Salary Calculated (${month})`,
      message: `Team Score: ${mgrMetrics.teamAchievementPct}% | Managerial Evaluation: ${mgrMetrics.managerialScore}% | Proposed Salary: ₹${Number(updatedMgrPayroll.finalPayableSalary).toLocaleString('en-IN')}.`,
      metadata: { month, managerSalary: updatedMgrPayroll.finalPayableSalary, ...mgrMetrics }
    });
  }

  await emitDeduplicatedNotification({
    dedupeKey: `OWNER_PAYROLL_READY:${month}:${managerId}:${nowIso.slice(0, 10)}`,
    recipientId: 'ADMIN',
    role: 'admin',
    type: 'PAYROLL_READY_FOR_APPROVAL',
    title: `Payroll Ready for Approval (${month})`,
    message: `${manager.fullName} submitted team payroll (${submittedWorkerPayrolls.length} workers + Manager). Consolidated total: ₹${consolidatedTotal.toLocaleString('en-IN')}. Click "Approve & Pay" in Owner Portal.`,
    metadata: { month, batchId: batch.batchId, totalAmount: consolidatedTotal }
  });

  await emitDeduplicatedNotification({
    dedupeKey: `OWNER_TOTAL_AMOUNT:${month}:${nowIso.slice(0, 10)}`,
    recipientId: 'ADMIN',
    role: 'admin',
    type: 'TOTAL_PAYROLL_AMOUNT',
    title: `Consolidated Monthly Payroll Total: ₹${consolidatedTotal.toLocaleString('en-IN')} (${month})`,
    message: `Ensure sufficient company payout funds are available before authorizing monthly salary disbursement for ${month}.`,
    metadata: { month, totalAmount: consolidatedTotal }
  });

  return { batch, workerPayrolls: submittedWorkerPayrolls, managerPayroll: updatedMgrPayroll, managerMetrics: mgrMetrics };
}

/**
 * Owner One-Click "Approve & Pay Monthly Salaries":
 * Authorizes eligible salaries, verifies company funds, initiates idempotent UPI payouts via configured provider,
 * never marks Paid without provider confirmation, and dispatches all completion/failure alerts.
 */
export async function approveAndPayMonthlyPayroll({
  month = getCurrentISTMonth(),
  payrollIds = null,
  employeeIds = null,
  requireAsyncWebhook = false,
  approvalNotes = 'Authorized via Owner Approve & Pay Monthly Salaries',
  actor = { employeeId: 'ADMIN', fullName: 'Owner', role: 'admin' }
} = {}) {
  const isScopedByEmployees =
    Array.isArray(employeeIds) && employeeIds.length > 0 && (!Array.isArray(payrollIds) || payrollIds.length === 0);
  const monthLockKey = `PAY_MONTH_${month}`;
  const lockKey = isScopedByEmployees ? `${monthLockKey}_${employeeIds.join(',')}` : monthLockKey;
  if (inFlightBatchPayments.has(monthLockKey) || inFlightBatchPayments.has(lockKey)) {
    const err = new Error(`Payout batch for ${month} is already executing. Duplicate concurrent payout blocked.`);
    err.statusCode = 409;
    throw err;
  }

  inFlightBatchPayments.set(lockKey, Date.now());
  try {
    // Ensure all targeted employees have calculated payroll records cleanly first
    await generateMonthlyPerformanceAndDraftPayroll({
      month,
      employeeIds: isScopedByEmployees ? employeeIds : null,
      actor,
      suppressNotifications: true
    });

    const [cfg, payrolls, upiList, existingTxns, employees, users] = await Promise.all([
      getPayoutProviderConfig(),
      db.find('payroll_records', { month }),
      db.find('employee_upi_details'),
      db.find('payout_transactions', { month }),
      db.find('employees'),
      db.find('users')
    ]);

    const filterIds = Array.isArray(payrollIds) && payrollIds.length > 0 ? new Set(payrollIds) : null;
    const employeeFilterIds = Array.isArray(employeeIds) && employeeIds.length > 0 ? new Set(employeeIds) : null;
    const upiByEmp = new Map((upiList || []).map((u) => [u.employeeId, u]));
    const empById = new Map((employees || []).map((e) => [e.employeeId, e]));
    const userByEmpId = new Map((users || []).filter((u) => u.employeeId).map((u) => [u.employeeId, u]));

    const eligible = (payrolls || []).filter((p) => {
      if (filterIds && !filterIds.has(p.payrollId) && !filterIds.has(p._id)) return false;
      if (employeeFilterIds && !employeeFilterIds.has(p.employeeId)) return false;
      if (p.paymentStatus === 'Paid' || p.paymentStatus === 'Payment Processing') return false;
      const activeTxn = (existingTxns || []).find(
        (t) => t.payrollId === p.payrollId && (t.status === 'SUCCESS' || t.status === 'PROCESSING')
      );
      if (activeTxn) return false;
      return Number(p.finalPayableSalary || 0) > 0;
    });

    if (eligible.length === 0) {
      return {
        ok: true,
        alreadySettled: true,
        message: `All eligible payroll records for ${month} are already Paid or Processing.`,
        summary: { paidCount: 0, processingCount: 0, failedCount: 0, awaitingUpiCount: 0, totalDisbursed: 0 }
      };
    }

    const totalRequired = round2(eligible.reduce((s, p) => s + (Number(p.finalPayableSalary) || 0), 0));
    const balanceInfo = await getCompanyPayoutBalance(cfg);

    if (balanceInfo.availableBalance < totalRequired) {
      await emitDeduplicatedNotification({
        dedupeKey: `INSUFFICIENT_FUNDS:${month}:${new Date().toISOString().slice(0, 13)}`,
        recipientId: 'ADMIN',
        role: 'admin',
        type: 'INSUFFICIENT_FUNDS_WARNING',
        title: `Insufficient Funds for ${month} Payroll`,
        message: `Required payroll total: ₹${totalRequired.toLocaleString('en-IN')} | Available payout account balance: ₹${Number(balanceInfo.availableBalance).toLocaleString('en-IN')}. Add funds before re-running Approve & Pay.`,
        metadata: { month, requiredAmount: totalRequired, availableBalance: balanceInfo.availableBalance }
      });

      return {
        ok: false,
        insufficientFunds: true,
        message: `Insufficient company payout balance (Available: ₹${Number(balanceInfo.availableBalance).toLocaleString('en-IN')}, Required: ₹${totalRequired.toLocaleString('en-IN')}).`,
        availableBalance: balanceInfo.availableBalance,
        requiredAmount: totalRequired,
        deficit: round2(totalRequired - balanceInfo.availableBalance)
      };
    }

    const nowIso = new Date().toISOString();
    const batchId = `PAYBAT-${month}-${Date.now().toString().slice(-6)}`;
    const results = [];
    let paidCount = 0;
    let processingCount = 0;
    let failedCount = 0;
    let awaitingUpiCount = 0;
    let totalDisbursed = 0;
    let currentBalance = Number(balanceInfo.availableBalance);

    for (const pay of eligible) {
      // 1. Approve & lock salary record first cleanly
      const approvedPay = await db.updateOne(
        'payroll_records',
        { _id: pay._id },
        {
          approvalStatus: 'Approved',
          isLocked: true,
          lockedAt: nowIso,
          approvedById: actor.employeeId || actor.username || 'ADMIN',
          approvedByName: actor.fullName || actor.username || 'Owner',
          approvedAt: nowIso,
          approvalNotes
        }
      );

      await db.create('payroll_approvals', {
        approvalId: `APR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: pay.payrollId,
        batchId,
        month,
        employeeId: pay.employeeId,
        employeeName: pay.employeeName,
        action: 'APPROVE_AND_PAY_AUTHORIZED',
        status: 'Approved',
        finalPayableSalary: pay.finalPayableSalary,
        approvedById: actor.employeeId || 'ADMIN',
        approvedByName: actor.fullName || 'Owner',
        notes: approvalNotes,
        createdAt: nowIso
      });

      const normRole = normalizeEmployeeRole(pay.role);
      const emp = empById.get(pay.employeeId);
      const empEmail = emp?.email || userByEmpId.get(pay.employeeId)?.email;

      await emitDeduplicatedNotification({
        dedupeKey: `SAL_APP:${pay.payrollId}:${nowIso.slice(0, 16)}`,
        recipientId: pay.employeeId,
        role: normRole,
        type: 'SALARY_APPROVED',
        title: `Salary Approved for ${month}`,
        message: `Owner authorized your ${month} salary of ₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')}.`,
        metadata: { month, payrollId: pay.payrollId, amount: pay.finalPayableSalary }
      });

      const upiRec = upiByEmp.get(pay.employeeId);
      if (!upiRec || upiRec.verificationStatus !== 'VERIFIED' || !upiRec.encryptedVpa) {
        await db.updateOne('payroll_records', { _id: approvedPay._id }, { paymentStatus: 'Awaiting Verified UPI' });
        awaitingUpiCount++;
        results.push({ employeeId: pay.employeeId, employeeName: pay.employeeName, status: 'AWAITING_UPI', amount: pay.finalPayableSalary });
        continue;
      }

      const decryptedVpa = decryptUpiVpa(upiRec.encryptedVpa);
      const txnId = `TXN-${month.replace('-', '')}-${pay.employeeId}-${Date.now().toString().slice(-5)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const priorAttempts = (existingTxns || []).filter((t) => t.payrollId === pay.payrollId).length;
      const idempotencyKey = `IDEM-${pay.payrollId}-ATTEMPT-${priorAttempts + 1}`;

      const providerRes = await initiateUpiPayout({
        transactionId: txnId,
        idempotencyKey,
        vpa: decryptedVpa,
        beneficiaryName: upiRec.verifiedName || pay.employeeName,
        employeeId: pay.employeeId,
        fundAccountId: upiRec.fundAccountId || null,
        amountInr: pay.finalPayableSalary,
        month,
        config: cfg,
        requireAsyncWebhook
      });

      const txnRecord = await db.create('payout_transactions', {
        transactionId: txnId,
        batchId,
        idempotencyKey,
        payrollId: pay.payrollId,
        month,
        employeeId: pay.employeeId,
        employeeName: pay.employeeName,
        role: normRole,
        maskedVpa: upiRec.maskedVpa || maskUpiVpa(decryptedVpa),
        amount: Number(pay.finalPayableSalary),
        provider: providerRes.provider || cfg.effectiveChannel,
        providerPayoutId: providerRes.providerPayoutId || null,
        status: providerRes.status,
        utr: providerRes.utr || null,
        failureCode: providerRes.failureCode || null,
        failureReason: providerRes.failureReason || null,
        providerConfirmed: Boolean(providerRes.providerConfirmed),
        initiatedById: actor.employeeId || 'ADMIN',
        initiatedAt: nowIso,
        settledAt: providerRes.providerConfirmed && providerRes.status === 'SUCCESS' ? nowIso : null,
        createdAt: nowIso,
        updatedAt: nowIso
      });

      if (providerRes.providerConfirmed && providerRes.status === 'SUCCESS') {
        await db.updateOne(
          'payroll_records',
          { _id: approvedPay._id },
          {
            paymentStatus: 'Paid',
            paymentDate: nowIso,
            upiTransactionRef: providerRes.utr,
            lastTransactionId: txnId,
            payoutProvider: txnRecord.provider
          }
        );
        paidCount++;
        totalDisbursed += Number(pay.finalPayableSalary);
        currentBalance = Math.max(0, round2(currentBalance - Number(pay.finalPayableSalary)));

        await emitDeduplicatedNotification({
          dedupeKey: `SAL_CREDITED:${txnId}`,
          recipientId: pay.employeeId,
          role: normRole,
          type: 'SALARY_CREDITED',
          title: `Salary Credited via UPI (${month})`,
          message: `₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')} credited to ${txnRecord.maskedVpa}. UPI Ref: ${providerRes.utr}.`,
          metadata: { month, amount: pay.finalPayableSalary, utr: providerRes.utr, maskedVpa: txnRecord.maskedVpa },
          emailOptions: empEmail ? { to: empEmail, recipientName: pay.employeeName } : null
        });
      } else if (providerRes.status === 'PROCESSING') {
        await db.updateOne(
          'payroll_records',
          { _id: approvedPay._id },
          { paymentStatus: 'Payment Processing', lastTransactionId: txnId, payoutProvider: txnRecord.provider }
        );
        processingCount++;
      } else {
        const failStatus = providerRes.status === 'REVERSED' ? 'Reversed' : 'Failed';
        await db.updateOne(
          'payroll_records',
          { _id: approvedPay._id },
          {
            paymentStatus: failStatus,
            lastTransactionId: txnId,
            lastFailureReason: providerRes.failureReason || 'Payout failed',
            payoutProvider: txnRecord.provider
          }
        );
        failedCount++;

        await emitDeduplicatedNotification({
          dedupeKey: `PAY_FAIL:${txnId}`,
          recipientId: pay.employeeId,
          role: normRole,
          type: 'PAYMENT_FAILED',
          title: `Salary UPI Payout ${failStatus} (${month})`,
          message: `Salary payout of ₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')} failed (${providerRes.failureReason}). Please verify your UPI ID or contact Payroll.`,
          metadata: { month, transactionId: txnId, reason: providerRes.failureReason }
        });

        await emitDeduplicatedNotification({
          dedupeKey: `OWNER_PAY_FAIL:${txnId}`,
          recipientId: 'ADMIN',
          role: 'admin',
          type: 'FAILED_PAYOUT_ALERT',
          title: `Failed Salary Payout: ${pay.employeeName}`,
          message: `Payout ${txnId} (₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')}) failed: ${providerRes.failureReason}. You can retry safely from Payroll Control.`,
          metadata: { month, transactionId: txnId, employeeId: pay.employeeId, reason: providerRes.failureReason }
        });
      }

      results.push({
        employeeId: pay.employeeId,
        employeeName: pay.employeeName,
        transactionId: txnId,
        status: providerRes.status,
        utr: providerRes.utr || null,
        amount: pay.finalPayableSalary,
        failureReason: providerRes.failureReason || null
      });
    }

    // Update sandbox ledger balance cleanly when using sandbox channel
    if (cfg.effectiveChannel === 'sandbox' && totalDisbursed > 0) {
      const existingSetting = await db.findOne('settings', { key: 'payout_provider' });
      if (existingSetting) {
        await db.updateOne('settings', { _id: existingSetting._id }, { sandboxBalance: currentBalance, updatedAt: nowIso });
      }
    }

    const batch = await db.create('payroll_batches', {
      batchId,
      batchType: 'OWNER_APPROVE_AND_PAY',
      month,
      provider: cfg.effectiveChannel,
      totalRequested: eligible.length,
      paidCount,
      processingCount,
      failedCount,
      awaitingUpiCount,
      totalDisbursed: round2(totalDisbursed),
      authorizedById: actor.employeeId || 'ADMIN',
      authorizedByName: actor.fullName || 'Owner',
      notes: approvalNotes,
      createdAt: nowIso
    });

    await emitDeduplicatedNotification({
      dedupeKey: `PAYROLL_REPORT_COMPLETE:${batchId}`,
      recipientId: 'ADMIN',
      role: 'admin',
      type: 'PAYROLL_COMPLETION_REPORT',
      title: `Payroll Payout Report (${month})`,
      message: `Paid: ${paidCount} | Processing: ${processingCount} | Failed: ${failedCount} | Awaiting UPI: ${awaitingUpiCount}. Total Paid: ₹${round2(totalDisbursed).toLocaleString('en-IN')}.`,
      metadata: { batchId, month, paidCount, processingCount, failedCount, awaitingUpiCount, totalDisbursed: round2(totalDisbursed) }
    });

    const summaryMessage =
      paidCount === 0 && processingCount === 0 && failedCount === 0 && awaitingUpiCount > 0
        ? `${awaitingUpiCount} employee(s) approved, awaiting verified UPI ID. Click Pay / Set UPI on an employee row to enter their UPI ID and disburse.`
        : `Paid: ${paidCount}, Processing: ${processingCount}, Failed: ${failedCount}, Awaiting UPI: ${awaitingUpiCount}, Total Paid: ₹${round2(totalDisbursed).toLocaleString('en-IN')}`;

    return {
      ok: true,
      message: summaryMessage,
      awaitingUpiOnly: paidCount === 0 && processingCount === 0 && failedCount === 0 && awaitingUpiCount > 0,
      batch,
      results,
      summary: { paidCount, processingCount, failedCount, awaitingUpiCount, totalDisbursed: round2(totalDisbursed), remainingBalance: currentBalance }
    };
  } finally {
    inFlightBatchPayments.delete(lockKey);
  }
}

/**
 * Safely retries a FAILED or REVERSED transaction using a new idempotency key without risking double payouts.
 */
export async function retryPayoutTransaction({ transactionId, actor = {}, requireAsyncWebhook = false }) {
  const prevTxn =
    (await db.findOne('payout_transactions', { transactionId })) ||
    (await db.findOne('payout_transactions', { _id: transactionId }));

  if (!prevTxn) {
    const err = new Error('Payout transaction not found');
    err.statusCode = 404;
    throw err;
  }

  if (prevTxn.status === 'SUCCESS' || prevTxn.status === 'PROCESSING') {
    const err = new Error(`Cannot retry transaction in "${prevTxn.status}" state (duplicate payout protection)`);
    err.statusCode = 409;
    throw err;
  }

  const pay = await db.findOne('payroll_records', { payrollId: prevTxn.payrollId });
  if (!pay) {
    const err = new Error('Associated payroll record not found');
    err.statusCode = 404;
    throw err;
  }
  if (pay.paymentStatus === 'Paid' || pay.paymentStatus === 'Payment Processing') {
    const err = new Error(`Payroll is already "${pay.paymentStatus}"`);
    err.statusCode = 409;
    throw err;
  }

  const [cfg, upiRec, balanceInfo] = await Promise.all([
    getPayoutProviderConfig(),
    db.findOne('employee_upi_details', { employeeId: pay.employeeId }),
    getCompanyPayoutBalance()
  ]);

  if (!upiRec || upiRec.verificationStatus !== 'VERIFIED' || !upiRec.encryptedVpa) {
    const err = new Error('Worker/Manager must register and verify a valid UPI ID before retry');
    err.statusCode = 400;
    throw err;
  }

  if (balanceInfo.availableBalance < Number(pay.finalPayableSalary)) {
    await emitDeduplicatedNotification({
      dedupeKey: `INSUFFICIENT_RETRY:${pay.payrollId}:${new Date().toISOString().slice(0, 13)}`,
      recipientId: 'ADMIN',
      role: 'admin',
      type: 'INSUFFICIENT_FUNDS_WARNING',
      title: `Insufficient Funds for Retry (${pay.employeeName})`,
      message: `Available: ₹${balanceInfo.availableBalance}, Required: ₹${pay.finalPayableSalary}`,
      metadata: { payrollId: pay.payrollId }
    });
    const err = new Error('Insufficient company payout balance to retry payment');
    err.statusCode = 400;
    throw err;
  }

  const decryptedVpa = decryptUpiVpa(upiRec.encryptedVpa);
  const nowIso = new Date().toISOString();
  const retryNum = Number(prevTxn.retryAttempt || 0) + 1;
  const newTxnId = `TXN-${pay.month.replace('-', '')}-${pay.employeeId}-R${retryNum}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const idempotencyKey = `IDEM-${pay.payrollId}-RETRY-${retryNum}-${Date.now()}`;

  const providerRes = await initiateUpiPayout({
    transactionId: newTxnId,
    idempotencyKey,
    vpa: decryptedVpa,
    beneficiaryName: upiRec.verifiedName || pay.employeeName,
    employeeId: pay.employeeId,
    fundAccountId: upiRec.fundAccountId || null,
    amountInr: pay.finalPayableSalary,
    month: pay.month,
    config: cfg,
    requireAsyncWebhook
  });

  const newTxn = await db.create('payout_transactions', {
    transactionId: newTxnId,
    retryOfTransactionId: prevTxn.transactionId,
    retryAttempt: retryNum,
    batchId: prevTxn.batchId || null,
    idempotencyKey,
    payrollId: pay.payrollId,
    month: pay.month,
    employeeId: pay.employeeId,
    employeeName: pay.employeeName,
    role: pay.role,
    maskedVpa: upiRec.maskedVpa || maskUpiVpa(decryptedVpa),
    amount: Number(pay.finalPayableSalary),
    provider: providerRes.provider || cfg.effectiveChannel,
    providerPayoutId: providerRes.providerPayoutId || null,
    status: providerRes.status,
    utr: providerRes.utr || null,
    failureCode: providerRes.failureCode || null,
    failureReason: providerRes.failureReason || null,
    providerConfirmed: Boolean(providerRes.providerConfirmed),
    initiatedById: actor.employeeId || 'ADMIN',
    initiatedAt: nowIso,
    settledAt: providerRes.providerConfirmed && providerRes.status === 'SUCCESS' ? nowIso : null,
    createdAt: nowIso,
    updatedAt: nowIso
  });

  if (providerRes.providerConfirmed && providerRes.status === 'SUCCESS') {
    await db.updateOne(
      'payroll_records',
      { _id: pay._id },
      {
        paymentStatus: 'Paid',
        paymentDate: nowIso,
        upiTransactionRef: providerRes.utr,
        lastTransactionId: newTxnId,
        lastFailureReason: null
      }
    );

    if (cfg.effectiveChannel === 'sandbox') {
      const s = await db.findOne('settings', { key: 'payout_provider' });
      if (s) {
        await db.updateOne('settings', { _id: s._id }, { sandboxBalance: Math.max(0, Number(balanceInfo.availableBalance) - Number(pay.finalPayableSalary)) });
      }
    }

    await emitDeduplicatedNotification({
      dedupeKey: `SAL_CREDITED:${newTxnId}`,
      recipientId: pay.employeeId,
      role: normalizeEmployeeRole(pay.role),
      type: 'SALARY_CREDITED',
      title: `Salary Credited via UPI (${pay.month})`,
      message: `Retry succeeded: ₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')} credited to ${newTxn.maskedVpa}. UTR: ${providerRes.utr}.`,
      metadata: { month: pay.month, utr: providerRes.utr, transactionId: newTxnId }
    });
  } else if (providerRes.status === 'PROCESSING') {
    await db.updateOne('payroll_records', { _id: pay._id }, { paymentStatus: 'Payment Processing', lastTransactionId: newTxnId });
  } else {
    await db.updateOne(
      'payroll_records',
      { _id: pay._id },
      { paymentStatus: providerRes.status === 'REVERSED' ? 'Reversed' : 'Failed', lastTransactionId: newTxnId, lastFailureReason: providerRes.failureReason }
    );
  }

  return { transaction: newTxn, payroll: await db.findOne('payroll_records', { payrollId: pay.payrollId }) };
}

/**
 * Reconciles verified payout provider webhooks (Cashfree V2 / RazorpayX / Sandbox) into payout_transactions & payroll_records.
 */
export async function reconcilePayoutWebhookEvent({
  provider = 'sandbox',
  payload = {},
  signatureValid = true
}) {
  const nowIso = new Date().toISOString();
  const eventType = String(
    payload.type || payload.event || payload.eventType || 'UNKNOWN'
  );
  const txnRef =
    payload.transactionId ||
    payload.data?.transfer_id ||
    payload.payload?.payout?.entity?.reference_id ||
    payload.providerPayoutId ||
    payload.data?.cf_transfer_id ||
    payload.payload?.payout?.entity?.id ||
    null;

  const eventId = payload.eventId || payload.id || `${eventType}:${txnRef || Date.now()}`;
  const logRec = await db.create('payout_webhook_logs', {
    webhookLogId: `WHK-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    provider,
    eventId,
    eventType,
    transactionId: txnRef,
    signatureValid: Boolean(signatureValid),
    status: signatureValid ? 'RECEIVED' : 'REJECTED_SIGNATURE',
    payloadSummary: {
      eventType,
      transactionId: txnRef,
      utr: payload.utr || payload.data?.transfer_utr || payload.payload?.payout?.entity?.utr || null,
      status: payload.status || payload.data?.status || payload.payload?.payout?.entity?.status || null
    },
    receivedAt: nowIso
  });

  if (!signatureValid) {
    return { reconciled: false, reason: 'Invalid cryptographic webhook signature', webhookLog: logRec };
  }

  const txn = txnRef
    ? (await db.findOne('payout_transactions', { transactionId: txnRef })) ||
      (await db.findOne('payout_transactions', { providerPayoutId: txnRef }))
    : null;

  if (!txn) {
    await db.updateOne('payout_webhook_logs', { _id: logRec._id }, { status: 'UNMATCHED_TRANSACTION' });
    return { reconciled: false, reason: 'Matching payout transaction not found', webhookLog: logRec };
  }

  const normalizedType = eventType.toUpperCase();
  const entityStatus = String(payload.status || payload.data?.status || payload.payload?.payout?.entity?.status || '').toUpperCase();
  const utr = payload.utr || payload.data?.transfer_utr || payload.payload?.payout?.entity?.utr || `UTRWHK${Date.now().toString().slice(-7)}`;
  const failReason = payload.reason || payload.failureReason || payload.data?.status_description || payload.payload?.payout?.entity?.failure_reason || 'Transaction failed or reversed';

  let outcome = null;
  if (normalizedType.includes('SUCCESS') || normalizedType === 'PAYOUT.PROCESSED' || entityStatus === 'SUCCESS' || entityStatus === 'PROCESSED') {
    outcome = 'SUCCESS';
  } else if (normalizedType.includes('REVERS') || entityStatus === 'REVERSED') {
    outcome = 'REVERSED';
  } else if (normalizedType.includes('FAIL') || entityStatus === 'FAILED') {
    outcome = 'FAILED';
  }

  if (!outcome) {
    await db.updateOne('payout_webhook_logs', { _id: logRec._id }, { status: 'IGNORED_NON_TERMINAL' });
    return { reconciled: true, ignored: true, webhookLog: logRec, transaction: txn };
  }

  // Idempotent guard: already finalized with same terminal status
  if (txn.status === outcome && txn.providerConfirmed) {
    await db.updateOne('payout_webhook_logs', { _id: logRec._id }, { status: 'DUPLICATE_EVENT_IGNORED' });
    return { reconciled: true, duplicate: true, transaction: txn, webhookLog: logRec };
  }

  const updatedTxn = await db.updateOne(
    'payout_transactions',
    { _id: txn._id },
    {
      status: outcome,
      utr: outcome === 'SUCCESS' ? utr : txn.utr,
      failureReason: outcome === 'SUCCESS' ? null : failReason,
      providerConfirmed: outcome === 'SUCCESS',
      settledAt: outcome === 'SUCCESS' ? nowIso : txn.settledAt,
      webhookReceivedAt: nowIso,
      updatedAt: nowIso
    }
  );

  const pay = await db.findOne('payroll_records', { payrollId: txn.payrollId });
  if (pay) {
    if (outcome === 'SUCCESS') {
      await db.updateOne(
        'payroll_records',
        { _id: pay._id },
        {
          paymentStatus: 'Paid',
          paymentDate: nowIso,
          upiTransactionRef: utr,
          lastTransactionId: txn.transactionId
        }
      );

      // Deduct sandbox balance if transitioning from async PROCESSING -> SUCCESS
      if (txn.provider === 'sandbox' && txn.status === 'PROCESSING') {
        const s = await db.findOne('settings', { key: 'payout_provider' });
        if (s && s.sandboxBalance !== undefined) {
          await db.updateOne('settings', { _id: s._id }, { sandboxBalance: Math.max(0, Number(s.sandboxBalance) - Number(txn.amount)) });
        }
      }

      await emitDeduplicatedNotification({
        dedupeKey: `SAL_CREDITED_WHK:${txn.transactionId}`,
        recipientId: pay.employeeId,
        role: normalizeEmployeeRole(pay.role),
        type: 'SALARY_CREDITED',
        title: `Salary Credited via UPI (${pay.month})`,
        message: `₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')} credited to ${txn.maskedVpa}. UTR: ${utr}.`,
        metadata: { month: pay.month, utr, transactionId: txn.transactionId }
      });
    } else {
      const nextPayStatus = outcome === 'REVERSED' ? 'Reversed' : 'Failed';
      await db.updateOne(
        'payroll_records',
        { _id: pay._id },
        {
          paymentStatus: nextPayStatus,
          lastFailureReason: failReason,
          lastTransactionId: txn.transactionId
        }
      );

      await emitDeduplicatedNotification({
        dedupeKey: `PAY_FAIL_WHK:${txn.transactionId}:${outcome}`,
        recipientId: pay.employeeId,
        role: normalizeEmployeeRole(pay.role),
        type: 'PAYMENT_FAILED',
        title: `Salary UPI Payout ${nextPayStatus} (${pay.month})`,
        message: `Payout ${txn.transactionId} status: ${nextPayStatus}. Reason: ${failReason}.`,
        metadata: { month: pay.month, transactionId: txn.transactionId, reason: failReason }
      });

      await emitDeduplicatedNotification({
        dedupeKey: `OWNER_FAIL_WHK:${txn.transactionId}:${outcome}`,
        recipientId: 'ADMIN',
        role: 'admin',
        type: 'FAILED_PAYOUT_ALERT',
        title: `Webhook Alert: Payout ${nextPayStatus} (${pay.employeeName})`,
        message: `Payout ${txn.transactionId} (₹${Number(pay.finalPayableSalary).toLocaleString('en-IN')}) returned ${nextPayStatus}: ${failReason}.`,
        metadata: { month: pay.month, transactionId: txn.transactionId, reason: failReason }
      });
    }
  }

  await db.updateOne('payout_webhook_logs', { _id: logRec._id }, { status: 'RECONCILED' });
  return { reconciled: true, outcome, transaction: updatedTxn, webhookLog: logRec };
}

/**
 * Evaluates scheduled payroll preparation reminders & draft creation against Owner-configured dates.
 */
export async function evaluateScheduledPayrollCycle(checkDate = new Date(), { force = false } = {}) {
  const istDate = getISTDateString(checkDate);
  const currentMonth = istDate.slice(0, 7);
  const dayOfMonth = Number(istDate.slice(8, 10)) || 1;
  const sched = await getPayrollScheduleConfig();

  const actions = [];
  if (sched.autoSendReminders && (force || dayOfMonth === sched.cutoffDayOfMonth || dayOfMonth === Math.max(1, sched.cutoffDayOfMonth - 1))) {
    const employees = await db.find('employees');
    const managers = (employees || []).filter((e) => normalizeEmployeeRole(e.role) === 'manager' && isEmployeeActive(e));
    for (const mgr of managers) {
      await emitDeduplicatedNotification({
        dedupeKey: `PAYROLL_REMINDER:${currentMonth}:${mgr.employeeId}`,
        recipientId: mgr.employeeId,
        role: 'manager',
        type: 'PAYROLL_PREPARATION_REMINDER',
        title: `Monthly Payroll Cut-Off Reminder (${currentMonth})`,
        message: `Cut-off day is day ${sched.cutoffDayOfMonth}. Please review verified panels and submit Team Salary Management before payout day ${sched.payrollDayOfMonth}.`,
        metadata: { month: currentMonth, cutoffDayOfMonth: sched.cutoffDayOfMonth, payrollDayOfMonth: sched.payrollDayOfMonth }
      });
    }
    actions.push(`Sent cutoff reminders to ${managers.length} managers`);
  }

  if (sched.autoPrepareDrafts && (force || dayOfMonth >= sched.cutoffDayOfMonth)) {
    const res = await generateMonthlyPerformanceAndDraftPayroll({ month: currentMonth, suppressNotifications: false });
    actions.push(`Prepared ${res.payrollRecords.length} draft payroll records`);
  }

  return { istDate, currentMonth, dayOfMonth, schedule: sched, actions };
}

/**
 * Builds printable / downloadable branded MRS SOLAR Salary & UPI Receipt Statement HTML.
 */
export function buildSalaryStatementHtml({ payroll, upiMasked = 'Not Registered' }) {
  const safe = (v) => escapeHtml(v ?? '—');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>MRS SOLAR Salary Statement — ${safe(payroll.employeeId)} (${safe(payroll.month)})</title>
<style>
  body { font-family: Segoe UI, Arial, sans-serif; color: #0f172a; margin: 32px; background: #f8fafc; }
  .card { max-width: 760px; margin: 0 auto; background: #fff; border: 1px solid #cbd5e1; border-radius: 16px; overflow: hidden; }
  .hdr { background: #0B132B; color: #fff; padding: 24px 28px; border-bottom: 5px solid #FFB703; display: flex; justify-content: space-between; align-items: center; }
  .hdr h1 { margin: 4px 0 0; font-size: 20px; }
  .tag { color: #FFB703; font-size: 11px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; }
  .body { padding: 24px 28px; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 20px; }
  .box { background: #f8fafc; padding: 12px; border-radius: 10px; border: 1px solid #e2e8f0; font-size: 13px; }
  .box b { display: block; font-size: 15px; margin-top: 2px; color: #0B132B; }
  table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  th, td { padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: left; }
  th { background: #f1f5f9; color: #334155; }
  .total { background: #0B132B; color: #fff; font-weight: 800; }
  .total td { color: #FFB703; font-size: 15px; border: none; }
  .foot { margin-top: 18px; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 12px; }
</style>
</head>
<body>
<div class="card">
  <div class="hdr">
    <div>
      <div class="tag">MRS SOLAR • Official Monthly Salary &amp; UPI Statement</div>
      <h1>${safe(payroll.employeeName)} (${safe(payroll.employeeId)})</h1>
    </div>
    <div style="text-align:right;font-size:12px;">
      <div>Period: <strong>${safe(payroll.month)}</strong></div>
      <div>Status: <strong>${safe(payroll.paymentStatus || 'Unpaid')}</strong></div>
    </div>
  </div>
  <div class="body">
    <div class="grid">
      <div class="box"><span>Role &amp; Payroll ID</span><b>${safe(payroll.role?.toUpperCase())} • ${safe(payroll.payrollId)}</b></div>
      <div class="box"><span>Target vs Verified Panels</span><b>${safe(payroll.completedPanels)} / ${safe(payroll.targetPanels)} panels (${safe(Number(payroll.achievementPct || 0).toFixed(2))}%)</b></div>
      <div class="box"><span>Beneficiary UPI ID</span><b>${safe(upiMasked)}</b></div>
      <div class="box"><span>UPI Transaction Reference &amp; Date</span><b>${safe(payroll.upiTransactionRef || 'Pending Payout')} ${payroll.paymentDate ? `• ${safe(payroll.paymentDate.slice(0, 10))}` : ''}</b></div>
    </div>
    <table>
      <thead><tr><th>Compensation Component</th><th style="text-align:right;">Amount (INR)</th></tr></thead>
      <tbody>
        <tr><td>Monthly Reference Salary</td><td style="text-align:right;">₹${Number(payroll.originalBaseSalary || 0).toLocaleString('en-IN')}</td></tr>
        <tr><td>Earned Fixed Monthly Wages</td><td style="text-align:right;">₹${Number(payroll.earnedFixedWages || 0).toLocaleString('en-IN')}</td></tr>
        <tr><td>Performance-Linked Incentive (${safe(payroll.completedPanels)} verified panels)</td><td style="text-align:right;">+₹${Number(payroll.performanceIncentive || 0).toLocaleString('en-IN')}</td></tr>
        <tr><td>Approved Additions / Variable Policy Bonus</td><td style="text-align:right;">+₹${Number(payroll.approvedAdditionsTotal || 0).toLocaleString('en-IN')}</td></tr>
        <tr><td>Legal Approved Deductions (Zero missed-target penalty)</td><td style="text-align:right;">-₹${Number(payroll.approvedDeductionsApplied || 0).toLocaleString('en-IN')}</td></tr>
        <tr class="total"><td>Final Approved &amp; Payable Salary</td><td style="text-align:right;">₹${Number(payroll.finalPayableSalary || 0).toLocaleString('en-IN')}</td></tr>
      </tbody>
    </table>
    <div class="foot">
      <div><strong>Formula:</strong> ${safe(payroll.calculationFormula)}</div>
      <div style="margin-top:4px;"><strong>Compliance:</strong> ${safe(payroll.complianceNote)}</div>
    </div>
  </div>
</div>
</body>
</html>`;
}

