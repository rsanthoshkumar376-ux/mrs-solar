import { z } from 'zod';
import { optIsoDate, optNum, optStr, reqIsoDate, reqNum, reqStr } from './common.js';

export const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export const VERIFICATION_STATUS_VALUES = [
  'Pending',
  'Submitted',
  'Approved',
  'Rejected'
];

export const ADJUSTMENT_TYPE_VALUES = [
  'incentive',
  'reimbursement',
  'allowance',
  'statutory_deduction',
  'unpaid_leave_deduction',
  'advance_recovery',
  'other_addition',
  'other_deduction'
];

export const monthStringSchema = z
  .string({ required_error: 'Month is required in YYYY-MM format' })
  .trim()
  .regex(MONTH_REGEX, 'Month must be in YYYY-MM format (e.g. 2026-11)');

export const optMonthStringSchema = z.preprocess(
  (v) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim()),
  monthStringSchema.optional()
);

/**
 * Owner salary & target configuration schema.
 * Supports role defaults (worker/manager) as well as per-employee & per-month overrides.
 */
export const salaryStructureConfigSchema = z
  .object({
    role: z.enum(['worker', 'manager']).optional(),
    employeeId: optStr('Employee ID', { max: 60 }),
    month: optMonthStringSchema,
    baseMonthlySalary: reqNum('Base monthly salary', { min: 0, max: 500000 }),
    minimumLegalWage: optNum('Minimum legal wage floor', { min: 0, max: 500000 }),
    defaultMonthlyPanelTarget: optNum('Monthly panel target', { min: 1, max: 500, integer: true }),
    incentivePerExtraPanel: optNum('Incentive per extra panel', { min: 0, max: 50000 }),
    milestoneBonusAt100Pct: optNum('100% milestone bonus', { min: 0, max: 100000 }),
    managerTeamTargetMultiplier: optNum('Manager team panels per worker', { min: 1, max: 100, integer: true }),
    managerResponsibilityWeightPct: optNum('Managerial responsibility weight %', { min: 0, max: 100 }),
    managerialEvaluationScore: optNum('Managerial evaluation score', { min: 0, max: 100 }),
    notes: optStr('Configuration note', { max: 500 })
  })
  .superRefine((data, ctx) => {
    if (!data.role && !data.employeeId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['role'],
        message: 'Either role (worker/manager) or employeeId must be provided'
      });
    }
    const effectiveMin =
      data.minimumLegalWage !== undefined
        ? data.minimumLegalWage
        : data.role === 'manager'
          ? 15000
          : 15000;
    if (data.baseMonthlySalary < effectiveMin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseMonthlySalary'],
        message: `Base monthly salary (₹${data.baseMonthlySalary}) cannot be set below the configured minimum legal wage floor (₹${effectiveMin})`
      });
    }
  });

/**
 * Owner worker-to-manager assignment schema.
 */
export const assignManagerSchema = z.object({
  workerId: reqStr('Worker ID', { min: 2, max: 60 }),
  managerId: z
    .preprocess(
      (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim()),
      z.string().max(60).nullable()
    ),
  reason: optStr('Assignment reason', { max: 300 })
});

/**
 * Monthly target generation / recalculation schema.
 */
export const generateMonthlyTargetsSchema = z.object({
  month: optMonthStringSchema,
  overwriteCustom: z.boolean().optional().default(false),
  employeeIds: z.array(z.string().trim().min(1).max(60)).max(200).optional()
});

/**
 * Installation verification submission schema.
 * Enforces integer solar panel counts >= 1, valid date, and customer reference.
 */
