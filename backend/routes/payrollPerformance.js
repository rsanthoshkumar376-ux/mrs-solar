import crypto from 'crypto';
import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  approvePayrollSchema,
  assignManagerSchema,
  createInstallationVerificationSchema,
  createPayrollAdjustmentSchema,
  generateMonthlyTargetsSchema,
  generatePayrollSchema,
  managerSubmitTeamPayrollSchema,
  MONTH_REGEX,
  ownerApproveAndPaySchema,
  ownerPayoutSettingsSchema,
  postLockCorrectionSchema,
  registerUpiSchema,
  reviewAdjustmentSchema,
  reviewInstallationVerificationSchema,
  salaryStructureConfigSchema
} from '../schemas/payrollSchemas.js';
import {
  approveAndPayMonthlyPayroll,
  buildDailyWeeklyProgress,
  buildPayrollPerformanceExcelBuffer,
  buildSalaryStatementHtml,
  computeEmployeePayrollBreakdown,
  computeManagerHolisticScore,
  deduplicateEmployees,
  emitDeduplicatedNotification,
  ensureDefaultSalaryStructures,
  evaluateMonthExceptions,
  evaluateScheduledPayrollCycle,
  generateMonthlyPerformanceAndDraftPayroll,
  getCurrentISTMonth,
  getPayrollScheduleConfig,
  isEmployeeActive,
  normalizeEmployeeRole,
  reconcilePayoutWebhookEvent,
  resolveSalaryStructure,
  retryPayoutTransaction,
  submitManagerTeamPayroll,
  syncMonthlyTargetsAndAlerts,
  updatePayrollScheduleConfig
} from '../utils/salaryPerformanceEngine.js';
import {
  encryptUpiVpa,
  getCompanyPayoutBalance,
  getPayoutProviderConfig,
  hashUpiVpa,
  maskUpiVpa,
  normalizeVpa,
  sanitizePayoutConfigForFrontend,
  verifyPayoutWebhookSignature,
  verifyUpiBeneficiary
} from '../utils/payoutProvider.js';
import {
  encryptUpiVpa as _encryptUpiVpa,
  maskUpiVpa as _maskUpiVpa
} from '../utils/payoutProvider.js';
import {
  ownerEditEmployeeSalarySchema,
  ownerEmployeePayNowSchema
} from '../schemas/payrollSchemas.js';

const router = express.Router();
const round2Local = (val) => Math.round((Number(val) || 0) * 100) / 100;

function resolveQueryMonth(raw) {
  const s = String(raw || '').trim();
  return MONTH_REGEX.test(s) ? s : getCurrentISTMonth();
}

async function writePayrollAudit({
  action,
  entityId,
  targetEmployeeId = null,
  month = null,
  actor = {},
  before = null,
  after = null,
  notes = ''
}) {
  const nowIso = new Date().toISOString();
  await db
    .create('account_activity_logs', {
      logId: `SPA-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      category: 'SALARY_PERFORMANCE_AUDIT',
      action,
      entityId,
      targetEmployeeId,
      month,
      actorId: actor.employeeId || actor.id || actor.username || 'SYSTEM',
      actorName: actor.fullName || actor.username || 'System',
      actorRole: actor.role || 'admin',
      before,
      after,
      notes,
      createdAt: nowIso
    })
    .catch((err) => console.warn('[PayrollAudit] Failed to record audit log:', err?.message));
}

async function recomputeSinglePayrollFromAdjustments({ payroll, month, actor, resetOverride = false }) {
  const [structures, employees, targets, leaves, attendance, adjustments] = await Promise.all([
    ensureDefaultSalaryStructures(),
    db.find('employees'),
    db.find('employee_monthly_targets', { month }),
    db.find('leave_requests'),
    db.find('attendance'),
    db.find('payroll_adjustments', { payrollId: payroll.payrollId })
  ]);

  const employee = (employees || []).find((e) => e.employeeId === payroll.employeeId) || {
    employeeId: payroll.employeeId,
    fullName: payroll.employeeName,
    role: payroll.role,
    managerId: payroll.managerId,
    status: 'active'
  };
  const structure = resolveSalaryStructure(employee, month, structures);
  const exceptions = evaluateMonthExceptions({ employee, month, leaves, attendance });
  const targetRecord = (targets || []).find((t) => t.employeeId === payroll.employeeId) || {
    effectiveTargetPanels: payroll.targetPanels || 0,
    completedPanels: payroll.completedPanels || 0,
    pendingPanels: 0,
    rejectedPanels: 0,
    achievementPct: payroll.achievementPct || 0
  };

  const breakdown = computeEmployeePayrollBreakdown({
    employee,
    month,
    structure,
    targetRecord,
    monthExceptions: exceptions,
    adjustments: adjustments || []
  });

  const hasDelta =
    !resetOverride &&
    payroll.ownerAdjustmentDelta !== null &&
    payroll.ownerAdjustmentDelta !== undefined;
  const resolvedFinalPayable = hasDelta
    ? Math.max(0, round2Local(breakdown.finalPayableSalary + Number(payroll.ownerAdjustmentDelta)))
    : breakdown.finalPayableSalary;

  const updated = await db.updateOne(
    'payroll_records',
    { _id: payroll._id },
    {
      originalBaseSalary: breakdown.originalBaseSalary,
      earnedFixedWages: breakdown.earnedFixedWages,
      performanceIncentive: breakdown.performanceIncentive,
      milestoneBonusAmount: breakdown.milestoneBonusAmount,
      extraPanelBonusAmount: breakdown.extraPanelBonusAmount,
      approvedAdditionsTotal: breakdown.approvedAdditionsTotal,
      approvedDeductionsRequested: breakdown.approvedDeductionsRequested,
      approvedDeductionsApplied: breakdown.approvedDeductionsApplied,
      grossPayableBeforeDeductions: breakdown.grossPayableBeforeDeductions,
      legalMinimumFloor: breakdown.legalMinimumFloor,
      wageFloorApplied: breakdown.wageFloorApplied,
      formulaComputedSalary: breakdown.finalPayableSalary,
      ownerAdjustmentDelta: hasDelta ? round2Local(Number(payroll.ownerAdjustmentDelta)) : null,
      ownerAmountOverride: hasDelta ? resolvedFinalPayable : null,
      ...(resetOverride
        ? {
            ownerOverrideReason: null,
            ownerOverrideAt: null,
            ownerOverrideBy: null
          }
        : {}),
      finalPayableSalary: resolvedFinalPayable,
      pendingAdjustmentsCount: breakdown.pendingAdjustmentsCount,
      calculationFormula: breakdown.calculationFormula,
      complianceNote: breakdown.complianceNote,
      updatedBy: actor.employeeId || actor.username,
      updatedAt: new Date().toISOString()
    }
  );
  return updated;
}

async function applyOwnerSalaryAmountEdit({
  employeeId,
  month,
  newAmount,
  reason = '',
  updateBaseStructure = false,
  resetToFormula = false,
  actor = {}
}) {
  const emp = await db.findOne('employees', { employeeId });
  if (!emp) {
    const err = new Error('Employee not found');
    err.statusCode = 404;
    throw err;
  }

  let payroll = await db.findOne('payroll_records', { month, employeeId });
  if (!payroll) {
    await generateMonthlyPerformanceAndDraftPayroll({
      month,
      employeeIds: [employeeId],
      actor,
      suppressNotifications: true
    });
    payroll = await db.findOne('payroll_records', { month, employeeId });
  }
  if (!payroll) {
    const err = new Error(`Could not initialize payroll record for ${employeeId}`);
    err.statusCode = 400;
    throw err;
  }
  if (payroll.paymentStatus === 'Paid' || payroll.paymentStatus === 'Payment Processing') {
    const err = new Error(`Cannot change salary amount when payout status is "${payroll.paymentStatus}"`);
    err.statusCode = 409;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const actorName = actor.fullName || actor.username || 'Owner';
  const cleanReason = String(reason || '').trim() || `Owner direct salary adjustment for ${month}`;

  if (updateBaseStructure && !resetToFormula) {
    const existingStructures = await ensureDefaultSalaryStructures();
    const resolvedRole = normalizeEmployeeRole(emp.role) === 'manager' ? 'manager' : 'worker';
    const existingInd = (existingStructures || []).find(
      (s) => s.employeeId === employeeId && !s.month
    );
    const baseStruct = resolveSalaryStructure(emp, month, existingStructures);
    const targetBase = Math.max(0, round2Local(newAmount));
    const updatedFields = {
      scope: 'individual',
      role: resolvedRole,
      employeeId,
      month: null,
      baseMonthlySalary: targetBase,
      minimumLegalWage: Math.min(Number(existingInd?.minimumLegalWage ?? baseStruct.minimumLegalWage ?? 15000), targetBase),
      defaultMonthlyPanelTarget: Number(existingInd?.defaultMonthlyPanelTarget ?? baseStruct.defaultMonthlyPanelTarget ?? 7),
      incentivePerExtraPanel: Number(existingInd?.incentivePerExtraPanel ?? baseStruct.incentivePerExtraPanel ?? (resolvedRole === 'manager' ? 250 : 500)),
      milestoneBonusAt100Pct: Number(existingInd?.milestoneBonusAt100Pct ?? baseStruct.milestoneBonusAt100Pct ?? (resolvedRole === 'manager' ? 2500 : 1000)),
      managerTeamTargetMultiplier: Number(existingInd?.managerTeamTargetMultiplier ?? baseStruct.managerTeamTargetMultiplier ?? 7),
      managerResponsibilityWeightPct: Number(existingInd?.managerResponsibilityWeightPct ?? baseStruct.managerResponsibilityWeightPct ?? 20),
      managerialEvaluationScore: existingInd?.managerialEvaluationScore ?? baseStruct.managerialEvaluationScore ?? null,
      notes: cleanReason,
      updatedBy: actor.employeeId || actor.username || 'ADMIN',
      updatedAt: nowIso
    };
    if (existingInd) {
      await db.updateOne('salary_structures', { _id: existingInd._id }, updatedFields);
    } else {
      await db.create('salary_structures', {
        structureId: `STR-${resolvedRole.toUpperCase()}-${Date.now().toString().slice(-6)}`,
        ...updatedFields,
        createdAt: nowIso
      });
    }
    await writePayrollAudit({
      action: 'SALARY_STRUCTURE_UPDATED',
      entityId: employeeId,
      targetEmployeeId: employeeId,
      month,
      actor,
      before: { baseMonthlySalary: baseStruct.baseMonthlySalary },
      after: { baseMonthlySalary: targetBase },
      notes: `Owner updated ongoing base monthly salary for ${emp.fullName || employeeId} to ₹${targetBase.toLocaleString('en-IN')}`
    });
  }

  if (resetToFormula) {
    const resetPay = await recomputeSinglePayrollFromAdjustments({
      payroll: { ...payroll, ownerAdjustmentDelta: null },
      month,
      actor,
      resetOverride: true
    });
    const finalResetPay = await db.updateOne(
      'payroll_records',
      { _id: resetPay._id },
      { proposedSalary: resetPay.finalPayableSalary }
    );
    await writePayrollAudit({
      action: 'OWNER_SALARY_AMOUNT_RESET',
      entityId: payroll.payrollId,
      targetEmployeeId: employeeId,
      month,
      actor,
      before: { finalPayableSalary: payroll.finalPayableSalary },
      after: { finalPayableSalary: finalResetPay.finalPayableSalary },
      notes: `Reset salary for ${emp.fullName || employeeId} back to formula amount ₹${Number(finalResetPay.finalPayableSalary).toLocaleString('en-IN')}`
    });
    return finalResetPay;
  }

  const baseRecomputed = await recomputeSinglePayrollFromAdjustments({
    payroll: { ...payroll, ownerAdjustmentDelta: null },
    month,
    actor
  });
  const formulaBase = Number(baseRecomputed.formulaComputedSalary ?? baseRecomputed.finalPayableSalary ?? 0);
  const targetAmount = Math.max(0, round2Local(newAmount));
  const delta = round2Local(targetAmount - formulaBase);
  const hasMeaningfulDelta = Math.abs(delta) >= 0.01;

  const updatedPayroll = await db.updateOne(
    'payroll_records',
    { _id: baseRecomputed._id },
    {
      formulaComputedSalary: formulaBase,
      ownerAdjustmentDelta: hasMeaningfulDelta ? delta : null,
      ownerAmountOverride: hasMeaningfulDelta ? targetAmount : null,
      ownerOverrideReason: hasMeaningfulDelta ? cleanReason : null,
      ownerOverrideAt: hasMeaningfulDelta ? nowIso : null,
      ownerOverrideBy: hasMeaningfulDelta ? actorName : null,
      finalPayableSalary: targetAmount,
      proposedSalary: targetAmount,
      ...(payroll.isLocked
        ? {
            correctionCount: (Number(payroll.correctionCount) || 0) + 1,
            lastCorrectedAt: nowIso,
            lastCorrectedBy: actorName
          }
        : {}),
      complianceNote:
        targetAmount < Number(baseRecomputed.legalMinimumFloor ?? 15000)
          ? `Owner authorized custom payable amount ₹${targetAmount.toLocaleString('en-IN')}: ${cleanReason}`
          : hasMeaningfulDelta
            ? `Owner updated payable salary to ₹${targetAmount.toLocaleString('en-IN')}: ${cleanReason}`
            : baseRecomputed.complianceNote,
      updatedBy: actor.employeeId || actor.username || 'ADMIN',
      updatedAt: nowIso
    }
  );

  await db.create('payroll_approvals', {
    approvalId: `EDT-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    payrollId: updatedPayroll.payrollId,
    month,
    employeeId,
    employeeName: updatedPayroll.employeeName,
    action: payroll.isLocked ? 'OWNER_LOCKED_SALARY_EDITED' : 'OWNER_SALARY_AMOUNT_EDITED',
    status: updatedPayroll.approvalStatus || 'Draft',
    finalPayableSalary: targetAmount,
    approvedById: actor.employeeId || actor.username || 'ADMIN',
    approvedByName: actorName,
    notes: `${cleanReason} (₹${Number(payroll.finalPayableSalary).toLocaleString('en-IN')} → ₹${targetAmount.toLocaleString('en-IN')})`,
    createdAt: nowIso
  });

  await writePayrollAudit({
    action: 'OWNER_SALARY_AMOUNT_EDITED',
    entityId: updatedPayroll.payrollId,
    targetEmployeeId: employeeId,
    month,
    actor,
    before: { finalPayableSalary: payroll.finalPayableSalary },
    after: { finalPayableSalary: targetAmount, ownerAdjustmentDelta: delta },
    notes: `Owner changed ${updatedPayroll.employeeName} (${employeeId}) salary for ${month}: ₹${Number(payroll.finalPayableSalary).toLocaleString('en-IN')} → ₹${targetAmount.toLocaleString('en-IN')} (${cleanReason})`
  });

  return updatedPayroll;
}

