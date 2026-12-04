import { z } from 'zod';
import {
  aadhaarOptSchema,
  aadhaarReqSchema,
  enumField,
  ifscOptSchema,
  latitudeOptSchema,
  longitudeOptSchema,
  optBool,
  optEmail,
  optIndianMobile,
  optIsoDate,
  optNum,
  optStr,
  panOptSchema,
  pinCodeOptSchema,
  reqEmail,
  reqIndianMobile,
  reqIsoDate,
  reqNum,
  reqStr,
  utrOptSchema,
  utrReqSchema
} from './common.js';

// ─── Allowed Enum Constants (Source of Validation Truth) ───────────────────

export const ACCOUNT_STATUS_VALUES = [
  'Pending Activation',
  'Activated',
  'Active',
  'Inactive',
  'Suspended'
];

export const EMPLOYEE_ROLE_VALUES = [
  'worker',
  'manager',
  'technician',
  'supervisor',
  'admin'
];

export const EMPLOYEE_STATUS_VALUES = [
  'active',
  'Active',
  'inactive',
  'Inactive',
  'pending_activation',
  'Pending Activation',
  'on_leave',
  'terminated'
];

export const TASK_STATUS_VALUES = [
  'Assigned',
  'assigned',
  'Pending',
  'pending',
  'In Progress',
  'in_progress',
  'Submitted for Approval',
  'Approved',
  'Rejected',
  'Completed',
  'completed',
  'Cancelled'
];

export const TASK_PRIORITY_VALUES = [
  'Low',
  'low',
  'Normal',
  'normal',
  'Medium',
  'medium',
  'High',
  'high',
  'Urgent',
  'urgent'
];

export const PROJECT_STATUS_VALUES = [
  'Planned',
  'Ongoing',
  'Installation Ongoing',
  'Inspection Pending',
  'Completed',
  'On Hold',
  'Cancelled'
];

export const MILESTONE_STATUS_VALUES = [
  'Pending',
  'In Progress',
  'Completed',
  'Skipped',
  'Delayed'
];

export const PREPAYMENT_STRATEGY_VALUES = ['REDUCE_TENURE', 'REDUCE_EMI'];
export const AUTOPAY_STATUS_VALUES = ['Active', 'Pending', 'Disabled'];
export const AUTOPAY_TYPE_VALUES = ['UPI_AUTOPAY', 'BANK_MANDATE', 'ENACH'];
export const SOLAR_SYNC_TYPE_VALUES = [
  'manual',
  'auto',
  'offline_flush',
  'cloud_refresh',
  'initial',
  'heartbeat',
  'meter_log',
  'settings_update',
  'periodic',
  'android_sync'
];
export const TICKET_PRIORITY_VALUES = ['Low', 'Normal', 'Medium', 'High', 'Urgent'];

// ─── 1. Customer Registration & Updates ─────────────────────────────────────