export const createInstallationVerificationSchema = z.object({
  customerId: reqStr('Customer ID', { min: 2, max: 60 }),
  customerName: optStr('Customer name', { max: 150 }),
  solarProjectId: optStr('Solar Project ID', { max: 80 }),
  taskId: optStr('Task ID', { max: 80 }),
  workerId: optStr('Worker ID', { max: 60 }),
  installationDate: reqIsoDate('Installation date'),
  panelsCount: reqNum('Number of installed solar panels', { min: 1, max: 500, integer: true }),
  systemCapacityKw: optNum('System capacity (kW)', { min: 0.1, max: 1000 }),
  district: optStr('District', { max: 80 }),
  address: optStr('Installation address', { max: 300 }),
  photoUrls: z
    .array(z.string().trim().min(1).max(200000))
    .max(8, 'Up to 8 installation verification photos can be attached')
    .optional(),
  evidenceNotes: optStr('Evidence notes', { max: 600 }),
  customerConfirmation: z.boolean().optional().default(false),
  customerConfirmationCode: optStr('Customer confirmation reference', { max: 100 }),
  submitImmediately: z.boolean().optional().default(true)
});

/**
 * Manager / Owner verification decision schema.
 */
export const reviewInstallationVerificationSchema = z
  .object({
    decision: z.enum(['Approved', 'Rejected']),
    panelsVerified: optNum('Verified panels count', { min: 1, max: 500, integer: true }),
    reviewNotes: optStr('Review feedback notes', { max: 600 }),
    customerConfirmed: z.boolean().optional()
  })
  .superRefine((data, ctx) => {
    if (data.decision === 'Rejected' && (!data.reviewNotes || data.reviewNotes.trim().length < 3)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reviewNotes'],
        message: 'A clear rejection reason (at least 3 characters) is required when rejecting an installation'
      });
    }
  });

/**
 * Draft payroll generation schema.
 */
export const generatePayrollSchema = z.object({
  month: optMonthStringSchema,
  employeeIds: z.array(z.string().trim().min(1).max(60)).max(200).optional(),
  managerEvaluationScores: z
    .record(z.string(), z.number().min(0).max(100))
    .optional()
});

/**
 * Documented salary adjustment / legal deduction / incentive request schema.
 */
export const createPayrollAdjustmentSchema = z.object({
  adjustmentType: z.enum(ADJUSTMENT_TYPE_VALUES),
  direction: z.enum(['addition', 'deduction']),
  amount: reqNum('Adjustment amount', { min: 1, max: 500000 }),
  reason: reqStr('Adjustment reason', { min: 4, max: 400 }),
  formulaNote: optStr('Calculation formula note', { max: 300 }),
  legalBasis: optStr('Legal / policy basis', { max: 200 })
});

/**
 * Owner-only review decision on a proposed adjustment.
 */
export const reviewAdjustmentSchema = z
  .object({
    decision: z.enum(['Approved', 'Rejected']),
    reviewNotes: optStr('Review notes', { max: 400 })
  })
  .superRefine((data, ctx) => {
    if (data.decision === 'Rejected' && (!data.reviewNotes || data.reviewNotes.trim().length < 3)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reviewNotes'],
        message: 'Please provide a brief reason when rejecting a salary adjustment'
      });
    }
  });

/**
 * Owner-only final payroll approval & lock schema.
 */
export const approvePayrollSchema = z.object({
  approvalNotes: optStr('Approval notes', { max: 500 }),
  lockPayroll: z.boolean().optional().default(true)
});

/**
 * Owner-only audited correction on an already locked payroll record.
 */
export const postLockCorrectionSchema = z.object({
  adjustmentType: z.enum(ADJUSTMENT_TYPE_VALUES),
  direction: z.enum(['addition', 'deduction']),
  amount: reqNum('Correction amount', { min: 1, max: 500000 }),
  reason: reqStr('Audited post-lock correction reason', { min: 6, max: 500 }),
  formulaNote: optStr('Formula note', { max: 300 }),
  legalBasis: optStr('Legal / policy reference', { max: 200 })
});

/**
 * Worker UPI VPA registration & verification schema.
 */
export const registerUpiSchema = z.object({
  upiVpa: z
    .string({ required_error: 'UPI ID is required (e.g. name@okaxis)' })
    .trim()
    .regex(/^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$/, 'Enter a valid UPI ID such as name@okaxis or mobile@ybl'),
  accountHolderName: optStr('Account holder name', { max: 120 }),
  verifyNow: z.boolean().optional().default(true)
});