async function verifyAndSaveEmployeeUpiByOwner({ employeeId, upiVpa, accountHolderName, actor = {} }) {
  const emp = await db.findOne('employees', { employeeId });
  if (!emp) {
    return { ok: false, statusCode: 404, message: 'Employee not found' };
  }

  const cleanVpa = String(upiVpa || '').trim().toLowerCase();
  const cfg = await getPayoutProviderConfig();
  const vRes = await verifyUpiBeneficiary({
    vpa: cleanVpa,
    beneficiaryName: accountHolderName || emp.fullName,
    employeeId,
    config: cfg
  });

  const nowIso = new Date().toISOString();
  const maskedVpa = _maskUpiVpa(cleanVpa);
  const existing = await db.findOne('employee_upi_details', { employeeId });

  if (!vRes.verified) {
    const failedPayload = {
      employeeId,
      employeeName: emp.fullName,
      maskedVpa,
      verifiedName: accountHolderName || emp.fullName,
      verificationStatus: 'FAILED',
      provider: vRes.provider || cfg.effectiveChannel,
      lastFailureReason: vRes.failureReason || 'UPI verification failed',
      updatedBy: actor.employeeId || actor.username || 'ADMIN',
      updatedAt: nowIso
    };
    if (existing) {
      await db.updateOne('employee_upi_details', { _id: existing._id }, failedPayload);
    } else {
      await db.create('employee_upi_details', { ...failedPayload, createdAt: nowIso });
    }
    return { ok: false, statusCode: 400, message: vRes.failureReason || 'UPI verification failed with payment provider' };
  }

  const encryptedVpa = _encryptUpiVpa(cleanVpa);
  const verifiedPayload = {
    employeeId,
    employeeName: emp.fullName,
    encryptedVpa,
    maskedVpa,
    verifiedName: vRes.verifiedName || accountHolderName || emp.fullName,
    verificationStatus: 'VERIFIED',
    provider: vRes.provider || cfg.effectiveChannel,
    providerReference: vRes.providerReference || existing?.providerReference || null,
    fundAccountId: vRes.fundAccountId || existing?.fundAccountId || null,
    verifiedAt: nowIso,
    lastFailureReason: null,
    updatedBy: actor.employeeId || actor.username || 'ADMIN',
    updatedAt: nowIso
  };

  if (existing) {
    await db.updateOne('employee_upi_details', { _id: existing._id }, verifiedPayload);
  } else {
    await db.create('employee_upi_details', { ...verifiedPayload, createdAt: nowIso });
  }

  const empPayrolls = await db.find('payroll_records', { employeeId });
  for (const p of empPayrolls || []) {
    const patch = { upiVerified: true };
    if (p.paymentStatus === 'Awaiting Verified UPI') {
      patch.paymentStatus = 'Unpaid';
    }
    await db.updateOne('payroll_records', { _id: p._id }, patch);
  }

  await writePayrollAudit({
    action: 'OWNER_REGISTERED_EMPLOYEE_UPI',
    entityId: employeeId,
    targetEmployeeId: employeeId,
    actor,
    before: { maskedVpa: existing?.maskedVpa || null, status: existing?.verificationStatus || 'UNREGISTERED' },
    after: { maskedVpa, status: 'VERIFIED', provider: verifiedPayload.provider },
    notes: `Owner verified UPI ID (${maskedVpa}) for ${emp.fullName} (${employeeId}) via ${verifiedPayload.provider}`
  });

  return {
    ok: true,
    upiDetails: {
      employeeId,
      maskedVpa,
      verifiedName: verifiedPayload.verifiedName,
      verificationStatus: 'VERIFIED',
      provider: verifiedPayload.provider,
      verifiedAt: nowIso
    }
  };
}

// ─── 1. WORKER DASHBOARD ("My Monthly Target & Performance") ────────────────

router.get(
  '/worker/dashboard',
  authenticateToken,
  authorizeRole(['worker', 'technician', 'manager', 'admin']),
  async (req, res) => {
    try {
      const month = resolveQueryMonth(req.query.month);
      const requesterRole = req.user.role;
      const requestedWorkerId = req.query.workerId ? String(req.query.workerId).trim() : null;

      let targetWorkerId = req.user.employeeId || req.user.username;
      if (requesterRole === 'worker' || requesterRole === 'technician') {
        if (requestedWorkerId && requestedWorkerId !== targetWorkerId) {
          return res.status(403).json({ message: 'Access denied: Workers can only view their own target & salary details.' });
        }
      } else if (requestedWorkerId) {
        targetWorkerId = requestedWorkerId;
      }

      const [employees, customers] = await Promise.all([db.find('employees'), db.find('customers')]);
      const worker = (employees || []).find((e) => e.employeeId === targetWorkerId);
      if (!worker) {
        return res.status(404).json({ message: 'Employee profile not found for target tracking' });
      }

      if (requesterRole === 'manager' && worker.managerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied: This worker is not assigned to your team.' });
      }

      // Refresh live monthly target calculations & notifications
      await syncMonthlyTargetsAndAlerts({ month });

      const [
        structures,
        allTargets,
        verifications,
        payrolls,
        adjustments,
        leaves,
        attendance,
        notifications,
        upiDetails,
        payoutTxns
      ] = await Promise.all([
        db.find('salary_structures'),
        db.find('employee_monthly_targets'),
        db.find('installation_verifications'),
        db.find('payroll_records'),
        db.find('payroll_adjustments'),
        db.find('leave_requests'),
        db.find('attendance'),
        db.find('notifications'),
        db.findOne('employee_upi_details', { employeeId: worker.employeeId }),
        db.find('payout_transactions', { employeeId: worker.employeeId })
      ]);

      const structure = resolveSalaryStructure(worker, month, structures);
      const exceptions = evaluateMonthExceptions({ employee: worker, month, leaves, attendance });
      const currentTarget =
        (allTargets || []).find((t) => t.month === month && t.employeeId === worker.employeeId) || null;

      const workerVersAll = (verifications || [])
        .filter((v) => v.workerId === worker.employeeId)
        .sort((a, b) => new Date(b.installationDate || b.createdAt) - new Date(a.installationDate || a.createdAt));

      const workerVersMonth = workerVersAll.filter(
        (v) => (v.installationMonth || String(v.installationDate || '').slice(0, 7)) === month
      );

      const monthAdjustments = (adjustments || []).filter(
        (a) => a.employeeId === worker.employeeId && a.month === month
      );

      const persistedPayroll =
        (payrolls || []).find((p) => p.employeeId === worker.employeeId && p.month === month) || null;

      const liveSalaryPreview = computeEmployeePayrollBreakdown({
        employee: worker,
        month,
        structure,
        targetRecord: currentTarget || {
          effectiveTargetPanels: structure.defaultMonthlyPanelTarget,
          completedPanels: 0,
          pendingPanels: 0,
          rejectedPanels: 0,
          achievementPct: 0
        },
        monthExceptions: exceptions,
        adjustments: monthAdjustments
      });

      const currentPayroll = persistedPayroll
        ? { ...persistedPayroll, livePreview: liveSalaryPreview }
        : {
            ...liveSalaryPreview,
            payrollId: `PREVIEW-${month}-${worker.employeeId}`,
            approvalStatus: 'Live Month Estimate (Not Finalized)',
            isLocked: false
          };

      const progressSeries = buildDailyWeeklyProgress(
        workerVersMonth,
        month,
        currentTarget?.effectiveTargetPanels || structure.defaultMonthlyPanelTarget
      );

      const historyMonthsSet = new Set([
        ...(allTargets || []).filter((t) => t.employeeId === worker.employeeId).map((t) => t.month),
        ...(payrolls || []).filter((p) => p.employeeId === worker.employeeId).map((p) => p.month)
      ]);
      const monthlyHistory = Array.from(historyMonthsSet)
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 12)
        .map((m) => {
          const tgt = (allTargets || []).find((t) => t.employeeId === worker.employeeId && t.month === m);
          const pay = (payrolls || []).find((p) => p.employeeId === worker.employeeId && p.month === m);
          return {
            month: m,
            targetPanels: tgt?.effectiveTargetPanels ?? 0,
            completedPanels: tgt?.completedPanels ?? 0,
            pendingPanels: tgt?.pendingPanels ?? 0,
            achievementPct: tgt?.achievementPct ?? 0,
            statusLabel: tgt?.statusLabel || 'Recorded',
            finalPayableSalary: pay?.finalPayableSalary ?? null,
            proposedSalary: pay?.proposedSalary ?? null,
            approvalStatus: pay?.approvalStatus || 'Pending Payroll Run',
            paymentStatus: pay?.paymentStatus || 'Unpaid',
            paymentDate: pay?.paymentDate || null,
            upiTransactionRef: pay?.upiTransactionRef || null,
            payrollId: pay?.payrollId || null,
            isLocked: Boolean(pay?.isLocked)
          };
        });

      const managerEmp = worker.managerId
        ? (employees || []).find((e) => e.employeeId === worker.managerId)
        : null;

      const workerNotifications = (notifications || [])
        .filter((n) => n.recipientId === worker.employeeId || n.employeeId === worker.employeeId)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 20);

      const safeUpiDetails = upiDetails
        ? {
            employeeId: upiDetails.employeeId,
            maskedVpa: upiDetails.maskedVpa,
            verifiedName: upiDetails.verifiedName || worker.fullName,
            verificationStatus: upiDetails.verificationStatus,
            provider: upiDetails.provider,
            verifiedAt: upiDetails.verifiedAt || null,
            lastFailureReason: upiDetails.lastFailureReason || null,
            updatedAt: upiDetails.updatedAt || null
          }
        : null;

      const safePayoutHistory = (payoutTxns || [])
        .map((t) => ({
          transactionId: t.transactionId,
          payrollId: t.payrollId,
          month: t.month,
          maskedVpa: t.maskedVpa,
          amount: t.amount,
          provider: t.provider,
          status: t.status,
          utr: t.utr || null,
          failureReason: t.failureReason || null,
          initiatedAt: t.initiatedAt,
          settledAt: t.settledAt || null
        }))
        .sort((a, b) => new Date(b.initiatedAt) - new Date(a.initiatedAt));

      res.json({
        month,
        employee: {
          employeeId: worker.employeeId,
          fullName: worker.fullName,
          role: normalizeEmployeeRole(worker.role),
          managerId: worker.managerId || null,
          managerName: managerEmp?.fullName || null,
          joiningDate: worker.joiningDate || null,
          status: worker.status || 'active'
        },
        structure,
        exceptions,
        currentTarget,
        progressSeries,
        verifications: {
          approved: workerVersMonth.filter((v) => v.status === 'Approved'),
          pending: workerVersMonth.filter((v) => v.status === 'Pending' || v.status === 'Submitted'),
          rejected: workerVersMonth.filter((v) => v.status === 'Rejected'),
          all: workerVersAll.slice(0, 30)
        },
        currentPayroll,
        adjustments: monthAdjustments,
        upiDetails: safeUpiDetails,
        payoutHistory: safePayoutHistory,
        monthlyHistory,
        notifications: workerNotifications,
        customersQuickList: (customers || []).slice(0, 100).map((c) => ({
          customerId: c.customerId,
          fullName: c.fullName,
          district: c.district || 'Thiruvallur',
          address: c.address || ''
        }))
      });
    } catch (error) {
      console.error('[PayrollPerformance] Worker dashboard error:', error);
      res.status(500).json({ message: 'Failed to load worker target & performance dashboard' });
    }
  }
);