export const adminCustomerCreateSchema = z
  .object({
    fullName: reqStr('Customer full name', { min: 2, max: 120 }),
    fatherName: optStr('Father / spouse name', { max: 120 }),
    motherName: optStr('Mother name', { max: 120 }),
    mobileNumber: reqIndianMobile('Customer mobile number'),
    alternateNumber: optIndianMobile('Alternate mobile number'),
    email: reqEmail('Customer email address'),
    address: optStr('Residential address', { max: 500 }),
    city: optStr('City', { max: 100 }),
    district: optStr('District', { max: 100 }),
    state: optStr('State', { max: 100 }),
    pinCode: pinCodeOptSchema,
    pincode: pinCodeOptSchema,
    aadhaarNumber: aadhaarReqSchema,
    panNumber: panOptSchema,
    occupation: optStr('Occupation', { max: 120 }),
    monthlyIncome: optNum('Monthly income', { min: 0, max: 100000000 }),
    bankName: optStr('Bank name', { max: 120 }),
    accountNumber: optStr('Bank account number', { max: 35 }),
    ifscCode: ifscOptSchema,
    nomineeDetails: optStr('Nominee details', { max: 250 }),
    installationAddress: optStr('Installation address', { max: 500 }),
    latitude: latitudeOptSchema,
    longitude: longitudeOptSchema,
    tnebConsumerNumber: optStr('TNEB consumer number', { max: 40 }),
    solarCapacity: optNum('Solar capacity (kW)', { min: 0, max: 1000 }),
    solarBrand: optStr('Solar panel / inverter brand', { max: 120 }),
    solarCost: optNum('Solar system cost', { min: 0, max: 100000000 }),
    installationDate: optIsoDate('Installation date'),
    warrantyDetails: optStr('Warranty details', { max: 500 }),
    loanAmount: reqNum('Loan amount', { gt: 0, max: 100000000 }),
    downPayment: optNum('Down payment', { min: 0, max: 100000000 }),
    interestRate: reqNum('Interest rate (%)', { min: 0, max: 20 }),
    interestRateType: enumField(['annual', 'monthly'], 'Interest rate type must be annual or monthly').optional(),
    emiDuration: reqNum('EMI tenure (months)', { min: 1, max: 120, int: true }),
    loanStartDate: optIsoDate('Loan start date'),
    referralCode: optStr('Referral code', { max: 60 }),
    referredByCustomerId: optStr('Referrer customer ID', { max: 60 }),
    remarks: optStr('Remarks', { max: 1000 })
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (
      data.solarCost !== undefined &&
      data.solarCost > 0 &&
      data.downPayment !== undefined &&
      data.downPayment > data.solarCost
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['downPayment'],
        message: 'Down payment cannot exceed total solar system cost'
      });
    }
    const hasLat = data.latitude !== undefined && data.latitude !== null;
    const hasLng = data.longitude !== undefined && data.longitude !== null;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: 'custom',
        path: [hasLat ? 'longitude' : 'latitude'],
        message: 'Both latitude and longitude must be provided together when setting GPS coordinates'
      });
    }
  });

export const adminCustomerUpdateSchema = z
  .object({
    fullName: optStr('Customer full name', { max: 120 }).refine(
      (v) => v === undefined || v.length >= 2,
      'Customer full name must be at least 2 characters'
    ),
    fatherName: optStr('Father name', { max: 120 }),
    motherName: optStr('Mother name', { max: 120 }),
    mobileNumber: optIndianMobile('Customer mobile number'),
    alternateNumber: optIndianMobile('Alternate mobile number'),
    email: optEmail('Customer email address'),
    address: optStr('Residential address', { max: 500 }),
    city: optStr('City', { max: 100 }),
    district: optStr('District', { max: 100 }),
    state: optStr('State', { max: 100 }),
    pinCode: pinCodeOptSchema,
    pincode: pinCodeOptSchema,
    aadhaarNumber: aadhaarOptSchema,
    panNumber: panOptSchema,
    occupation: optStr('Occupation', { max: 120 }),
    monthlyIncome: optNum('Monthly income', { min: 0, max: 100000000 }),
    bankName: optStr('Bank name', { max: 120 }),
    accountNumber: optStr('Bank account number', { max: 35 }),
    ifscCode: ifscOptSchema,
    nomineeDetails: optStr('Nominee details', { max: 250 }),
    installationAddress: optStr('Installation address', { max: 500 }),
    tnebConsumerNumber: optStr('TNEB consumer number', { max: 40 }),
    solarCapacity: optNum('Solar capacity (kW)', { min: 0, max: 1000 }),
    solarBrand: optStr('Solar brand', { max: 120 }),
    solarCost: optNum('Solar cost', { min: 0, max: 100000000 }),
    installationDate: optIsoDate('Installation date'),
    warrantyDetails: optStr('Warranty details', { max: 500 }),
    latitude: latitudeOptSchema,
    longitude: longitudeOptSchema,
    remarks: optStr('Remarks', { max: 1000 })
  })
  .passthrough()
  .superRefine((data, ctx) => {
    const hasLat = data.latitude !== undefined && data.latitude !== null;
    const hasLng = data.longitude !== undefined && data.longitude !== null;
    if (hasLat !== hasLng) {
      ctx.addIssue({
        code: 'custom',
        path: [hasLat ? 'longitude' : 'latitude'],
        message: 'Both latitude and longitude must be provided together when updating GPS coordinates'
      });
    }
  });

