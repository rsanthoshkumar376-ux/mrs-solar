import multer from 'multer';
import {
  adminCustomerCreateSchema,
  adminCustomerUpdateSchema,
  commissioningChecklistSchema,
  customerAutopaySchema,
  customerSubmitUtrSchema,
  earlyClosureSchema,
  inventoryUpdateSchema,
  leadSubmitSchema,
  managerCustomerCreateSchema,
  managerWorkerCreateSchema,
  markEmiPaidSchema,
  partialPaymentSchema,
  partPrepaymentSchema,
  referralSubmitSchema,
  solarCloudSettingsSchema,
  solarCloudSyncBodySchema,
  solarLogEntrySchema,
  solarProjectCreateSchema,
  solarProjectUpdateSchema,
  taskCreateSchema,
  taskStatusUpdateSchema,
  technicianVisitLocationSchema,
  workforceEmployeeCreateSchema
} from '../schemas/mrsSolarSchemas.js';
import { createFileMetadataSchema, FILE_UPLOAD_PRESETS } from '../schemas/common.js';
import {
  formatZodError,
  handleMulterAndValidationErrors,
  validateBody,
  validateUploadedFiles
} from '../middleware/validate.js';

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

describe('MRS SOLAR Zod Validation Schemas & Middleware Suite', () => {
  test('1. Customer Registration: coerces multipart strings, validates ranges, rejects invalid KYC/loan fields', () => {
    const validFormData = adminCustomerCreateSchema.safeParse({
      fullName: '  Karthik Subramanian  ',
      mobileNumber: '+91 98765-43210',
      email: 'KARTHIK@EXAMPLE.COM',
      aadhaarNumber: '1234 5678 9012',
      panNumber: '',
      ifscCode: '',
      pinCode: '600001',
      loanAmount: '185000',
      interestRate: '1.5',
      emiDuration: '36',
      solarCapacity: '3',
      solarCost: '210000',
      downPayment: '25000',
      latitude: '13.0827',
      longitude: '80.2707'
    });

    expect(validFormData.success).toBe(true);
    expect(validFormData.data.fullName).toBe('Karthik Subramanian');
    expect(validFormData.data.mobileNumber).toBe('9876543210');
    expect(validFormData.data.email).toBe('karthik@example.com');
    expect(validFormData.data.loanAmount).toBe(185000);
    expect(validFormData.data.emiDuration).toBe(36);

    const invalidCustomer = adminCustomerCreateSchema.safeParse({
      fullName: 'A',
      mobileNumber: '12345',
      email: 'not-an-email',
      aadhaarNumber: 'abc',
      loanAmount: -100,
      interestRate: 99,
      emiDuration: 240,
      panNumber: 'BADPAN',
      latitude: 13.08
    });

    expect(invalidCustomer.success).toBe(false);
    const formatted = formatZodError(invalidCustomer.error);
    expect(formatted.code).toBe('VALIDATION_ERROR');
    expect(formatted.errors.some((e) => e.field === 'mobileNumber')).toBe(true);
    expect(formatted.errors.some((e) => e.field === 'loanAmount')).toBe(true);
    expect(formatted.errors.some((e) => e.field === 'emiDuration')).toBe(true);
    expect(formatted.errors.some((e) => e.field === 'longitude')).toBe(true);

    const validUpdate = adminCustomerUpdateSchema.safeParse({
      aadhaarNumber: 'XXXX-XXXX-9012',
      panNumber: 'ABCDE1234F',
      ifscCode: 'SBIN0001234'
    });
    expect(validUpdate.success).toBe(true);

    const badManagerCust = managerCustomerCreateSchema.safeParse({
      fullName: 'Test User',
      mobileNumber: '9876543210',
      accountStatus: 'UnknownStatus'
    });
    expect(badManagerCust.success).toBe(false);
  });

  test('2. Worker Onboarding: validates allowed roles, mobile format, salary bounds & statuses', () => {
    const validEmp = workforceEmployeeCreateSchema.safeParse({
      fullName: 'Senthil Murugan',
      mobileNumber: '9840123456',
      role: 'worker',
      email: 'senthil@mrssolar.com',
      username: 'senthil_01'
    });
    expect(validEmp.success).toBe(true);

    const badEmp = workforceEmployeeCreateSchema.safeParse({
      fullName: 'X',
      mobileNumber: '000',
      role: 'superhacker',
      username: 'a'
    });
    expect(badEmp.success).toBe(false);

    const badMgrWorker = managerWorkerCreateSchema.safeParse({
      fullName: 'Worker One',
      mobileNumber: '9876543210',
      salary: -5000,
      status: 'bogus_status'
    });
    expect(badMgrWorker.success).toBe(false);
  });

  test('3. Task Assignments: validates calendar dates, priorities, allowed statuses & progress 0..100', () => {
    const badDateTask = taskCreateSchema.safeParse({
      title: 'Site Visit',
      assignedToId: 'EMP-1001',
      deadline: '2026-02-31'
    });
    expect(badDateTask.success).toBe(false);
    expect(formatZodError(badDateTask.error).message).toMatch(/calendar date/i);

    const validTask = taskCreateSchema.safeParse({
      title: 'Inspect Inverter Earthing',
      assignedToId: 'EMP-1001',
      priority: 'High',
      deadline: '2026-12-15'
    });
    expect(validTask.success).toBe(true);

    const badStatusUpdate = taskStatusUpdateSchema.safeParse({
      status: 'InventedStatus',
      progress: 140
    });
    expect(badStatusUpdate.success).toBe(false);

    const emptyUpdate = taskStatusUpdateSchema.safeParse({});
    expect(emptyUpdate.success).toBe(false);
  });

  test('4. Installation Records & Checklists: enforces finite ranges, milestone enums & GPS bounds', () => {
    const validProject = solarProjectCreateSchema.safeParse({
      customerName: 'Lakshmi Narayanan',
      capacityKw: 5,
      district: 'Chennai',
      panelCount: 10
    });
    expect(validProject.success).toBe(true);

    const badProjectUpdate = solarProjectUpdateSchema.safeParse({
      status: 'Destroyed',
      completionPct: 105
    });
    expect(badProjectUpdate.success).toBe(false);

    const emptyChecklist = commissioningChecklistSchema.safeParse({ checklist: {} });
    expect(emptyChecklist.success).toBe(false);

    const validChecklist = commissioningChecklistSchema.safeParse({
      checklist: { acDbTested: true, dcDbTested: true, earthingOk: true },
      signatureName: 'Er. Rajesh Kumar'
    });
    expect(validChecklist.success).toBe(true);

    const badCoords = technicianVisitLocationSchema.safeParse({
      customerId: 'SOL-1001',
      latitude: 120,
      longitude: 80.2,
      consentGranted: true
    });
    expect(badCoords.success).toBe(false);
  });

  test('5. Solar Generation Readings & Sync: enforces kWh bounds, runtimeHours 0..24, batch limit <=366', () => {
    const badSolar = solarLogEntrySchema.safeParse({
      unitsGenerated: -12,
      runtimeHours: 32,
      date: '2026-02-30'
    });
    expect(badSolar.success).toBe(false);

    const validSync = solarCloudSyncBodySchema.safeParse({
      customerId: 'SOL-1001',
      syncType: 'manual',
      readings: [{ date: '2026-11-28', unitsGenerated: 18.4, runtimeHours: 7.5 }]
    });
    expect(validSync.success).toBe(true);

    const badSettings = solarCloudSettingsSchema.safeParse({
      autoSyncEnabled: 'not_a_boolean'
    });
    expect(badSettings.success).toBe(false);
  });

  test('6. Inventory Transactions: requires stock or delta, rejects fractional or negative counts', () => {
    expect(inventoryUpdateSchema.safeParse({}).success).toBe(false);
    expect(inventoryUpdateSchema.safeParse({ stock: -3 }).success).toBe(false);
    expect(inventoryUpdateSchema.safeParse({ stock: 4.75 }).success).toBe(false);
    expect(inventoryUpdateSchema.safeParse({ delta: 2 }).success).toBe(true);
    expect(inventoryUpdateSchema.safeParse({ stock: 25 }).success).toBe(true);
  });

  test('7. EMI & Payment Records: validates positive amounts, integer EMIs, UTR format & AutoPay config', () => {
    expect(markEmiPaidSchema.safeParse({ customerId: 'SOL-1001', emiNumber: 1, utrNumber: '123' }).success).toBe(false);
    expect(partialPaymentSchema.safeParse({ customerId: 'SOL-1001', emiNumber: 1, amount: 0 }).success).toBe(false);
    expect(earlyClosureSchema.safeParse({ customerId: 'SOL-1001', amountPaid: -50 }).success).toBe(false);
    expect(partPrepaymentSchema.safeParse({ customerId: 'SOL-1001', amount: 10000, strategy: 'INVALID' }).success).toBe(false);
    expect(customerSubmitUtrSchema.safeParse({ emiNumber: 2, utrNumber: '429102938475', amount: 4500 }).success).toBe(true);
    expect(customerAutopaySchema.safeParse({ status: 'Active', type: 'UPI_AUTOPAY', upiId: 'bad-upi' }).success).toBe(false);
  });

  test('8. Referral Forms & Leads: enforces Indian mobile format, capacity >0 & string limits', () => {
    expect(referralSubmitSchema.safeParse({ referredName: 'Arun', referredMobile: '111' }).success).toBe(false);
    expect(
      referralSubmitSchema.safeParse({
        referredName: 'Arun Prakash',
        referredMobile: '9876501234',
        systemCapacityKw: 3
      }).success
    ).toBe(true);

    expect(
      leadSubmitSchema.safeParse({
        fullName: 'Meena',
        mobileNumber: '9876543210',
        systemCapacity: -2
      }).success
    ).toBe(false);
  });

  test('9. File Metadata & Middleware: blocks dangerous files, oversized files, empty files & path traversal', () => {
    const csvSchema = createFileMetadataSchema(FILE_UPLOAD_PRESETS.csvStatement);
    expect(csvSchema.safeParse({ originalname: 'stmt.csv', mimetype: 'text/csv', size: 1024 }).success).toBe(true);
    expect(csvSchema.safeParse({ originalname: '../evil.csv', mimetype: 'text/csv', size: 1024 }).success).toBe(false);
    expect(csvSchema.safeParse({ originalname: 'malware.exe', mimetype: 'application/x-msdownload', size: 1024 }).success).toBe(false);
    expect(csvSchema.safeParse({ originalname: 'empty.csv', mimetype: 'text/csv', size: 0 }).success).toBe(false);

    const kycMw = validateUploadedFiles({ preset: 'kycDocument', required: true });
    const reqMissing = { files: {} };
    const resMissing = createMockRes();
    let passed = false;
    kycMw(reqMissing, resMissing, () => { passed = true; });
    expect(passed).toBe(false);
    expect(resMissing.statusCode).toBe(400);
    expect(resMissing.body.code).toBe('VALIDATION_ERROR');

    const reqExe = {
      file: { fieldname: 'aadhaarFile', originalname: 'hack.exe', mimetype: 'application/octet-stream', size: 2048 }
    };
    const resExe = createMockRes();
    kycMw(reqExe, resExe, () => { passed = true; });
    expect(resExe.statusCode).toBe(400);
    expect(resExe.body.errors[0].field).toBe('aadhaarFile');

    const multerErr = new multer.MulterError('LIMIT_FILE_SIZE', 'csvFile');
    const resMulter = createMockRes();
    handleMulterAndValidationErrors(multerErr, {}, resMulter, () => {});
    expect(resMulter.statusCode).toBe(400);
    expect(resMulter.body.code).toBe('VALIDATION_ERROR');
  });

  test('10. Express validateBody middleware normalizes req.body and emits clear user-friendly errors', () => {
    const mw = validateBody(referralSubmitSchema);
    const reqBad = { body: { referredName: 'A', referredMobile: 'bad' } };
    const resBad = createMockRes();
    let nextCalled = false;
    mw(reqBad, resBad, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(resBad.statusCode).toBe(400);
    expect(resBad.body.code).toBe('VALIDATION_ERROR');
    expect(typeof resBad.body.message).toBe('string');
    expect(resBad.body.message.length).toBeGreaterThan(5);
    expect(Array.isArray(resBad.body.errors)).toBe(true);

    const reqGood = { body: { referredName: '  Deepak Raj  ', referredMobile: '+91 9876543210' } };
    const resGood = createMockRes();
    mw(reqGood, resGood, () => { nextCalled = true; });
    expect(nextCalled).toBe(true);
    expect(reqGood.body.referredName).toBe('Deepak Raj');
    expect(reqGood.body.referredMobile).toBe('9876543210');
  });
});