// ─── 2. MANAGER DASHBOARD ("Team Targets & Performance") ───────────────────

router.get(
  '/manager/dashboard',
  authenticateToken,
  authorizeRole(['manager', 'admin']),
  async (req, res) => {
    try {
      const month = resolveQueryMonth(req.query.month);
      const targetManagerId =
        req.user.role === 'admin' && req.query.managerId
          ? String(req.query.managerId).trim()
          : req.user.employeeId;

      const employees = await db.find('employees');
      const manager = (employees || []).find((e) => e.employeeId === targetManagerId);
      if (!manager) {
        return res.status(404).json({ message: 'Manager profile not found' });
      }

      await syncMonthlyTargetsAndAlerts({ month });

      const [
        structures,
        allTargets,
        verifications,
        payrolls,
        adjustments,
        leaves,
        attendance,
        notifications,
        allUpi,
        mgrPayoutTxns,
        teamBatches,
        holisticEvaluation
      ] = await Promise.all([
        db.find('salary_structures'),
        db.find('employee_monthly_targets'),
        db.find('installation_verifications'),
        db.find('payroll_records'),
        db.find('payroll_adjustments'),
        db.find('leave_requests'),
        db.find('attendance'),
        db.find('notifications'),
        db.find('employee_upi_details'),
        db.find('payout_transactions', { employeeId: targetManagerId }),
        db.find('payroll_batches', { managerId: targetManagerId, month }),
        computeManagerHolisticScore({ managerId: targetManagerId, month })
      ]);
      const upiByEmp = new Map((allUpi || []).map((u) => [u.employeeId, u]));

      const assignedWorkers = deduplicateEmployees(employees || []).filter(
        (e) => normalizeEmployeeRole(e.role) === 'worker' && e.managerId === targetManagerId
      );
      const teamWorkerIds = new Set(assignedWorkers.map((w) => w.employeeId));

      const managerTarget =
        (allTargets || []).find((t) => t.month === month && t.employeeId === targetManagerId) || null;
      const managerStructure = resolveSalaryStructure(manager, month, structures);
      const managerExceptions = evaluateMonthExceptions({ employee: manager, month, leaves, attendance });
      const managerAdjustments = (adjustments || []).filter(
        (a) => a.employeeId === targetManagerId && a.month === month
      );
      const persistedMgrPay =
        (payrolls || []).find((p) => p.employeeId === targetManagerId && p.month === month) || null;

      const liveMgrPay = computeEmployeePayrollBreakdown({
        employee: manager,
        month,
        structure: managerStructure,
        targetRecord: managerTarget || {
          effectiveTargetPanels: assignedWorkers.filter(isEmployeeActive).length * (managerStructure.managerTeamTargetMultiplier || 7),
          completedPanels: 0,
          pendingPanels: 0,
          rejectedPanels: 0,
          achievementPct: 0
        },
        monthExceptions: managerExceptions,
        adjustments: managerAdjustments
      });

      const monthVerifications = (verifications || [])
        .filter(
          (v) =>
            (v.installationMonth || String(v.installationDate || '').slice(0, 7)) === month &&
            (v.managerId === targetManagerId || teamWorkerIds.has(v.workerId))
        )
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      const teamWorkers = assignedWorkers.map((w) => {
        const tgt = (allTargets || []).find((t) => t.month === month && t.employeeId === w.employeeId);
        const str = resolveSalaryStructure(w, month, structures);
        const exc = evaluateMonthExceptions({ employee: w, month, leaves, attendance });
        const wAdj = (adjustments || []).filter((a) => a.employeeId === w.employeeId && a.month === month);
        const persistedPay = (payrolls || []).find((p) => p.employeeId === w.employeeId && p.month === month);
        const livePay = computeEmployeePayrollBreakdown({
          employee: w,
          month,
          structure: str,
          targetRecord: tgt || {
            effectiveTargetPanels: str.defaultMonthlyPanelTarget,
            completedPanels: 0,
            achievementPct: 0
          },
          monthExceptions: exc,
          adjustments: wAdj
        });
        const wVers = monthVerifications.filter((v) => v.workerId === w.employeeId);
        const wUpi = upiByEmp.get(w.employeeId);
        return {
          employeeId: w.employeeId,
          fullName: w.fullName,
          email: w.email || null,
          status: w.status || 'active',
          joiningDate: w.joiningDate || null,
          targetRecord: tgt,
          behindTarget: Boolean(tgt?.isBehindTarget),
          approvedCount: wVers.filter((v) => v.status === 'Approved').length,
          pendingCount: wVers.filter((v) => v.status === 'Pending' || v.status === 'Submitted').length,
          rejectedCount: wVers.filter((v) => v.status === 'Rejected').length,
          attendanceDaysPresent: exc.attendanceDaysPresent || 0,
          approvedLeaveDays: exc.approvedLeaveDays || 0,
          upiVerified: wUpi?.verificationStatus === 'VERIFIED',
          upiMasked: wUpi?.maskedVpa || null,
          payroll: persistedPay || {
            ...livePay,
            approvalStatus: 'Live Month Estimate',
            paymentStatus: 'Unpaid',
            isLocked: false
          },
          adjustments: wAdj
        };
      });

      const teamSummary = {
        activeWorkersCount: assignedWorkers.filter(isEmployeeActive).length,
        totalWorkersCount: assignedWorkers.length,
        perWorkerMultiplier: managerStructure.managerTeamTargetMultiplier || 7,
        formulaLabel: managerTarget?.teamFormulaLabel || `${managerStructure.managerTeamTargetMultiplier || 7} × ${assignedWorkers.filter(isEmployeeActive).length} active workers`,
        teamTargetPanels: managerTarget?.effectiveTargetPanels ?? 0,
        completedPanels: managerTarget?.completedPanels ?? 0,
        pendingPanels: managerTarget?.pendingPanels ?? 0,
        rejectedPanels: managerTarget?.rejectedPanels ?? 0,
        remainingPanels: managerTarget?.remainingPanels ?? 0,
        teamAchievementPct: managerTarget?.achievementPct ?? 0,
        statusLabel: managerTarget?.statusLabel || 'On Track',
        isBehindTarget: Boolean(managerTarget?.isBehindTarget),
        managerialScore: managerTarget?.managerialScore ?? liveMgrPay.managerialScore ?? 100,
        workersBehindTargetCount: teamWorkers.filter((w) => w.behindTarget).length
      };

      const progressSeries = buildDailyWeeklyProgress(
        monthVerifications,
        month,
        teamSummary.teamTargetPanels || 1
      );

      const historyMonths = Array.from(
        new Set(
          (allTargets || [])
            .filter((t) => t.employeeId === targetManagerId)
            .map((t) => t.month)
        )
      )
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 12)
        .map((m) => {
          const tRec = (allTargets || []).find((t) => t.employeeId === targetManagerId && t.month === m);
          const pRec = (payrolls || []).find((p) => p.employeeId === targetManagerId && p.month === m);
          return {
            month: m,
            teamTargetPanels: tRec?.effectiveTargetPanels ?? 0,
            completedPanels: tRec?.completedPanels ?? 0,
            achievementPct: tRec?.achievementPct ?? 0,
            statusLabel: tRec?.statusLabel || 'Recorded',
            finalPayableSalary: pRec?.finalPayableSalary ?? null,
            approvalStatus: pRec?.approvalStatus || 'Pending Payroll Run',
            isLocked: Boolean(pRec?.isLocked)
          };
        });

      const mgrNotifications = (notifications || [])
        .filter((n) => n.recipientId === targetManagerId || n.employeeId === targetManagerId)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 20);

      const mgrUpi = upiByEmp.get(targetManagerId);
      const safeMgrUpi = mgrUpi
        ? {
            employeeId: mgrUpi.employeeId,
            maskedVpa: mgrUpi.maskedVpa,
            verifiedName: mgrUpi.verifiedName || manager.fullName,
            verificationStatus: mgrUpi.verificationStatus,
            provider: mgrUpi.provider,
            verifiedAt: mgrUpi.verifiedAt || null
          }
        : null;

      res.json({
        month,
        manager: {
          employeeId: manager.employeeId,
          fullName: manager.fullName,
          role: 'manager',
          status: manager.status || 'active'
        },
        teamSummary,
        holisticEvaluation,
        managerStructure,
        managerPayroll: persistedMgrPay || {
          ...liveMgrPay,
          payrollId: `PREVIEW-${month}-${manager.employeeId}`,
          approvalStatus: 'Live Month Estimate (Owner Approval Required)',
          paymentStatus: 'Unpaid',
          isLocked: false
        },
        managerUpi: safeMgrUpi,
        managerPayoutHistory: (mgrPayoutTxns || []).sort((a, b) => new Date(b.initiatedAt) - new Date(a.initiatedAt)),
        teamBatches: (teamBatches || []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
        teamWorkers,
        behindTargetWorkers: teamWorkers.filter((w) => w.behindTarget),
        verifications: {
          pending: monthVerifications.filter((v) => v.status === 'Pending' || v.status === 'Submitted'),
          approved: monthVerifications.filter((v) => v.status === 'Approved'),
          rejected: monthVerifications.filter((v) => v.status === 'Rejected'),
          all: monthVerifications
        },
        progressSeries,
        monthlyHistory: historyMonths,
        notifications: mgrNotifications
      });
    } catch (error) {
      console.error('[PayrollPerformance] Manager dashboard error:', error);
      res.status(500).json({ message: 'Failed to load manager team targets & performance' });
    }
  }
);

// ─── 3. OWNER CONTROL DASHBOARD ("Salary & Performance Control") ────────────