export const adminCustomerEmailUpdateSchema = z
  .object({
    email: reqEmail('Customer email address')
  })
  .passthrough();

export const adminCustomerSubsidyUpdateSchema = z
  .object({
    stage: reqNum('Subsidy stage', { min: 1, max: 5, int: true }),
    applicationNumber: optStr('Application number', { max: 80 }),
    notes: optStr('Subsidy notes', { max: 1000 }),
    eligibleAmount: optNum('Eligible subsidy amount', { min: 0, max: 5000000 }),
    stageDates: z.record(z.string(), z.string()).optional()
  })
  .passthrough();

export const managerCustomerCreateSchema = z
  .object({
    fullName: reqStr('Customer full name', { min: 2, max: 120 }),
    mobileNumber: reqIndianMobile('Customer mobile number'),
    email: optEmail('Customer email address'),
    alternateNumber: optIndianMobile('Alternate mobile number'),
    address: optStr('Installation address', { max: 500 }),
    district: optStr('District', { max: 100 }),
    ebConsumerNumber: optStr('EB consumer number', { max: 40 }),
    systemCapacity: optNum('System capacity (kW)', { gt: 0, max: 1000 }),
    installationDate: optIsoDate('Installation date'),
    panelDetails: optStr('Panel details', { max: 200 }),
    assignedWorkerId: optStr('Assigned worker ID', { max: 60 }),
    accountStatus: enumField(
      ACCOUNT_STATUS_VALUES,
      `Account status must be one of: ${ACCOUNT_STATUS_VALUES.join(', ')}`
    ).optional()
  })
  .passthrough();

export const assignWorkerSchema = z
  .object({
    workerId: optStr('Worker ID', { max: 60 }),
    notes: optStr('Assignment notes', { max: 1000 })
  })
  .passthrough();

// ─── 2. Worker Onboarding & Management ─────────────────────────────────────

export const workforceEmployeeCreateSchema = z
  .object({
    fullName: reqStr('Employee full name', { min: 2, max: 120 }),
    mobileNumber: reqIndianMobile('Mobile number'),
    role: enumField(
      EMPLOYEE_ROLE_VALUES,
      `Employee role is required and must be one of: ${EMPLOYEE_ROLE_VALUES.join(', ')}`
    ),
    email: optEmail('Employee email'),
    department: optStr('Department', { max: 120 }),
    designation: optStr('Designation', { max: 120 }),
    managerId: optStr('Manager ID', { max: 60 }),
    joiningDate: optIsoDate('Joining date'),
    address: optStr('Address', { max: 500 }),
    username: optStr('Username', { max: 60 }).refine(
      (v) => !v || /^[a-zA-Z0-9._-]{3,50}$/.test(v),
      'Username must be 3–50 characters using letters, numbers, dots, underscores, or hyphens'
    ),
    password: z
      .string()
      .min(4, 'Password must be at least 4 characters')
      .max(128, 'Password must be at most 128 characters')
      .optional()
      .or(z.literal(''))
  })
  .passthrough();

export const workforceEmployeeUpdateSchema = z
  .object({
    fullName: optStr('Employee full name', { max: 120 }).refine(
      (v) => v === undefined || v.length >= 2,
      'Employee full name must be at least 2 characters'
    ),
    email: optEmail('Employee email'),
    mobileNumber: optIndianMobile('Mobile number'),
    department: optStr('Department', { max: 120 }),
    designation: optStr('Designation', { max: 120 }),
    managerId: optStr('Manager ID', { max: 60 }),
    status: enumField(
      EMPLOYEE_STATUS_VALUES,
      `Employee status must be one of: ${EMPLOYEE_STATUS_VALUES.join(', ')}`
    ).optional(),
    address: optStr('Address', { max: 500 }),
    role: enumField(
      EMPLOYEE_ROLE_VALUES,
      `Role must be one of: ${EMPLOYEE_ROLE_VALUES.join(', ')}`
    ).optional()
  })
  .passthrough();