/**
 * Manager salary proposal / team payroll preparation item schema.
 */
export const managerWorkerSalaryProposalItemSchema = z.object({
  employeeId: reqStr('Employee ID', { min: 2, max: 60 }),
  proposedVariableBonus: optNum('Proposed performance bonus / incentive', { min: 0, max: 100000 }),
  adjustmentReason: optStr('Variable pay / review reason', { max: 400 }),
  managerNotes: optStr('Manager notes', { max: 400 })
});

export const managerSubmitTeamPayrollSchema = z.object({
  month: optMonthStringSchema,
  proposals: z.array(managerWorkerSalaryProposalItemSchema).max(200).optional().default([]),
  managerNotes: optStr('Team payroll submission notes', { max: 500 })
});

/**
 * Owner Approve & Pay consolidated monthly salaries schema.
 */
export const ownerApproveAndPaySchema = z.object({
  month: optMonthStringSchema,
  payrollIds: z.array(z.string().trim().min(1).max(80)).max(500).optional(),
  employeeIds: z.array(z.string().trim().min(1).max(60)).max(500).optional(),
  requireAsyncWebhook: z.boolean().optional().default(false),
  approvalNotes: optStr('Authorization notes', { max: 500 })
});

/**
 * Owner direct employee salary edit schema (for a specific month, optionally updating base structure).
 */
export const ownerEditEmployeeSalarySchema = z.object({
  month: optMonthStringSchema,
  newAmount: reqNum('New salary amount', { min: 0, max: 500000 }),
  reason: optStr('Reason for salary update', { max: 500 }),
  updateBaseStructure: z.boolean().optional().default(false),
  resetToFormula: z.boolean().optional().default(false)
});

/**
 * Owner single-employee Pay Now schema (supports registering/updating UPI + optional amount override in 1 flow).
 */
export const ownerEmployeePayNowSchema = z.object({
  month: optMonthStringSchema,
  upiVpa: z.preprocess(
    (v) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim()),
    z
      .string()
      .regex(/^[a-zA-Z0-9._-]{2,128}@[a-zA-Z0-9.-]{2,64}$/, 'Enter a valid UPI ID such as name@okaxis or mobile@ybl')
      .optional()
  ),
  accountHolderName: optStr('Beneficiary name', { max: 120 }),
  overrideAmount: optNum('Payable salary amount', { min: 1, max: 500000 }),
  reason: optStr('Salary override reason', { max: 500 }),
  approvalNotes: optStr('Payout authorization notes', { max: 500 })
});

/**
 * Owner Payout Provider & Payroll Schedule configuration schema.
 */
export const ownerPayoutSettingsSchema = z.object({
  provider: z.enum(['sandbox', 'cashfree', 'razorpayx']).optional(),
  mode: z.enum(['sandbox', 'live']).optional(),
  autoSettleSandbox: z.boolean().optional(),
  sandboxBalance: optNum('Sandbox payout account balance (₹)', { min: 0, max: 50000000 }),
  cashfreeClientId: optStr('Cashfree Client ID', { max: 150 }),
  cashfreeClientSecret: optStr('Cashfree Client Secret', { max: 200 }),
  cashfreeWebhookSecret: optStr('Cashfree Webhook Secret', { max: 200 }),
  razorpayxKeyId: optStr('RazorpayX Key ID', { max: 150 }),
  razorpayxKeySecret: optStr('RazorpayX Key Secret', { max: 200 }),
  razorpayxAccountNumber: optStr('RazorpayX Account Number', { max: 60 }),
  razorpayxWebhookSecret: optStr('RazorpayX Webhook Secret', { max: 200 }),
  payrollDayOfMonth: optNum('Payroll payout day of month', { min: 1, max: 28, integer: true }),
  cutoffDayOfMonth: optNum('Payroll cut-off day of month', { min: 1, max: 31, integer: true }),
  autoPrepareDrafts: z.boolean().optional()
});