router.get(
  '/owner/dashboard',
  authenticateToken,
  authorizeRole(['admin']),
  async (req, res) => {
    try {
      const month = resolveQueryMonth(req.query.month);
      await syncMonthlyTargetsAndAlerts({ month });

      const [
        structures,
        employees,
        allTargets,
        verifications,
        allPayrolls,
        allAdjustments,
        approvals,
        leaves,
        attendance,
        activityLogs,
        allUpi,
        monthPayoutTxns,
        payoutBatches,
        payoutWebhookLogs,
        rawPayoutCfg,
        companyBalance,
        payrollSchedule
      ] = await Promise.all([
        ensureDefaultSalaryStructures(),
        db.find('employees'),
        db.find('employee_monthly_targets'),
        db.find('installation_verifications'),
        db.find('payroll_records'),
        db.find('payroll_adjustments'),
        db.find('payroll_approvals'),
        db.find('leave_requests'),
        db.find('attendance'),
        db.find('account_activity_logs'),
        db.find('employee_upi_details'),
        db.find('payout_transactions', { month }),
        db.find('payroll_batches', { month }),
        db.find('payout_webhook_logs'),
        getPayoutProviderConfig(),
        getCompanyPayoutBalance(),
        getPayrollScheduleConfig()
      ]);
      const upiByEmp = new Map((allUpi || []).map((u) => [u.employeeId, u]));

      const uniqueEmps = deduplicateEmployees(employees || []);
      const workers = uniqueEmps.filter((e) => normalizeEmployeeRole(e.role) === 'worker');
      const managers = uniqueEmps.filter((e) => normalizeEmployeeRole(e.role) === 'manager');
      const mgrMap = new Map(managers.map((m) => [m.employeeId, m]));

      const monthTargets = (allTargets || []).filter((t) => t.month === month);
      const monthPayrolls = (allPayrolls || []).filter((p) => p.month === month);
      const monthAdjustments = (allAdjustments || []).filter((a) => a.month === month);
      const monthVerifications = (verifications || [])
        .filter((v) => (v.installationMonth || String(v.installationDate || '').slice(0, 7)) === month)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      const buildEmployeeRow = (emp) => {
        const tgt = monthTargets.find((t) => t.employeeId === emp.employeeId) || null;
        const str = resolveSalaryStructure(emp, month, structures);
        const exc = evaluateMonthExceptions({ employee: emp, month, leaves, attendance });
        const empAdj = monthAdjustments.filter((a) => a.employeeId === emp.employeeId);
        const persistedPay = monthPayrolls.find((p) => p.employeeId === emp.employeeId) || null;
        const livePay = computeEmployeePayrollBreakdown({
          employee: emp,
          month,
          structure: str,
          targetRecord: tgt || {
            effectiveTargetPanels: emp.role === 'manager' ? 0 : str.defaultMonthlyPanelTarget,
            completedPanels: 0,
            achievementPct: 0
          },
          monthExceptions: exc,
          adjustments: empAdj
        });

        const empUpi = upiByEmp.get(emp.employeeId);
        return {
          employeeId: emp.employeeId,
          fullName: emp.fullName,
          email: emp.email || null,
          role: normalizeEmployeeRole(emp.role),
          managerId: emp.managerId || null,
          managerName: emp.managerId ? mgrMap.get(emp.managerId)?.fullName || emp.managerId : null,
          status: emp.status || 'active',
          joiningDate: emp.joiningDate || null,
          upiVerified: empUpi?.verificationStatus === 'VERIFIED',
          upiStatus: empUpi?.verificationStatus || 'UNREGISTERED',
          upiMasked: empUpi?.maskedVpa || null,
          structure: str,
          targetRecord: tgt,
          payroll: persistedPay || {
            ...livePay,
            payrollId: `PREVIEW-${month}-${emp.employeeId}`,
            approvalStatus: 'Preview (Generate Draft Payroll to Approve)',
            paymentStatus: 'Unpaid',
            isLocked: false
          },
          adjustments: empAdj,
          pendingAdjustments: empAdj.filter((a) => a.status === 'Pending')
        };
      };

      const workerRows = workers.map(buildEmployeeRow);
      const managerRows = managers.map(buildEmployeeRow);
      const allEmployeeRows = [...managerRows, ...workerRows];

      const totalTargetPanels = workerRows.reduce((s, r) => s + (r.targetRecord?.effectiveTargetPanels || 0), 0);
      const totalCompletedPanels = workerRows.reduce((s, r) => s + (r.targetRecord?.completedPanels || 0), 0);
      const totalPendingPanels = workerRows.reduce((s, r) => s + (r.targetRecord?.pendingPanels || 0), 0);
      const companyAchievementPct =
        totalTargetPanels > 0 ? Math.round((totalCompletedPanels / totalTargetPanels) * 10000) / 100 : 0;

      const totalMonthlyPayroll = allEmployeeRows.reduce(
        (s, r) => s + (Number(r.payroll?.finalPayableSalary) || 0),
        0
      );
      const totalProposedSalary = allEmployeeRows.reduce(
        (s, r) => s + (Number(r.payroll?.proposedSalary ?? r.payroll?.finalPayableSalary) || 0),
        0
      );
      const totalApprovedSalary = allEmployeeRows
        .filter((r) => r.payroll?.approvalStatus === 'Approved')
        .reduce((s, r) => s + (Number(r.payroll?.finalPayableSalary) || 0), 0);
      const totalAmountSuccessfullyPaid = allEmployeeRows
        .filter((r) => r.payroll?.paymentStatus === 'Paid')
        .reduce((s, r) => s + (Number(r.payroll?.finalPayableSalary) || 0), 0);
      const totalAmountAwaitingPayment = allEmployeeRows
        .filter((r) => r.payroll?.paymentStatus !== 'Paid')
        .reduce((s, r) => s + (Number(r.payroll?.finalPayableSalary) || 0), 0);
      const failedTxns = (monthPayoutTxns || []).filter((t) => t.status === 'FAILED' || t.status === 'REVERSED');

      const summary = {
        payrollPeriod: month,
        totalWorkers: workers.length,
        activeWorkers: workers.filter(isEmployeeActive).length,
        totalManagers: managers.length,
        totalTargetPanels,
        totalCompletedPanels,
        totalPendingPanels,
        companyAchievementPct,
        workersBehindTargetCount: workerRows.filter((w) => w.targetRecord?.isBehindTarget).length,
        managersBehindTargetCount: managerRows.filter((m) => m.targetRecord?.isBehindTarget).length,
        pendingVerificationsCount: monthVerifications.filter((v) => v.status === 'Pending' || v.status === 'Submitted')
          .length,
        pendingAdjustmentsCount: monthAdjustments.filter((a) => a.status === 'Pending').length,
        totalMonthlyPayrollEstimate: totalMonthlyPayroll,
        totalMonthlyPayroll,
        totalProposedSalary,
        totalApprovedSalary,
        totalAmountAwaitingPayment,
        totalAmountSuccessfullyPaid,
        failedTransactionsCount: failedTxns.length,
        insufficientFunds: companyBalance.availableBalance < totalAmountAwaitingPayment,
        draftPayrollsCount: monthPayrolls.filter((p) => !p.isLocked && p.approvalStatus !== 'Approved').length,
        approvedPayrollsCount: monthPayrolls.filter((p) => p.approvalStatus === 'Approved').length
      };

      const historyMonthSet = new Set([
        ...(allTargets || []).map((t) => t.month),
        ...(allPayrolls || []).map((p) => p.month)
      ]);
      const previousMonthsSummary = Array.from(historyMonthSet)
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a))
        .slice(0, 12)
        .map((m) => {
          const wt = (allTargets || []).filter((t) => t.month === m && t.role === 'worker');
          const mPay = (allPayrolls || []).filter((p) => p.month === m);
          const tSum = wt.reduce((s, t) => s + (Number(t.effectiveTargetPanels) || 0), 0);
          const cSum = wt.reduce((s, t) => s + (Number(t.completedPanels) || 0), 0);
          return {
            month: m,
            workersEvaluated: wt.length,
            totalTargetPanels: tSum,
            totalCompletedPanels: cSum,
            achievementPct: tSum > 0 ? Math.round((cSum / tSum) * 10000) / 100 : 0,
            totalPayrollPayable: mPay.reduce((s, p) => s + (Number(p.finalPayableSalary) || 0), 0),
            approvedCount: mPay.filter((p) => p.approvalStatus === 'Approved').length,
            lockedCount: mPay.filter((p) => p.isLocked).length
          };
        });

      const auditTrail = [
        ...(approvals || []).map((ap) => ({
          id: ap.approvalId || ap._id,
          source: 'PAYROLL_APPROVAL',
          action: ap.action || 'PAYROLL_APPROVED',
          actorName: ap.approvedByName || 'Owner',
          targetEmployeeId: ap.employeeId,
          month: ap.month,
          notes: ap.notes || '',
          timestamp: ap.createdAt
        })),
        ...(activityLogs || [])
          .filter((l) => l.category === 'SALARY_PERFORMANCE_AUDIT')
          .map((l) => ({
            id: l.logId || l._id,
            source: 'CONFIG_AUDIT',
            action: l.action,
            actorName: l.actorName || 'Owner',
            targetEmployeeId: l.targetEmployeeId,
            month: l.month,
            notes: l.notes || '',
            before: l.before,
            after: l.after,
            timestamp: l.createdAt
          }))
      ]
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, 60);

      res.json({
        month,
        summary,
        structures,
        managers: managerRows,
        workers: workerRows,
        verifications: monthVerifications,
        adjustments: monthAdjustments,
        payrollRecords: monthPayrolls,
        payoutConfig: sanitizePayoutConfigForFrontend(rawPayoutCfg),
        companyBalance,
        payrollSchedule,
        payoutTransactions: (monthPayoutTxns || []).sort((a, b) => new Date(b.initiatedAt) - new Date(a.initiatedAt)),
        payoutBatches: (payoutBatches || []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
        payoutWebhookLogs: (payoutWebhookLogs || []).sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt)).slice(0, 30),
        previousMonthsSummary,
        auditLogs: auditTrail
      });
    } catch (error) {
      console.error('[PayrollPerformance] Owner dashboard error:', error);
      res.status(500).json({ message: 'Failed to load Owner Salary & Performance Control' });
    }
  }
);

// ─── 4. OWNER CONFIG: SALARY STRUCTURES & WORKER-TO-MANAGER ASSIGNMENT ────────

router.put(
  '/owner/structures',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(salaryStructureConfigSchema),
  async (req, res) => {
    try {
      const payload = req.validatedBody;
      const existingStructures = await ensureDefaultSalaryStructures();
      const targetEmpId = payload.employeeId || null;
      const targetMonth = payload.month || null;

      let resolvedRole = payload.role;
      if (!resolvedRole && targetEmpId) {
        const emp = await db.findOne('employees', { employeeId: targetEmpId });
        if (!emp) return res.status(404).json({ message: 'Target employee not found' });
        resolvedRole = normalizeEmployeeRole(emp.role);
      }
      resolvedRole = resolvedRole === 'manager' ? 'manager' : 'worker';

      const existingMatch = (existingStructures || []).find(
        (s) =>
          (s.employeeId || null) === targetEmpId &&
          (s.month || null) === targetMonth &&
          (targetEmpId ? true : normalizeEmployeeRole(s.role) === resolvedRole)
      );

      const nowIso = new Date().toISOString();
      const beforeSnapshot = existingMatch ? { ...existingMatch } : null;

      const recordFields = {
        scope: targetEmpId ? 'individual' : 'role_default',
        role: resolvedRole,
        employeeId: targetEmpId,
        month: targetMonth,
        baseMonthlySalary: Number(payload.baseMonthlySalary),
        minimumLegalWage:
          payload.minimumLegalWage !== undefined
            ? Number(payload.minimumLegalWage)
            : existingMatch?.minimumLegalWage ?? 15000,
        defaultMonthlyPanelTarget:
          payload.defaultMonthlyPanelTarget !== undefined
            ? Number(payload.defaultMonthlyPanelTarget)
            : existingMatch?.defaultMonthlyPanelTarget ?? 7,
        incentivePerExtraPanel:
          payload.incentivePerExtraPanel !== undefined
            ? Number(payload.incentivePerExtraPanel)
            : existingMatch?.incentivePerExtraPanel ?? (resolvedRole === 'manager' ? 250 : 500),
        milestoneBonusAt100Pct:
          payload.milestoneBonusAt100Pct !== undefined
            ? Number(payload.milestoneBonusAt100Pct)
            : existingMatch?.milestoneBonusAt100Pct ?? (resolvedRole === 'manager' ? 2500 : 1000),
        managerTeamTargetMultiplier:
          payload.managerTeamTargetMultiplier !== undefined
            ? Number(payload.managerTeamTargetMultiplier)
            : existingMatch?.managerTeamTargetMultiplier ?? 7,
        managerResponsibilityWeightPct:
          payload.managerResponsibilityWeightPct !== undefined
            ? Number(payload.managerResponsibilityWeightPct)
            : existingMatch?.managerResponsibilityWeightPct ?? 20,
        managerialEvaluationScore:
          payload.managerialEvaluationScore !== undefined
            ? Number(payload.managerialEvaluationScore)
            : existingMatch?.managerialEvaluationScore ?? null,
        notes: payload.notes ?? existingMatch?.notes ?? '',
        updatedBy: req.user.employeeId || req.user.username,
        updatedAt: nowIso
      };

      const saved = existingMatch
        ? await db.updateOne('salary_structures', { _id: existingMatch._id }, recordFields)
        : await db.create('salary_structures', {
            structureId: `STR-${resolvedRole.toUpperCase()}-${Date.now().toString().slice(-6)}`,
            ...recordFields,
            createdAt: nowIso
          });

      await syncMonthlyTargetsAndAlerts({ month: targetMonth || getCurrentISTMonth(), actor: req.user });

      await writePayrollAudit({
        action: 'SALARY_STRUCTURE_UPDATED',
        entityId: saved.structureId || saved._id,
        targetEmployeeId: targetEmpId || `ROLE:${resolvedRole.toUpperCase()}`,
        month: targetMonth,
        actor: req.user,
        before: beforeSnapshot,
        after: saved,
        notes: `Updated ${targetEmpId || `${resolvedRole} default`} salary/target structure: ₹${saved.baseMonthlySalary}/mo, ${saved.defaultMonthlyPanelTarget} panels`
      });

      res.json({ success: true, message: 'Salary & target configuration saved', structure: saved });
    } catch (error) {
      console.error('[PayrollPerformance] Update structure error:', error);
      res.status(500).json({ message: 'Failed to update salary structure' });
    }
  }
);