export const workforceResetPasswordSchema = z
  .object({
    newPassword: reqStr('New password', { min: 4, max: 128 })
  })
  .passthrough();

export const managerWorkerCreateSchema = z
  .object({
    fullName: reqStr('Worker full name', { min: 2, max: 120 }),
    mobileNumber: reqIndianMobile('Worker mobile number'),
    email: optEmail('Worker email address'),
    address: optStr('Address', { max: 500 }),
    workerId: optStr('Worker ID', { max: 60 }),
    jobRole: optStr('Job role', { max: 120 }),
    department: optStr('Department', { max: 120 }),
    joiningDate: optIsoDate('Joining date'),
    assignedManagerId: optStr('Assigned manager ID', { max: 60 }),
    salary: optNum('Monthly salary', { min: 0, max: 10000000 }),
    status: enumField(
      EMPLOYEE_STATUS_VALUES,
      `Worker status must be one of: ${EMPLOYEE_STATUS_VALUES.join(', ')}`
    ).optional()
  })
  .passthrough();

// ─── 3. Task Assignments ───────────────────────────────────────────────────

export const taskCreateSchema = z
  .object({
    title: reqStr('Task title', { min: 2, max: 200 }),
    description: optStr('Task description', { max: 2000 }),
    category: optStr('Task category', { max: 100 }),
    priority: enumField(
      TASK_PRIORITY_VALUES,
      'Task priority must be Low, Normal, Medium, High, or Urgent'
    ).optional(),
    assignedToId: reqStr('Assigned employee', { min: 1, max: 60 }),
    customerId: optStr('Customer ID', { max: 60 }),
    customerName: optStr('Customer name', { max: 120 }),
    location: optStr('Site location', { max: 250 }),
    deadline: reqIsoDate('Task deadline'),
    targetId: optStr('Target ID', { max: 80 })
  })
  .passthrough();

export const taskStatusUpdateSchema = z
  .object({
    status: enumField(
      TASK_STATUS_VALUES,
      'Invalid task status. Allowed statuses: Assigned, Pending, In Progress, Submitted for Approval, Approved, Rejected, Completed, Cancelled'
    ).optional(),
    progress: optNum('Task progress (%)', { min: 0, max: 100 }),
    notes: optStr('Task notes', { max: 2000 })
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (data.status === undefined && data.progress === undefined && data.notes === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Provide at least status, progress, or notes to update a task'
      });
    }
  });

export const taskSubmitSchema = z
  .object({
    submissionNotes: optStr('Submission notes', { max: 2000 }),
    evidenceUrl: optStr('Evidence URL', { max: 1000 })
  })
  .passthrough();

// ─── 4. Installation Records & Technician Locations ────────────────────────

const milestoneItemSchema = z
  .object({
    milestoneId: optStr('Milestone ID', { max: 30 }),
    id: z.union([z.number(), z.string()]).optional(),
    title: optStr('Milestone title', { max: 200 }),
    name: optStr('Milestone name', { max: 200 }),
    status: enumField(
      MILESTONE_STATUS_VALUES,
      `Milestone status must be one of: ${MILESTONE_STATUS_VALUES.join(', ')}`
    ).optional(),
    updatedAt: optStr('Updated timestamp', { max: 60 })
  })
  .passthrough();

export const solarProjectCreateSchema = z
  .object({
    customerId: optStr('Customer ID', { max: 60 }),
    customerName: reqStr('Customer name', { min: 2, max: 120 }),
    customerMobile: optIndianMobile('Customer mobile number'),
    capacityKw: optNum('System capacity (kW)', { gt: 0, max: 1000 }),
    capacityKWp: optNum('System capacity (kWp)', { gt: 0, max: 1000 }),
    address: optStr('Address', { max: 500 }),
    siteAddress: optStr('Site address', { max: 500 }),
    district: optStr('District', { max: 100 }),
    teamId: optStr('Team ID', { max: 60 }),
    teamName: optStr('Team name', { max: 120 }),
    inverterModel: optStr('Inverter model', { max: 160 }),
    panelCount: optNum('Solar panel count', { min: 1, max: 5000, int: true }),
    managerId: optStr('Manager ID', { max: 60 }),
    assignedWorkers: z.array(reqStr('Worker ID', { min: 1, max: 60 })).max(50, 'Too many assigned workers').optional(),
    expectedCompletionDate: optIsoDate('Expected completion date'),
    milestones: z.array(milestoneItemSchema).max(20, 'Maximum 20 milestones allowed').optional(),
    createCustomerAccount: optBool(true)
  })
  .passthrough();