router.put(
  '/owner/assign-manager',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(assignManagerSchema),
  async (req, res) => {
    try {
      const { workerId, managerId, reason } = req.validatedBody;
      const worker = await db.findOne('employees', { employeeId: workerId });
      if (!worker) return res.status(404).json({ message: 'Worker record not found' });

      let manager = null;
      if (managerId) {
        manager = await db.findOne('employees', { employeeId: managerId });
        if (!manager || normalizeEmployeeRole(manager.role) !== 'manager') {
          return res.status(400).json({ message: 'Assigned manager must be a valid manager employee' });
        }
      }

      const previousManagerId = worker.managerId || null;
      const updatedWorker = await db.updateOne(
        'employees',
        { _id: worker._id },
        { managerId: managerId || null, updatedAt: new Date().toISOString() }
      );

      const syncResult = await syncMonthlyTargetsAndAlerts({
        month: getCurrentISTMonth(),
        actor: req.user
      });

      await writePayrollAudit({
        action: 'WORKER_MANAGER_ASSIGNED',
        entityId: workerId,
        targetEmployeeId: workerId,
        month: getCurrentISTMonth(),
        actor: req.user,
        before: { managerId: previousManagerId },
        after: { managerId: managerId || null, managerName: manager?.fullName || null },
        notes: reason || `Reassigned worker ${worker.fullName} (${workerId}) to manager ${manager?.fullName || managerId || 'Unassigned'}`
      });

      res.json({
        success: true,
        message: 'Worker-to-manager assignment updated and manager team targets recalculated',
        worker: updatedWorker,
        syncSummary: { month: syncResult.month, targetsUpdated: syncResult.targets.length }
      });
    } catch (error) {
      console.error('[PayrollPerformance] Assign manager error:', error);
      res.status(500).json({ message: 'Failed to assign worker to manager' });
    }
  }
);

// ─── 5. TARGET GENERATION & RECALCULATION ─────────────────────────────────────

router.post(
  '/targets/generate',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  validateBody(generateMonthlyTargetsSchema),
  async (req, res) => {
    try {
      const month = req.validatedBody.month || getCurrentISTMonth();
      let scopedEmpIds = req.validatedBody.employeeIds || null;

      if (req.user.role === 'manager') {
        const employees = await db.find('employees');
        const teamIds = (employees || [])
          .filter((e) => e.managerId === req.user.employeeId || e.employeeId === req.user.employeeId)
          .map((e) => e.employeeId);
        if (scopedEmpIds) {
          const invalid = scopedEmpIds.find((id) => !teamIds.includes(id));
          if (invalid) {
            return res.status(403).json({ message: 'Managers can only refresh targets for their assigned team' });
          }
        } else {
          scopedEmpIds = teamIds;
        }
      }

      const result = await syncMonthlyTargetsAndAlerts({
        month,
        overwriteCustom: req.validatedBody.overwriteCustom,
        employeeIds: scopedEmpIds,
        actor: req.user
      });

      await writePayrollAudit({
        action: 'MONTHLY_TARGETS_GENERATED',
        entityId: `TARGETS-${month}`,
        month,
        actor: req.user,
        notes: `Generated/refreshed ${result.targets.length} monthly target records for ${month}`
      });

      res.json({ success: true, ...result });
    } catch (error) {
      console.error('[PayrollPerformance] Generate targets error:', error);
      res.status(500).json({ message: 'Failed to generate monthly targets' });
    }
  }
);

// ─── 6. INSTALLATION VERIFICATION WORKFLOW ───────────────────────────────────

router.post(
  '/verifications',
  authenticateToken,
  authorizeRole(['worker', 'technician', 'manager', 'admin']),
  validateBody(createInstallationVerificationSchema),
  async (req, res) => {
    try {
      const data = req.validatedBody;
      let targetWorkerId = data.workerId || req.user.employeeId || req.user.username;

      if (req.user.role === 'worker' || req.user.role === 'technician') {
        if (data.workerId && data.workerId !== (req.user.employeeId || req.user.username)) {
          return res.status(403).json({ message: 'Workers can only submit installations for themselves' });
        }
        targetWorkerId = req.user.employeeId || req.user.username;
      }

      const [employees, customers, existingVerifs] = await Promise.all([
        db.find('employees'),
        db.find('customers'),
        db.find('installation_verifications')
      ]);

      const worker = (employees || []).find((e) => e.employeeId === targetWorkerId);
      if (!worker) return res.status(404).json({ message: 'Assigned worker profile not found' });

      if (req.user.role === 'manager' && worker.managerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Managers can only submit installations for assigned team members' });
      }

      const customer = (customers || []).find((c) => c.customerId === data.customerId);
      const instMonth = String(data.installationDate).slice(0, 7);

      // Strict Duplicate Prevention: reject non-rejected duplicates for same customer + date (+ project/task)
      const duplicate = (existingVerifs || []).find((v) => {
        if (String(v.status) === 'Rejected') return false;
        const sameCustDate =
          v.customerId === data.customerId && String(v.installationDate).slice(0, 10) === data.installationDate;
        if (sameCustDate && v.workerId === targetWorkerId) return true;
        if (data.solarProjectId && v.solarProjectId === data.solarProjectId && sameCustDate) return true;
        if (data.taskId && v.taskId === data.taskId) return true;
        return false;
      });

      if (duplicate) {
        return res.status(409).json({
          message: `Duplicate installation claim blocked: Verification ${duplicate.verificationId} already exists for Customer ${data.customerId} on ${data.installationDate}.`,
          existingVerificationId: duplicate.verificationId
        });
      }

      const nowIso = new Date().toISOString();
      const verification = await db.create('installation_verifications', {
        verificationId: `IVR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        customerId: data.customerId,
        customerName: data.customerName || customer?.fullName || data.customerId,
        solarProjectId: data.solarProjectId || null,
        taskId: data.taskId || null,
        workerId: worker.employeeId,
        workerName: worker.fullName || worker.employeeId,
        managerId: worker.managerId || null,
        installationDate: data.installationDate,
        installationMonth: instMonth,
        panelsCount: Number(data.panelsCount),
        panelsVerified: 0,
        systemCapacityKw: data.systemCapacityKw ?? null,
        district: data.district || customer?.district || null,
        address: data.address || customer?.address || null,
        photoUrls: Array.isArray(data.photoUrls) ? data.photoUrls : [],
        evidenceNotes: data.evidenceNotes || '',
        customerConfirmation: Boolean(data.customerConfirmation),
        customerConfirmationCode: data.customerConfirmationCode || null,
        status: data.submitImmediately ? 'Submitted' : 'Pending',
        submittedById: req.user.employeeId || req.user.username,
        submittedByRole: req.user.role,
        approvedById: null,
        approvedByName: null,
        approvedAt: null,
        reviewNotes: '',
        createdAt: nowIso,
        updatedAt: nowIso
      });

      await syncMonthlyTargetsAndAlerts({ month: instMonth, actor: req.user });

      if (worker.managerId) {
        await emitDeduplicatedNotification({
          dedupeKey: `VERIF_SUBMIT:${verification.verificationId}`,
          recipientId: worker.managerId,
          role: 'manager',
          type: 'INSTALLATION_PENDING_REVIEW',
          title: `Installation Pending Review (${verification.panelsCount} panels)`,
          message: `${worker.fullName} submitted ${verification.panelsCount} panels for ${verification.customerName} (${verification.customerId}).`,
          metadata: {
            verificationId: verification.verificationId,
            workerId: worker.employeeId,
            panelsCount: verification.panelsCount
          }
        });
      }

      res.status(201).json({
        success: true,
        message: 'Installation verification submitted for manager/owner approval (pending panels do not count toward verified target until approved).',
        verification
      });
    } catch (error) {
      console.error('[PayrollPerformance] Submit verification error:', error);
      res.status(500).json({ message: 'Failed to submit installation verification' });
    }
  }
);

router.post(
  '/verifications/:id/review',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  validateBody(reviewInstallationVerificationSchema),
  async (req, res) => {
    try {
      const { decision, panelsVerified, reviewNotes, customerConfirmed } = req.validatedBody;
      const verif =
        (await db.findOne('installation_verifications', { _id: req.params.id })) ||
        (await db.findOne('installation_verifications', { verificationId: req.params.id }));

      if (!verif) return res.status(404).json({ message: 'Installation verification record not found' });

      if (verif.workerId === req.user.employeeId) {
        return res.status(403).json({ message: 'Self-approval of your own installation is strictly prohibited' });
      }

      const worker = await db.findOne('employees', { employeeId: verif.workerId });
      if (
        req.user.role === 'manager' &&
        verif.managerId !== req.user.employeeId &&
        worker?.managerId !== req.user.employeeId
      ) {
        return res.status(403).json({ message: 'Access denied: Installation belongs to another manager team' });
      }

      const verifiedCount =
        decision === 'Approved' ? Number(panelsVerified ?? verif.panelsCount) : 0;
      const nowIso = new Date().toISOString();

      const updated = await db.updateOne(
        'installation_verifications',
        { _id: verif._id },
        {
          status: decision,
          panelsVerified: verifiedCount,
          customerConfirmation:
            customerConfirmed !== undefined ? Boolean(customerConfirmed) : verif.customerConfirmation,
          approvedById: req.user.employeeId || req.user.username,
          approvedByName: req.user.fullName || req.user.username,
          approvedAt: nowIso,
          reviewNotes: reviewNotes || (decision === 'Approved' ? 'Verified and approved' : 'Rejected'),
          updatedAt: nowIso
        }
      );

      // Recompute monthly targets & milestone notifications
      const syncResult = await syncMonthlyTargetsAndAlerts({
        month: verif.installationMonth || String(verif.installationDate).slice(0, 7),
        actor: req.user
      });

      const workerTarget = syncResult.targets.find((t) => t.employeeId === verif.workerId);
      const users = await db.find('users');
      const workerUser = (users || []).find((u) => u.employeeId === verif.workerId);
      const workerEmail = worker?.email || workerUser?.email;

      await emitDeduplicatedNotification({
        dedupeKey: `VERIF_REVIEW:${verif.verificationId}:${decision}:${nowIso.slice(0, 16)}`,
        recipientId: verif.workerId,
        role: 'worker',
        type: decision === 'Approved' ? 'INSTALLATION_APPROVED' : 'INSTALLATION_REJECTED',
        title:
          decision === 'Approved'
            ? `Installation Approved (+${verifiedCount} verified panels)`
            : `Installation Verification Rejected`,
        message:
          decision === 'Approved'
            ? `Your installation for ${verif.customerName} (${verifiedCount} panels on ${verif.installationDate}) was approved by ${req.user.fullName || req.user.username}. Monthly progress: ${workerTarget?.completedPanels || 0}/${workerTarget?.effectiveTargetPanels || 7}.`
            : `Installation ${verif.verificationId} for ${verif.customerName} was rejected: ${reviewNotes}`,
        metadata: {
          verificationId: verif.verificationId,
          customerId: verif.customerId,
          panelsVerified: verifiedCount,
          decision
        },
        emailOptions: workerEmail ? { to: workerEmail, recipientName: verif.workerName } : null
      });

      await writePayrollAudit({
        action: decision === 'Approved' ? 'INSTALLATION_APPROVED' : 'INSTALLATION_REJECTED',
        entityId: verif.verificationId,
        targetEmployeeId: verif.workerId,
        month: verif.installationMonth,
        actor: req.user,
        before: { status: verif.status, panelsVerified: verif.panelsVerified },
        after: { status: decision, panelsVerified: verifiedCount, reviewNotes },
        notes: `${decision} verification ${verif.verificationId} (${verifiedCount} panels)`
      });

      res.json({
        success: true,
        message: `Installation ${decision.toLowerCase()}`,
        verification: updated,
        workerTarget
      });
    } catch (error) {
      console.error('[PayrollPerformance] Review verification error:', error);
      res.status(500).json({ message: 'Failed to review installation verification' });
    }
  }
);

// Explicit tampering guard: workers cannot alter or delete verified installation counts
router.all(
  '/verifications/:id',
  authenticateToken,
  async (req, res) => {
    if (req.method === 'GET') {
      const verif =
        (await db.findOne('installation_verifications', { _id: req.params.id })) ||
        (await db.findOne('installation_verifications', { verificationId: req.params.id }));
      if (!verif) return res.status(404).json({ message: 'Verification record not found' });
      if (req.user.role === 'worker' && verif.workerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied' });
      }
      if (req.user.role === 'manager' && verif.managerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied' });
      }
      return res.json(verif);
    }

    if (req.user.role === 'worker' || req.user.role === 'technician') {
      return res.status(403).json({
        message: 'Workers are prohibited from modifying or deleting submitted/verified panel counts directly.'
      });
    }
    return res.status(405).json({ message: 'Use /verifications/:id/review to approve or reject installation records.' });
  }
);

// ─── 7. PAYROLL GENERATION, ADJUSTMENTS, APPROVAL & POST-LOCK CORRECTIONS ────

router.post(
  '/payroll/generate',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  validateBody(generatePayrollSchema),
  async (req, res) => {
    try {
      const month = req.validatedBody.month || getCurrentISTMonth();
      let scopedIds = req.validatedBody.employeeIds || null;

      if (req.user.role === 'manager') {
        const employees = await db.find('employees');
        const allowedIds = (employees || [])
          .filter((e) => e.managerId === req.user.employeeId || e.employeeId === req.user.employeeId)
          .map((e) => e.employeeId);
        if (scopedIds) {
          const outside = scopedIds.find((id) => !allowedIds.includes(id));
          if (outside) {
            return res.status(403).json({ message: 'Managers can only generate draft reports for their assigned team' });
          }
        } else {
          scopedIds = allowedIds;
        }
      }

      const result = await generateMonthlyPerformanceAndDraftPayroll({
        month,
        employeeIds: scopedIds,
        managerEvaluationScores: req.validatedBody.managerEvaluationScores || {},
        actor: req.user
      });

      await writePayrollAudit({
        action: 'MONTHLY_PAYROLL_GENERATED',
        entityId: `PAYROLL-${month}`,
        month,
        actor: req.user,
        notes: `Generated ${result.payrollRecords.length} draft payroll & monthly performance records for ${month}`
      });

      res.json({
        success: true,
        message: `Generated ${result.payrollRecords.length} performance & draft payroll records for ${month}`,
        ...result
      });
    } catch (error) {
      console.error('[PayrollPerformance] Payroll generate error:', error);
      res.status(500).json({ message: 'Failed to generate monthly performance and payroll records' });
    }
  }
);

router.post(
  '/payroll/:id/adjustments',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  validateBody(createPayrollAdjustmentSchema),
  async (req, res) => {
    try {
      const payroll =
        (await db.findOne('payroll_records', { _id: req.params.id })) ||
        (await db.findOne('payroll_records', { payrollId: req.params.id }));

      if (!payroll) return res.status(404).json({ message: 'Payroll record not found' });
      if (payroll.isLocked) {
        return res.status(409).json({
          message: 'Payroll record is finalized and locked. Only the Owner can apply an audited post-lock correction.'
        });
      }

      if (req.user.role === 'manager') {
        if (payroll.employeeId === req.user.employeeId) {
          return res.status(403).json({ message: 'Managers cannot propose or approve adjustments to their own salary.' });
        }
        const emp = await db.findOne('employees', { employeeId: payroll.employeeId });
        if (emp?.managerId !== req.user.employeeId && payroll.managerId !== req.user.employeeId) {
          return res.status(403).json({ message: 'Managers can only propose adjustments for their assigned workers.' });
        }
      }

      const data = req.validatedBody;
      const nowIso = new Date().toISOString();
      const adjustment = await db.create('payroll_adjustments', {
        adjustmentId: `ADJ-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: payroll.payrollId,
        month: payroll.month,
        employeeId: payroll.employeeId,
        employeeName: payroll.employeeName,
        adjustmentType: data.adjustmentType,
        direction: data.direction,
        amount: Number(data.amount),
        reason: data.reason,
        formulaNote: data.formulaNote || '',
        legalBasis: data.legalBasis || '',
        status: 'Pending',
        isPostLockCorrection: false,
        requestedById: req.user.employeeId || req.user.username,
        requestedByName: req.user.fullName || req.user.username,
        requestedByRole: req.user.role,
        reviewedById: null,
        reviewedByName: null,
        reviewedAt: null,
        reviewNotes: '',
        createdAt: nowIso
      });

      const updatedPayroll = await recomputeSinglePayrollFromAdjustments({
        payroll,
        month: payroll.month,
        actor: req.user
      });

      await emitDeduplicatedNotification({
        dedupeKey: `ADJ_AWAITING:${adjustment.adjustmentId}`,
        recipientId: 'ADMIN',
        role: 'admin',
        type: 'SALARY_AWAITING_APPROVAL',
        title: `Salary Adjustment Awaiting Owner Approval`,
        message: `${req.user.fullName || req.user.username} requested a ${data.direction} of ₹${Number(data.amount).toLocaleString('en-IN')} (${data.adjustmentType}) for ${payroll.employeeName} (${payroll.month}). Reason: ${data.reason}`,
        metadata: { payrollId: payroll.payrollId, adjustmentId: adjustment.adjustmentId, month: payroll.month }
      });

      res.status(201).json({ success: true, adjustment, payroll: updatedPayroll });
    } catch (error) {
      console.error('[PayrollPerformance] Create adjustment error:', error);
      res.status(500).json({ message: 'Failed to create salary adjustment request' });
    }
  }
);

router.post(
  '/payroll/:id/adjustments/:adjId/review',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(reviewAdjustmentSchema),
  async (req, res) => {
    try {
      const payroll =
        (await db.findOne('payroll_records', { _id: req.params.id })) ||
        (await db.findOne('payroll_records', { payrollId: req.params.id }));
      if (!payroll) return res.status(404).json({ message: 'Payroll record not found' });
      if (payroll.isLocked) {
        return res.status(409).json({ message: 'Payroll is already locked. Use post-lock correction instead.' });
      }

      const adj =
        (await db.findOne('payroll_adjustments', { _id: req.params.adjId })) ||
        (await db.findOne('payroll_adjustments', { adjustmentId: req.params.adjId }));
      if (!adj || adj.payrollId !== payroll.payrollId) {
        return res.status(404).json({ message: 'Adjustment record not found for this payroll' });
      }

      const { decision, reviewNotes } = req.validatedBody;
      const nowIso = new Date().toISOString();
      const updatedAdj = await db.updateOne(
        'payroll_adjustments',
        { _id: adj._id },
        {
          status: decision,
          reviewedById: req.user.employeeId || req.user.username,
          reviewedByName: req.user.fullName || req.user.username || 'Owner',
          reviewedAt: nowIso,
          reviewNotes: reviewNotes || ''
        }
      );

      const updatedPayroll = await recomputeSinglePayrollFromAdjustments({
        payroll,
        month: payroll.month,
        actor: req.user
      });

      await writePayrollAudit({
        action: decision === 'Approved' ? 'SALARY_ADJUSTMENT_APPROVED' : 'SALARY_ADJUSTMENT_REJECTED',
        entityId: adj.adjustmentId,
        targetEmployeeId: payroll.employeeId,
        month: payroll.month,
        actor: req.user,
        before: { status: adj.status },
        after: { status: decision, amount: adj.amount, direction: adj.direction, finalPayableSalary: updatedPayroll.finalPayableSalary },
        notes: `${decision} adjustment ₹${adj.amount} (${adj.direction}): ${adj.reason}${reviewNotes ? ` | Note: ${reviewNotes}` : ''}`
      });

      res.json({ success: true, adjustment: updatedAdj, payroll: updatedPayroll });
    } catch (error) {
      console.error('[PayrollPerformance] Review adjustment error:', error);
      res.status(500).json({ message: 'Failed to review salary adjustment' });
    }
  }
);