export const solarProjectUpdateSchema = z
  .object({
    status: enumField(
      PROJECT_STATUS_VALUES,
      `Project status must be one of: ${PROJECT_STATUS_VALUES.join(', ')}`
    ).optional(),
    completionPct: optNum('Completion percentage', { min: 0, max: 100 }),
    milestones: z.array(milestoneItemSchema).max(20, 'Maximum 20 milestones allowed').optional(),
    notes: optStr('Project notes', { max: 2000 }),
    actualCompletionDate: optIsoDate('Actual completion date'),
    customerEmail: optEmail('Customer email')
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (
      data.status === undefined &&
      data.completionPct === undefined &&
      data.milestones === undefined &&
      data.notes === undefined &&
      data.actualCompletionDate === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Provide status, completionPct, milestones, notes, or completion date to update project'
      });
    }
  });

export const commissioningChecklistSchema = z
  .object({
    checklist: z
      .union([
        z.record(z.string(), z.union([z.boolean(), z.string().max(500), z.number()])),
        z.array(z.any()).max(50, 'Checklist cannot exceed 50 items')
      ])
      .refine(
        (val) => (Array.isArray(val) ? val.length > 0 : Object.keys(val).length > 0),
        'Commissioning checklist cannot be empty'
      ),
    signatureName: optStr('Engineer / technician signature name', { max: 120 }),
    notes: optStr('Commissioning notes', { max: 2000 })
  })
  .passthrough();

export const technicianVisitLocationSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    latitude: reqNum('Latitude', { min: -90, max: 90 }),
    longitude: reqNum('Longitude', { min: -180, max: 180 }),
    consentGranted: optBool(),
    visitPurpose: optStr('Visit purpose', { max: 120 }),
    notes: optStr('Visit notes', { max: 1000 }),
    accuracyMeters: optNum('GPS accuracy (meters)', { min: 0, max: 50000 })
  })
  .passthrough();

// ─── 5. Solar Generation Readings & Cloud Sync ─────────────────────────────

export const solarLogEntrySchema = z
  .object({
    date: optIsoDate('Solar reading date'),
    unitsGenerated: reqNum('Units generated (kWh)', { min: 0, max: 5000 }),
    runtimeHours: optNum('Inverter runtime hours', { min: 0, max: 24 }),
    unitsConsumed: optNum('Units consumed (kWh)', { min: 0, max: 5000 }),
    gridExport: optNum('Grid export (kWh)', { min: 0, max: 5000 }),
    gridImport: optNum('Grid import (kWh)', { min: 0, max: 5000 }),
    notes: optStr('Notes', { max: 1000 }),
    devicePlatform: optStr('Device platform', { max: 80 }),
    syncedFromOffline: optBool(false),
    recordedAt: optIsoDate('Recorded timestamp')
  })
  .passthrough();

export const solarCloudSyncBodySchema = z
  .object({
    customerId: optStr('Customer ID', { max: 60 }),
    devicePlatform: optStr('Device platform', { max: 80 }),
    syncType: enumField(
      SOLAR_SYNC_TYPE_VALUES,
      `Sync type must be one of: ${SOLAR_SYNC_TYPE_VALUES.join(', ')}`
    ).optional(),
    reading: solarLogEntrySchema.optional(),
    readings: z
      .array(solarLogEntrySchema, {
        error: () => 'Readings must be an array of solar meter records'
      })
      .max(366, 'Cannot synchronize more than 366 readings in a single request')
      .optional()
  })
  .passthrough();

export const solarCloudSettingsSchema = z
  .object({
    customerId: optStr('Customer ID', { max: 60 }),
    autoSyncEnabled: z.preprocess(
      (v) => {
        if (typeof v === 'boolean') return v;
        if (typeof v === 'string') {
          const s = v.trim().toLowerCase();
          if (s === 'true' || s === '1') return true;
          if (s === 'false' || s === '0') return false;
        }
        return v;
      },
      z.boolean({
        error: (iss) =>
          iss.input === undefined
            ? 'autoSyncEnabled boolean is required'
            : 'autoSyncEnabled must be true or false'
      })
    ),
    devicePlatform: optStr('Device platform', { max: 80 })
  })
  .passthrough();

// ─── 6. Inventory Transactions ─────────────────────────────────────────────

export const inventoryUpdateSchema = z
  .object({
    stock: optNum('Stock quantity', { min: 0, max: 1000000, int: true }),
    delta: optNum('Stock adjustment delta', { min: -100000, max: 100000, int: true }),
    reason: optStr('Adjustment reason', { max: 300 })
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (data.stock === undefined && data.delta === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['stock'],
        message: 'Provide either a non-negative "stock" count or integer "delta" adjustment'
      });
    }
  });

// ─── 7. EMI & Payment Records ──────────────────────────────────────────────

export const markEmiPaidSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    emiNumber: reqNum('EMI number', { min: 1, max: 120, int: true }),
    paymentDate: optIsoDate('Payment date'),
    utrNumber: utrOptSchema,
    email: optEmail('Receipt email address'),
    remarks: optStr('Payment remarks', { max: 1000 })
  })
  .passthrough();

export const partialPaymentSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    emiNumber: reqNum('EMI number', { min: 1, max: 120, int: true }),
    amount: reqNum('Partial payment amount', { gt: 0, max: 50000000 }),
    paymentDate: optIsoDate('Payment date'),
    remarks: optStr('Remarks', { max: 1000 })
  })
  .passthrough();

export const earlyClosureSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    amountPaid: reqNum('Closure amount paid', { gt: 0, max: 100000000 }),
    paymentDate: optIsoDate('Closure payment date'),
    remarks: optStr('Remarks', { max: 1000 })
  })
  .passthrough();

export const partPrepaymentSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    amount: reqNum('Prepayment amount', { gt: 0, max: 100000000 }),
    strategy: enumField(
      PREPAYMENT_STRATEGY_VALUES,
      'Prepayment strategy must be REDUCE_TENURE or REDUCE_EMI'
    ).optional(),
    paymentDate: optIsoDate('Prepayment date'),
    remarks: optStr('Remarks', { max: 1000 })
  })
  .passthrough();

export const customerSubmitUtrSchema = z.preprocess(
  (val) => {
    if (!val || typeof val !== 'object') return val;
    const next = { ...val };
    if (next.utrNumber === undefined && next.utr !== undefined) {
      next.utrNumber = next.utr;
    }
    return next;
  },
  z
    .object({
      emiNumber: reqNum('EMI number', { min: 1, max: 120, int: true }),
      utrNumber: utrReqSchema,
      amount: optNum('Paid amount', { gt: 0, max: 50000000 }),
      paymentApp: enumField(
        ['Google Pay', 'PhonePe', 'Paytm', 'UPI', 'Bank Transfer', 'Manual Bank Transfer'],
        'Payment app must be Google Pay, PhonePe, Paytm, UPI, or Bank Transfer'
      ).optional(),
      paymentReference: optStr('Payment reference', { max: 120 }),
      notes: optStr('Payment notes', { max: 500 })
    })
    .passthrough()
);

export const customerAutopaySchema = z
  .object({
    status: enumField(
      AUTOPAY_STATUS_VALUES,
      'AutoPay status must be Active, Pending, or Disabled'
    ).optional(),
    type: enumField(
      AUTOPAY_TYPE_VALUES,
      'AutoPay type must be UPI_AUTOPAY, BANK_MANDATE, or ENACH'
    ).optional(),
    mandateRef: optStr('Mandate reference', { max: 80 }),
    bankName: optStr('Bank name', { max: 120 }),
    upiId: z.preprocess(
      (v) => {
        if (v === undefined || v === null) return undefined;
        const s = String(v).trim();
        return s === '' ? '' : s;
      },
      z
        .union([
          z.literal(''),
          z
            .string()
            .regex(/^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9]{2,50}$/, 'UPI ID must be valid (e.g. name@oksbi)')
        ])
        .optional()
    )
  })
  .passthrough();