router.post(
  '/payroll/:id/approve',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(approvePayrollSchema),
  async (req, res) => {
    try {
      const payroll =
        (await db.findOne('payroll_records', { _id: req.params.id })) ||
        (await db.findOne('payroll_records', { payrollId: req.params.id }));
      if (!payroll) return res.status(404).json({ message: 'Payroll record not found' });

      const adjs = await db.find('payroll_adjustments', { payrollId: payroll.payrollId });
      const pendingAdj = (adjs || []).filter((a) => a.status === 'Pending');
      if (pendingAdj.length > 0) {
        return res.status(400).json({
          message: `Cannot finalize payroll while ${pendingAdj.length} adjustment(s) remain Pending review. Please approve or reject every adjustment first.`
        });
      }

      const recomputed = await recomputeSinglePayrollFromAdjustments({
        payroll,
        month: payroll.month,
        actor: req.user
      });

      const nowIso = new Date().toISOString();
      const lockFlag = req.validatedBody.lockPayroll !== false;
      const finalPayroll = await db.updateOne(
        'payroll_records',
        { _id: recomputed._id },
        {
          approvalStatus: 'Approved',
          isLocked: lockFlag,
          lockedAt: lockFlag ? nowIso : null,
          approvedById: req.user.employeeId || req.user.username,
          approvedByName: req.user.fullName || req.user.username || 'Owner',
          approvedAt: nowIso,
          approvalNotes: req.validatedBody.approvalNotes || 'Approved by Owner'
        }
      );

      await db.create('payroll_approvals', {
        approvalId: `APR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: finalPayroll.payrollId,
        month: finalPayroll.month,
        employeeId: finalPayroll.employeeId,
        employeeName: finalPayroll.employeeName,
        action: lockFlag ? 'PAYROLL_APPROVED_AND_LOCKED' : 'PAYROLL_APPROVED',
        status: 'Approved',
        finalPayableSalary: finalPayroll.finalPayableSalary,
        approvedById: req.user.employeeId || req.user.username,
        approvedByName: req.user.fullName || req.user.username || 'Owner',
        notes: finalPayroll.approvalNotes,
        createdAt: nowIso
      });

      await writePayrollAudit({
        action: lockFlag ? 'PAYROLL_APPROVED_AND_LOCKED' : 'PAYROLL_APPROVED',
        entityId: finalPayroll.payrollId,
        targetEmployeeId: finalPayroll.employeeId,
        month: finalPayroll.month,
        actor: req.user,
        before: { approvalStatus: payroll.approvalStatus, isLocked: payroll.isLocked },
        after: { approvalStatus: 'Approved', isLocked: lockFlag, finalPayableSalary: finalPayroll.finalPayableSalary },
        notes: `Final salary ₹${finalPayroll.finalPayableSalary.toLocaleString('en-IN')} approved${lockFlag ? ' and locked' : ''} for ${finalPayroll.employeeName}`
      });

      const [emp, users] = await Promise.all([
        db.findOne('employees', { employeeId: finalPayroll.employeeId }),
        db.find('users')
      ]);
      const empUser = (users || []).find((u) => u.employeeId === finalPayroll.employeeId);
      const email = emp?.email || empUser?.email;

      await emitDeduplicatedNotification({
        dedupeKey: `SALARY_APPROVED:${finalPayroll.payrollId}:${nowIso.slice(0, 16)}`,
        recipientId: finalPayroll.employeeId,
        role: normalizeEmployeeRole(finalPayroll.role),
        type: 'SALARY_APPROVED',
        title: `Salary Approved for ${finalPayroll.month}`,
        message: `Your monthly salary for ${finalPayroll.month} has been approved by the Owner. Net payable: ₹${Number(finalPayroll.finalPayableSalary).toLocaleString('en-IN')} (${finalPayroll.completedPanels}/${finalPayroll.targetPanels} verified panels).`,
        metadata: {
          month: finalPayroll.month,
          earnedFixedWages: `₹${Number(finalPayroll.earnedFixedWages).toLocaleString('en-IN')}`,
          performanceIncentive: `₹${Number(finalPayroll.performanceIncentive).toLocaleString('en-IN')}`,
          finalPayableSalary: `₹${Number(finalPayroll.finalPayableSalary).toLocaleString('en-IN')}`
        },
        emailOptions: email ? { to: email, recipientName: finalPayroll.employeeName } : null
      });

      res.json({ success: true, message: 'Monthly salary approved & finalized', payroll: finalPayroll });
    } catch (error) {
      console.error('[PayrollPerformance] Approve payroll error:', error);
      res.status(500).json({ message: 'Failed to approve monthly salary' });
    }
  }
);

router.post(
  '/payroll/:id/correct',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(postLockCorrectionSchema),
  async (req, res) => {
    try {
      const payroll =
        (await db.findOne('payroll_records', { _id: req.params.id })) ||
        (await db.findOne('payroll_records', { payrollId: req.params.id }));
      if (!payroll) return res.status(404).json({ message: 'Payroll record not found' });

      const data = req.validatedBody;
      const nowIso = new Date().toISOString();
      const correctionAdj = await db.create('payroll_adjustments', {
        adjustmentId: `CORR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: payroll.payrollId,
        month: payroll.month,
        employeeId: payroll.employeeId,
        employeeName: payroll.employeeName,
        adjustmentType: data.adjustmentType,
        direction: data.direction,
        amount: Number(data.amount),
        reason: data.reason,
        formulaNote: data.formulaNote || 'Owner Post-Lock Audited Correction',
        legalBasis: data.legalBasis || 'Owner Audited Correction',
        status: 'Approved',
        isPostLockCorrection: true,
        requestedById: req.user.employeeId || req.user.username,
        requestedByName: req.user.fullName || req.user.username || 'Owner',
        requestedByRole: 'admin',
        reviewedById: req.user.employeeId || req.user.username,
        reviewedByName: req.user.fullName || req.user.username || 'Owner',
        reviewedAt: nowIso,
        reviewNotes: `Post-lock correction: ${data.reason}`,
        createdAt: nowIso
      });

      const updatedPayroll = await recomputeSinglePayrollFromAdjustments({
        payroll,
        month: payroll.month,
        actor: req.user
      });

      const finalUpdated = await db.updateOne(
        'payroll_records',
        { _id: updatedPayroll._id },
        {
          correctionCount: (Number(payroll.correctionCount) || 0) + 1,
          lastCorrectedAt: nowIso,
          lastCorrectedBy: req.user.fullName || req.user.username || 'Owner'
        }
      );

      await db.create('payroll_approvals', {
        approvalId: `CAP-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        payrollId: payroll.payrollId,
        month: payroll.month,
        employeeId: payroll.employeeId,
        employeeName: payroll.employeeName,
        action: 'POST_LOCK_CORRECTION',
        status: 'Approved',
        finalPayableSalary: finalUpdated.finalPayableSalary,
        approvedById: req.user.employeeId || req.user.username,
        approvedByName: req.user.fullName || req.user.username || 'Owner',
        notes: `${data.direction} ₹${data.amount} (${data.adjustmentType}): ${data.reason}`,
        createdAt: nowIso
      });

      await writePayrollAudit({
        action: 'PAYROLL_POST_LOCK_CORRECTION',
        entityId: correctionAdj.adjustmentId,
        targetEmployeeId: payroll.employeeId,
        month: payroll.month,
        actor: req.user,
        before: { finalPayableSalary: payroll.finalPayableSalary },
        after: { finalPayableSalary: finalUpdated.finalPayableSalary, adjustmentId: correctionAdj.adjustmentId },
        notes: `Post-lock correction (${data.direction} ₹${data.amount}): ${data.reason}`
      });

      res.json({ success: true, message: 'Audited post-lock correction applied', correction: correctionAdj, payroll: finalUpdated });
    } catch (error) {
      console.error('[PayrollPerformance] Post-lock correction error:', error);
      res.status(500).json({ message: 'Failed to apply post-lock correction' });
    }
  }
);

// Owner direct edit of any employee's payable salary amount (works on PREVIEW, Draft, or Locked Unpaid)
router.put(
  '/owner/payroll/:employeeId/amount',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(ownerEditEmployeeSalarySchema),
  async (req, res) => {
    try {
      const month = req.validatedBody.month || getCurrentISTMonth();
      const updatedPayroll = await applyOwnerSalaryAmountEdit({
        employeeId: req.params.employeeId,
        month,
        newAmount: req.validatedBody.newAmount,
        reason: req.validatedBody.reason,
        updateBaseStructure: req.validatedBody.updateBaseStructure,
        resetToFormula: req.validatedBody.resetToFormula,
        actor: req.user
      });
      res.json({
        success: true,
        message: req.validatedBody.resetToFormula
          ? `Reset ${updatedPayroll.employeeName} salary to ₹${Number(updatedPayroll.finalPayableSalary).toLocaleString('en-IN')}`
          : `Updated ${updatedPayroll.employeeName} salary for ${month} to ₹${Number(updatedPayroll.finalPayableSalary).toLocaleString('en-IN')}`,
        payroll: updatedPayroll
      });
    } catch (error) {
      console.error('[PayrollPerformance] Owner edit salary amount error:', error);
      res.status(error.statusCode || 500).json({
        message: error.message || 'Failed to update employee salary amount'
      });
    }
  }
);

// Owner register & verify an employee's UPI ID directly (encrypted at rest; never exposed in worker views)
router.post(
  '/owner/employees/:employeeId/upi',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(registerUpiSchema),
  async (req, res) => {
    try {
      const result = await verifyAndSaveEmployeeUpiByOwner({
        employeeId: req.params.employeeId,
        upiVpa: req.validatedBody.upiVpa,
        accountHolderName: req.validatedBody.accountHolderName,
        actor: req.user
      });
      if (!result.ok) {
        return res.status(result.statusCode || 400).json({ success: false, message: result.message });
      }
      res.json({
        success: true,
        message: `UPI ID verified (${result.upiDetails.maskedVpa}) for ${result.upiDetails.verifiedName}`,
        upiDetails: result.upiDetails
      });
    } catch (error) {
      console.error('[PayrollPerformance] Owner UPI verify error:', error);
      res.status(500).json({ message: 'Failed to verify and save employee UPI ID' });
    }
  }
);

// Owner single-employee 1-click Pay Now (supports registering UPI + optional salary update + payout)
router.post(
  '/owner/payroll/:employeeId/pay',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(ownerEmployeePayNowSchema),
  async (req, res) => {
    try {
      const employeeId = req.params.employeeId;
      const month = req.validatedBody.month || getCurrentISTMonth();
      const emp = await db.findOne('employees', { employeeId });
      if (!emp) return res.status(404).json({ message: 'Employee not found' });

      const existingPay = await db.findOne('payroll_records', { month, employeeId });
      if (existingPay && (existingPay.paymentStatus === 'Paid' || existingPay.paymentStatus === 'Payment Processing')) {
        return res.status(409).json({
          message: `Salary for ${emp.fullName || employeeId} (${month}) is already "${existingPay.paymentStatus}".`
        });
      }

      if (req.validatedBody.upiVpa) {
        const upiOutcome = await verifyAndSaveEmployeeUpiByOwner({
          employeeId,
          upiVpa: req.validatedBody.upiVpa,
          accountHolderName: req.validatedBody.accountHolderName || emp.fullName,
          actor: req.user
        });
        if (!upiOutcome.ok) {
          return res.status(upiOutcome.statusCode || 400).json({
            success: false,
            message: upiOutcome.message
          });
        }
      }

      const upiRec = await db.findOne('employee_upi_details', { employeeId });
      if (!upiRec || upiRec.verificationStatus !== 'VERIFIED' || !upiRec.encryptedVpa) {
        return res.status(400).json({
          success: false,
          requiresUpi: true,
          message: `No verified UPI ID is registered for ${emp.fullName || employeeId}. Please enter a valid UPI ID (e.g. name@okaxis) to verify and pay.`
        });
      }

      if (req.validatedBody.overrideAmount !== undefined) {
        await applyOwnerSalaryAmountEdit({
          employeeId,
          month,
          newAmount: req.validatedBody.overrideAmount,
          reason: req.validatedBody.reason || `Owner payout amount set during ${month} payment`,
          actor: req.user
        });
      }

      const result = await approveAndPayMonthlyPayroll({
        month,
        employeeIds: [employeeId],
        approvalNotes: req.validatedBody.approvalNotes || `Direct Owner UPI payout for ${emp.fullName || employeeId}`,
        actor: req.user
      });

      if (result.insufficientFunds) {
        return res.status(400).json({ success: false, ...result });
      }
      if (result.alreadySettled) {
        return res.status(409).json({ success: false, ...result });
      }

      const singleRes = result.results?.[0] || {};
      if (singleRes.status === 'FAILED' || singleRes.status === 'REVERSED') {
        return res.status(400).json({
          success: false,
          payoutFailed: true,
          message: singleRes.failureReason || `Payout ${singleRes.status} for ${emp.fullName || employeeId}`,
          ...result
        });
      }

      res.json({
        success: true,
        message:
          singleRes.status === 'SUCCESS'
            ? `Paid ₹${Number(singleRes.amount || 0).toLocaleString('en-IN')} to ${emp.fullName || employeeId} (${upiRec.maskedVpa}). UTR: ${singleRes.utr}`
            : `Payout initiated (${singleRes.status}) for ${emp.fullName || employeeId} — ₹${Number(singleRes.amount || 0).toLocaleString('en-IN')}.`,
        ...result
      });
    } catch (error) {
      console.error('[PayrollPerformance] Owner single pay error:', error);
      res.status(error.statusCode || 500).json({
        message: error.message || 'Failed to pay employee salary'
      });
    }
  }
);

// ─── 8. EXCEL REPORT EXPORT (Owner Full / Manager Team-Scoped / Worker 403) ─

router.get(
  '/export/excel',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  async (req, res) => {
    try {
      const month = resolveQueryMonth(req.query.month);
      const scope = req.user.role === 'admin' ? 'owner' : 'manager';

      await syncMonthlyTargetsAndAlerts({ month });

      const { buffer, fileName } = await buildPayrollPerformanceExcelBuffer({
        month,
        scope,
        managerId: scope === 'manager' ? req.user.employeeId : null,
        actorLabel: req.user.fullName || req.user.username || req.user.role
      });

      await writePayrollAudit({
        action: 'PAYROLL_PERFORMANCE_EXCEL_EXPORTED',
        entityId: fileName,
        month,
        actor: req.user,
        notes: `Exported ${scope} Excel report (${fileName})`
      });

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      console.error('[PayrollPerformance] Excel export error:', error);
      res.status(500).json({ message: 'Failed to export Excel report' });
    }
  }
);

// ─── 9. WORKER / MANAGER SECURE UPI REGISTRATION & VERIFICATION ──────────────

router.get(
  '/upi/me',
  authenticateToken,
  authorizeRole(['worker', 'technician', 'manager', 'admin']),
  async (req, res) => {
    try {
      const targetEmpId = req.user.employeeId || req.user.username;
      const rec = await db.findOne('employee_upi_details', { employeeId: targetEmpId });
      if (!rec) return res.json({ registered: false, upiDetails: null });
      return res.json({
        registered: true,
        upiDetails: {
          employeeId: rec.employeeId,
          maskedVpa: rec.maskedVpa,
          verifiedName: rec.verifiedName,
          verificationStatus: rec.verificationStatus,
          provider: rec.provider,
          verifiedAt: rec.verifiedAt || null,
          lastFailureReason: rec.lastFailureReason || null,
          updatedAt: rec.updatedAt || null
        }
      });
    } catch (error) {
      res.status(500).json({ message: 'Failed to load UPI details' });
    }
  }
);

router.post(
  '/upi/register',
  authenticateToken,
  authorizeRole(['worker', 'technician', 'manager']),
  validateBody(registerUpiSchema),
  async (req, res) => {
    try {
      const targetEmpId = req.user.employeeId;
      if (!targetEmpId) {
        return res.status(400).json({ message: 'Employee profile ID is required for UPI registration' });
      }
      const emp = await db.findOne('employees', { employeeId: targetEmpId });
      if (!emp) return res.status(404).json({ message: 'Employee profile not found' });

      const { upiVpa, accountHolderName, verifyNow } = req.validatedBody;
      const cleanVpa = normalizeVpa(upiVpa);
      const masked = maskUpiVpa(cleanVpa);
      const cfg = await getPayoutProviderConfig();

      let verRes = { verified: false, status: 'PENDING_VERIFICATION', provider: cfg.effectiveChannel };
      if (verifyNow !== false) {
        verRes = await verifyUpiBeneficiary({
          vpa: cleanVpa,
          fullName: accountHolderName || emp.fullName,
          phone: emp.mobileNumber || emp.phone || '9999999999',
          email: emp.email,
          employeeId: targetEmpId,
          config: cfg
        });
      }

      if (!verRes.verified && verifyNow !== false) {
        await writePayrollAudit({
          action: 'UPI_VERIFICATION_FAILED',
          entityId: targetEmpId,
          targetEmployeeId: targetEmpId,
          actor: req.user,
          notes: `UPI verification failed for ${masked}: ${verRes.reason}`
        });
        return res.status(400).json({
          message: verRes.reason || 'UPI ID could not be verified with payment provider',
          verificationStatus: 'FAILED',
          maskedVpa: masked
        });
      }

      const nowIso = new Date().toISOString();
      const existing = await db.findOne('employee_upi_details', { employeeId: targetEmpId });
      const payload = {
        upiRecordId: existing?.upiRecordId || `UPI-${targetEmpId}`,
        employeeId: targetEmpId,
        employeeName: emp.fullName || targetEmpId,
        role: normalizeEmployeeRole(emp.role),
        encryptedVpa: encryptUpiVpa(cleanVpa),
        vpaHash: hashUpiVpa(cleanVpa),
        maskedVpa: masked,
        verifiedName: verRes.verifiedName || accountHolderName || emp.fullName,
        verificationStatus: verRes.verified ? 'VERIFIED' : 'PENDING_VERIFICATION',
        provider: verRes.provider || cfg.effectiveChannel,
        providerReference: verRes.providerReference || null,
        contactId: verRes.contactId || null,
        fundAccountId: verRes.fundAccountId || null,
        lastFailureReason: null,
        verifiedAt: verRes.verified ? nowIso : null,
        updatedAt: nowIso
      };

      const saved = existing
        ? await db.updateOne('employee_upi_details', { _id: existing._id }, payload)
        : await db.create('employee_upi_details', { ...payload, createdAt: nowIso });

      if (verRes.verified) {
        await emitDeduplicatedNotification({
          dedupeKey: `UPI_VERIFIED:${targetEmpId}:${payload.vpaHash.slice(0, 10)}:${nowIso.slice(0, 16)}`,
          recipientId: targetEmpId,
          role: normalizeEmployeeRole(emp.role),
          type: 'UPI_VERIFIED',
          title: 'UPI ID Verified for Direct Salary Payouts',
          message: `Your UPI ID (${masked}) verified cleanly via ${payload.provider}. Monthly salary payouts will credit here directly.`,
          metadata: { maskedVpa: masked, provider: payload.provider }
        });
      }

      await writePayrollAudit({
        action: existing ? 'UPI_DETAILS_UPDATED' : 'UPI_DETAILS_REGISTERED',
        entityId: payload.upiRecordId,
        targetEmployeeId: targetEmpId,
        actor: req.user,
        after: { maskedVpa: masked, verificationStatus: payload.verificationStatus, provider: payload.provider },
        notes: `${existing ? 'Updated' : 'Registered'} & verified UPI ${masked} via ${payload.provider}`
      });

      res.json({
        success: true,
        message: 'UPI ID registered and verified securely',
        upiDetails: {
          employeeId: saved.employeeId,
          maskedVpa: saved.maskedVpa,
          verifiedName: saved.verifiedName,
          verificationStatus: saved.verificationStatus,
          provider: saved.provider,
          verifiedAt: saved.verifiedAt
        }
      });
    } catch (error) {
      console.error('[PayrollPerformance] UPI register error:', error);
      res.status(500).json({ message: 'Failed to register UPI ID' });
    }
  }
);

// ─── 10. MANAGER TEAM PAYROLL PREPARATION & SUBMISSION ────────────────────────

router.post(
  '/manager/submit-team-payroll',
  authenticateToken,
  authorizeRole(['manager']),
  validateBody(managerSubmitTeamPayrollSchema),
  async (req, res) => {
    try {
      const month = req.validatedBody.month || getCurrentISTMonth();
      const result = await submitManagerTeamPayroll({
        managerId: req.user.employeeId,
        month,
        proposals: req.validatedBody.proposals || [],
        managerNotes: req.validatedBody.managerNotes || '',
        actor: req.user
      });

      await writePayrollAudit({
        action: 'MANAGER_TEAM_PAYROLL_SUBMITTED',
        entityId: result.batch.batchId,
        targetEmployeeId: req.user.employeeId,
        month,
        actor: req.user,
        notes: `Submitted ${result.workerPayrolls.length} worker salaries (₹${result.batch.workerTotalAmount}) + manager evaluation (${result.managerMetrics.managerialScore}%)`
      });

      res.json({
        success: true,
        message: `Team payroll for ${month} submitted to Owner for automated payout approval`,
        ...result
      });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
      console.error('[PayrollPerformance] Manager submit team payroll error:', error);
      res.status(500).json({ message: 'Failed to submit team payroll' });
    }
  }
);

// ─── 11. OWNER ONE-CLICK "APPROVE & PAY" & PAYOUT SETTINGS ───────────────────

router.post(
  '/owner/approve-and-pay',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(ownerApproveAndPaySchema),
  async (req, res) => {
    try {
      const month = req.validatedBody.month || getCurrentISTMonth();
      const result = await approveAndPayMonthlyPayroll({
        month,
        payrollIds: req.validatedBody.payrollIds || null,
        requireAsyncWebhook: Boolean(req.validatedBody.requireAsyncWebhook),
        approvalNotes: req.validatedBody.approvalNotes || 'Approved & paid via Owner Automated Payroll Portal',
        actor: req.user
      });

      await writePayrollAudit({
        action: 'OWNER_APPROVE_AND_PAY',
        entityId: result.batch?.batchId || `PAY-${month}`,
        month,
        actor: req.user,
        notes: result.insufficientFunds
          ? `Blocked due to insufficient balance (deficit ₹${result.deficit})`
          : `Authorized ${month} batch payout: Paid ${result.summary?.paidCount || 0}, Processing ${result.summary?.processingCount || 0}, Failed ${result.summary?.failedCount || 0}, Total Disbursed ₹${result.summary?.totalDisbursed || 0}`
      });

      if (result.insufficientFunds) {
        return res.status(400).json(result);
      }

      res.json({ success: true, ...result });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
      console.error('[PayrollPerformance] Approve & Pay error:', error);
      res.status(500).json({ message: 'Failed to execute Approve & Pay batch' });
    }
  }
);

router.post(
  '/owner/payouts/:txnId/retry',
  authenticateToken,
  authorizeRole(['admin']),
  async (req, res) => {
    try {
      const result = await retryPayoutTransaction({
        transactionId: req.params.txnId,
        actor: req.user,
        requireAsyncWebhook: Boolean(req.body?.requireAsyncWebhook)
      });

      await writePayrollAudit({
        action: 'PAYOUT_TRANSACTION_RETRIED',
        entityId: result.transaction.transactionId,
        targetEmployeeId: result.transaction.employeeId,
        month: result.transaction.month,
        actor: req.user,
        notes: `Retried failed transaction ${req.params.txnId} -> ${result.transaction.status}`
      });

      res.json({ success: true, ...result });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
      console.error('[PayrollPerformance] Retry payout error:', error);
      res.status(500).json({ message: 'Failed to retry UPI payout' });
    }
  }
);

router.put(
  '/owner/payout-settings',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(ownerPayoutSettingsSchema),
  async (req, res) => {
    try {
      const body = req.validatedBody;
      const nowIso = new Date().toISOString();
      const existing = await db.findOne('settings', { key: 'payout_provider' });
      const prevSecrets = existing || {};

      const nextProviderDoc = {
        key: 'payout_provider',
        provider: body.provider ?? prevSecrets.provider ?? 'sandbox',
        mode: body.mode ?? prevSecrets.mode ?? 'sandbox',
        autoSettleSandbox:
          body.autoSettleSandbox !== undefined ? Boolean(body.autoSettleSandbox) : prevSecrets.autoSettleSandbox !== false,
        sandboxBalance:
          body.sandboxBalance !== undefined ? Number(body.sandboxBalance) : prevSecrets.sandboxBalance ?? 500000,
        cashfreeClientId: body.cashfreeClientId !== undefined ? body.cashfreeClientId : prevSecrets.cashfreeClientId,
        cashfreeClientSecret:
          body.cashfreeClientSecret !== undefined ? body.cashfreeClientSecret : prevSecrets.cashfreeClientSecret,
        cashfreeWebhookSecret:
          body.cashfreeWebhookSecret !== undefined ? body.cashfreeWebhookSecret : prevSecrets.cashfreeWebhookSecret,
        razorpayxKeyId: body.razorpayxKeyId !== undefined ? body.razorpayxKeyId : prevSecrets.razorpayxKeyId,
        razorpayxKeySecret:
          body.razorpayxKeySecret !== undefined ? body.razorpayxKeySecret : prevSecrets.razorpayxKeySecret,
        razorpayxAccountNumber:
          body.razorpayxAccountNumber !== undefined ? body.razorpayxAccountNumber : prevSecrets.razorpayxAccountNumber,
        razorpayxWebhookSecret:
          body.razorpayxWebhookSecret !== undefined ? body.razorpayxWebhookSecret : prevSecrets.razorpayxWebhookSecret,
        updatedBy: req.user.employeeId || req.user.username,
        updatedAt: nowIso
      };

      if (existing) {
        await db.updateOne('settings', { _id: existing._id }, nextProviderDoc);
      } else {
        await db.create('settings', { ...nextProviderDoc, createdAt: nowIso });
      }

      const schedule = await updatePayrollScheduleConfig(body, req.user);
      const cfg = await getPayoutProviderConfig();

      await writePayrollAudit({
        action: 'PAYOUT_SETTINGS_UPDATED',
        entityId: 'PAYOUT_CONFIG',
        actor: req.user,
        notes: `Updated payout provider (${cfg.provider}, mode=${cfg.mode}, sandboxBalance=₹${cfg.sandboxBalance}) & payroll dates (cutoff day ${schedule.cutoffDayOfMonth}, pay day ${schedule.payrollDayOfMonth})`
      });

      res.json({
        success: true,
        message: 'Payout provider and payroll schedule saved securely',
        payoutConfig: sanitizePayoutConfigForFrontend(cfg),
        payrollSchedule: schedule
      });
    } catch (error) {
      console.error('[PayrollPerformance] Save payout settings error:', error);
      res.status(500).json({ message: 'Failed to update payout settings' });
    }
  }
);

router.post(
  '/owner/run-schedule-check',
  authenticateToken,
  authorizeRole(['admin']),
  async (req, res) => {
    try {
      const result = await evaluateScheduledPayrollCycle(new Date(), { force: true });
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(500).json({ message: 'Failed to run scheduled payroll cycle check' });
    }
  }
);

// ─── 12. DOWNLOADABLE SALARY STATEMENT (ROLE SCOPED) ─────────────────────────

router.get(
  '/payroll/:id/statement',
  authenticateToken,
  authorizeRole(['worker', 'technician', 'manager', 'admin']),
  async (req, res) => {
    try {
      let pay =
        (await db.findOne('payroll_records', { payrollId: req.params.id })) ||
        (await db.findOne('payroll_records', { _id: req.params.id }));

      if (!pay) {
        const previewMatch = String(req.params.id || '').match(/^PREVIEW-(\d{4}-\d{2})-(.+)$/);
        if (previewMatch) {
          const [, previewMonth, previewEmpId] = previewMatch;
          const allEmps = deduplicateEmployees((await db.find('employees')) || []);
          const targetEmp = allEmps.find((e) => e.employeeId === previewEmpId);
          if (targetEmp) {
            const existingForMonth = (await db.find('payroll_records', { month: previewMonth }))
              .find((p) => p.employeeId === previewEmpId);
            if (existingForMonth) {
              pay = existingForMonth;
            } else {
              const [structures, targets, adjustments, leaves, attendance] = await Promise.all([
                ensureDefaultSalaryStructures(),
                db.find('employee_monthly_targets', { month: previewMonth }),
                db.find('payroll_adjustments', { month: previewMonth }),
                db.find('leave_requests'),
                db.find('attendance')
              ]);
              const empTarget = (targets || []).find((t) => t.employeeId === previewEmpId) || null;
              const str = resolveSalaryStructure(targetEmp, previewMonth, structures);
              const exc = evaluateMonthExceptions({ employee: targetEmp, month: previewMonth, leaves, attendance });
              const empAdjs = (adjustments || []).filter((a) => a.employeeId === previewEmpId);
              const breakdown = computeEmployeePayrollBreakdown({
                employee: targetEmp,
                month: previewMonth,
                structure: str,
                targetRecord: empTarget || {
                  effectiveTargetPanels: str.defaultMonthlyPanelTarget,
                  completedPanels: 0,
                  pendingPanels: 0,
                  rejectedPanels: 0,
                  achievementPct: 0
                },
                monthExceptions: exc,
                adjustments: empAdjs
              });
              pay = {
                ...breakdown,
                payrollId: req.params.id,
                managerId: targetEmp.managerId || null,
                approvalStatus: 'Live Month Estimate (Not Finalized)',
                paymentStatus: 'Unpaid',
                isLocked: false
              };
            }
          }
        }
      }

      if (!pay) return res.status(404).json({ message: 'Payroll record not found' });

      const role = req.user.role;
      if ((role === 'worker' || role === 'technician') && pay.employeeId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied: Workers can only download their own salary statement' });
      }
      if (role === 'manager') {
        const emps = deduplicateEmployees((await db.find('employees')) || []);
        const emp = emps.find((e) => e.employeeId === pay.employeeId);
        if (pay.employeeId !== req.user.employeeId && emp?.managerId !== req.user.employeeId && pay.managerId !== req.user.employeeId) {
          return res.status(403).json({ message: 'Access denied' });
        }
      }

      const upiRec = await db.findOne('employee_upi_details', { employeeId: pay.employeeId });
      const html = buildSalaryStatementHtml({
        payroll: pay,
        upiMasked: upiRec?.maskedVpa || 'Not Registered'
      });

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (req.query.download === '1' || req.query.download === 'true') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="MRS_SOLAR_Salary_Statement_${pay.employeeId}_${pay.month}.html"`
        );
      }
      res.send(html);
    } catch (error) {
      res.status(500).json({ message: 'Failed to generate salary statement' });
    }
  }
);

// ─── 13. SECURE PAYOUT PROVIDER WEBHOOK RECONCILIATION ────────────────────────

router.post(['/webhooks/payout', '/webhooks/payout/:provider'], async (req, res) => {
  try {
    const cfg = await getPayoutProviderConfig();
    const provider = req.params.provider || cfg.effectiveChannel;
    const rawBody =
      typeof req.rawBody === 'string'
        ? req.rawBody
        : JSON.stringify(req.body || {});

    const sigCheck = await verifyPayoutWebhookSignature({
      provider,
      rawBody,
      headers: req.headers
    });

    const outcome = await reconcilePayoutWebhookEvent({
      provider,
      payload: req.body || {},
      signatureValid: sigCheck.valid
    });

    if (!sigCheck.valid) {
      return res.status(sigCheck.statusCode || 401).json({
        success: false,
        message: sigCheck.error || 'Webhook signature verification failed'
      });
    }

    res.json({ success: true, ...outcome });
  } catch (error) {
    console.error('[PayrollPerformance] Payout webhook error:', error);
    res.status(500).json({ success: false, message: 'Failed to process payout webhook' });
  }
});

export default router;