export const customerTicketSchema = z
  .object({
    category: reqStr('Issue category', { min: 2, max: 120 }),
    description: reqStr('Issue description', { min: 5, max: 2000 }),
    priority: enumField(
      TICKET_PRIORITY_VALUES,
      'Priority must be Low, Normal, Medium, High, or Urgent'
    ).optional()
  })
  .passthrough();

// ─── 8. Referral Forms & Leads ─────────────────────────────────────────────

export const referralSubmitSchema = z
  .object({
    referredName: reqStr('Referred person name', { min: 2, max: 120 }),
    referredMobile: reqIndianMobile('Referred mobile number'),
    systemCapacityKw: optNum('Estimated system capacity (kW)', { gt: 0, max: 500 }),
    district: optStr('District', { max: 100 }),
    notes: optStr('Referral notes', { max: 1000 })
  })
  .passthrough();

export const referralRejectSchema = z
  .object({
    reason: optStr('Rejection reason', { max: 1000 })
  })
  .passthrough();

export const leadSubmitSchema = z
  .object({
    fullName: reqStr('Full name', { min: 2, max: 120 }),
    mobileNumber: reqIndianMobile('Mobile number'),
    email: optEmail('Email address'),
    district: optStr('District', { max: 100 }),
    monthlyEbBill: optNum('Monthly EB bill amount', { min: 0, max: 1000000 }),
    systemCapacity: optNum('Recommended solar capacity (kW)', { gt: 0, max: 500 }),
    estimatedSubsidy: optNum('Estimated subsidy amount', { min: 0, max: 1000000 }),
    roofType: optStr('Roof type', { max: 100 }),
    referralCode: optStr('Referral code', { max: 60 }),
    loanTenureMonths: optNum('Loan tenure (months)', { min: 1, max: 120, int: true }),
    notes: optStr('Notes', { max: 1000 })
  })
  .passthrough();

// ─── 9. File Upload & AI Body Metadata Schemas ─────────────────────────────

export const aiBase64ImageBodySchema = z
  .object({
    imageBase64: z
      .string()
      .max(15 * 1024 * 1024, 'Base64 image payload exceeds maximum allowed size')
      .optional(),
    mimeType: enumField(
      ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'],
      'Image MIME type must be JPEG, PNG, WEBP, HEIC, or PDF'
    ).optional()
  })
  .passthrough();

export const reconcileCsvBodySchema = z
  .object({
    autoApply: optBool(false)
  })
  .passthrough();

export const routeIdParamSchema = z.object({
  id: reqStr('Record ID', { min: 1, max: 80 }).refine(
    (val) => !/[<>]/.test(val),
    'Record ID contains invalid characters'
  )
});

// ─── 10. Smart EMI & Solar Loan Management Schemas ─────────────────────────

const annualInterestRateSchema = reqNum('Annual interest rate (%)', { min: 0, max: 20 });
const smartEmiDurationSchema = z.preprocess(
  (v) => (v === '' || v === undefined || v === null ? v : Number(v)),
  z
    .number({
      error: () => 'Loan duration must be one of 6, 12, 18, 24, 36, 48, or 60 months'
    })
    .int()
    .refine(
      (n) => [6, 12, 18, 24, 36, 48, 60].includes(n),
      'Loan duration must be 6, 12, 18, 24, 36, 48, or 60 months'
    )
);

export const emiCalculateSchema = z
  .object({
    solarCost: optNum('Solar installation cost', { min: 0, max: 100000000 }),
    downPayment: optNum('Down payment', { min: 0, max: 100000000 }),
    loanAmount: optNum('Loan amount', { min: 0, max: 100000000 }),
    annualInterestRate: annualInterestRateSchema,
    emiDuration: smartEmiDurationSchema,
    startDate: optIsoDate('Loan start date')
  })
  .passthrough()
  .superRefine((data, ctx) => {
    const cost = Number(data.solarCost || 0);
    const down = Number(data.downPayment || 0);
    const loan = data.loanAmount !== undefined ? Number(data.loanAmount) : Math.max(0, cost - down);
    if (down > cost && cost > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['downPayment'],
        message: 'Down payment cannot exceed solar installation cost'
      });
    }
    if (!Number.isFinite(loan) || loan <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['loanAmount'],
        message: 'Loan principal amount must be greater than ₹0'
      });
    }
  });

export const ownerEmiSettingsSchema = z
  .object({
    defaultAnnualInterestRate: annualInterestRateSchema,
    maxAnnualInterestRate: reqNum('Maximum annual interest rate (%)', { min: 0, max: 20 }).optional(),
    allowedDurations: z.array(smartEmiDurationSchema).min(1).max(7).optional(),
    lateFeePercentPerDay: optNum('Late fee % per day', { min: 0, max: 5 }),
    gracePeriodDays: optNum('Grace period days', { min: 0, max: 15, int: true }),
    autoRemindersEnabled: optBool(true)
  })
  .passthrough();

export const loanApplicationCreateSchema = z
  .object({
    solarCost: reqNum('Solar installation cost', { gt: 0, max: 100000000 }),
    downPayment: optNum('Down payment', { min: 0, max: 100000000 }),
    loanAmount: optNum('Loan amount', { gt: 0, max: 100000000 }),
    annualInterestRate: annualInterestRateSchema,
    emiDuration: smartEmiDurationSchema,
    preferredStartDate: optIsoDate('Preferred start date'),
    customerAgreed: z.preprocess(
      (v) => v === true || v === 'true' || v === 1 || v === '1',
      z.literal(true, {
        error: () => 'Customer must review the interest rate and total repayment and agree before submitting'
      })
    ),
    remarks: optStr('Application notes', { max: 1000 })
  })
  .passthrough()
  .superRefine((data, ctx) => {
    if (Number(data.downPayment || 0) >= Number(data.solarCost)) {
      ctx.addIssue({
        code: 'custom',
        path: ['downPayment'],
        message: 'Down payment must be less than total solar installation cost'
      });
    }
  });

export const ownerLoanApplicationDecisionSchema = z
  .object({
    decision: enumField(['approve', 'reject'], 'Decision must be approve or reject'),
    annualInterestRate: optNum('Annual interest rate (%)', { min: 0, max: 20 }),
    downPayment: optNum('Down payment', { min: 0, max: 100000000 }),
    emiDuration: smartEmiDurationSchema.optional(),
    startDate: optIsoDate('Loan start date'),
    reviewNotes: optStr('Owner review notes', { max: 1000 })
  })
  .passthrough();

export const ownerAdjustLoanTermsSchema = z
  .object({
    annualInterestRate: annualInterestRateSchema,
    downPayment: optNum('Down payment', { min: 0, max: 100000000 }),
    loanAmount: optNum('Loan amount', { gt: 0, max: 100000000 }),
    emiDuration: smartEmiDurationSchema,
    customerAgreed: optBool(false),
    agreementReference: optStr('Customer agreement reference', { max: 200 }),
    reason: reqStr('Authorization reason', { min: 5, max: 1000 }),
    startDate: optIsoDate('Effective start date')
  })
  .passthrough();

export const ownerRejectUtrSchema = z
  .object({
    customerId: reqStr('Customer ID', { min: 2, max: 60 }),
    emiNumber: reqNum('EMI number', { min: 1, max: 120, int: true }),
    utrNumber: optStr('UTR number', { max: 35 }),
    reason: reqStr('Rejection reason', { min: 3, max: 500 })
  })
  .passthrough();

export const customerLoanAgreementSchema = z
  .object({
    revisionId: optStr('Revision ID', { max: 80 }),
    agreed: z.preprocess(
      (v) => v === true || v === 'true' || v === 1 || v === '1',
      z.literal(true, { error: () => 'Explicit customer agreement is required' })
    ),
    remarks: optStr('Agreement notes', { max: 500 })
  })
  .passthrough();
