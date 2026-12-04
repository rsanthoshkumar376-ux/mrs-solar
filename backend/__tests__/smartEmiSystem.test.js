import {
  calculateAnnualLoanEmi,
  calculateAnnualLoanSummary,
  generateAnnualAmortizationSchedule,
  MAX_ANNUAL_INTEREST_RATE,
  validateAnnualInterestRate,
  applyPartPrepayment,
  generateAmortizationSchedule
} from '../utils/calculations.js';
import {
  adminCustomerCreateSchema,
  customerSubmitUtrSchema,
  emiCalculateSchema,
  loanApplicationCreateSchema,
  ownerAdjustLoanTermsSchema,
  ownerEmiSettingsSchema
} from '../schemas/mrsSolarSchemas.js';
import { getISTDateString, runDailyInterestAndPenaltyCheck } from '../utils/scheduler.js';
import { db } from '../database/db.js';

describe('MRS SOLAR Smart EMI & 20% Cap Verification Suite', () => {
  describe('1. Interest Rate Cap Validation (Strict Max 20% p.a.)', () => {
    test('Accepts 0%, 5%, 10%, 15%, and 20% p.a.', () => {
      for (const r of [0, 5, 10, 15, 20]) {
        expect(validateAnnualInterestRate(r)).toBe(r);
        expect(emiCalculateSchema.safeParse({ loanAmount: 100000, annualInterestRate: r, emiDuration: 24 }).success).toBe(true);
        expect(ownerEmiSettingsSchema.safeParse({ defaultAnnualInterestRate: r, maxAnnualInterestRate: 20 }).success).toBe(true);
      }
    });

    test('Rejects 20.01%, 21%, 25%, and negative rates everywhere', () => {
      expect(MAX_ANNUAL_INTEREST_RATE).toBe(20);
      for (const bad of [-0.5, 20.01, 21, 25, 36]) {
        expect(() => validateAnnualInterestRate(bad)).toThrow();
        expect(emiCalculateSchema.safeParse({ loanAmount: 100000, annualInterestRate: bad, emiDuration: 24 }).success).toBe(false);
        expect(ownerEmiSettingsSchema.safeParse({ defaultAnnualInterestRate: bad }).success).toBe(false);
        expect(ownerEmiSettingsSchema.safeParse({ defaultAnnualInterestRate: 10, maxAnnualInterestRate: bad }).success).toBe(false);
        expect(loanApplicationCreateSchema.safeParse({
          solarCost: 120000,
          downPayment: 20000,
          loanAmount: 100000,
          annualInterestRate: bad,
          emiDuration: 24,
          customerAgreed: true
        }).success).toBe(false);
        expect(ownerAdjustLoanTermsSchema.safeParse({
          annualInterestRate: bad,
          loanAmount: 100000,
          emiDuration: 24,
          reason: 'Requested change',
          customerAgreed: true
        }).success).toBe(false);
      }
      expect(adminCustomerCreateSchema.safeParse({
        fullName: 'Rate Check',
        mobileNumber: '9876543210',
        aadhaarNumber: '123412341234',
        bankName: 'SBI',
        accountNumber: '1234567890',
        ifscCode: 'SBIN0001234',
        installationAddress: 'Chennai',
        solarCapacity: 3,
        solarCost: 150000,
        loanAmount: 100000,
        interestRate: 20.01,
        interestRateType: 'annual',
        emiDuration: 24
      }).success).toBe(false);
    });
  });

  describe('2. Reducing-Balance & 0% EMI Formula Calculations', () => {
    test('Calculates 0% interest using exact P / n without fallback rate bugs', () => {
      const summary = calculateAnnualLoanSummary({
        solarCost: 140000,
        downPayment: 20000,
        loanAmount: 120000,
        annualInterestRate: 0,
        durationMonths: 12,
        startDate: '2026-01-01'
      });
      expect(summary.principal).toBe(120000);
      expect(summary.monthlyEmi).toBe(10000);
      expect(summary.totalInterest).toBe(0);
      expect(summary.totalRepayment).toBe(120000);
      expect(summary.schedule).toHaveLength(12);
      expect(summary.schedule[0].interestPaid).toBe(0);
      expect(summary.schedule[11].remainingBalance).toBe(0);

      // Verify part prepayment preserves 0% annual rate
      const cust0 = {
        customerId: 'TEST-ZERO-PREPAY',
        loanAmount: 120000,
        interestRate: 0,
        interestRateType: 'annual',
        emiDuration: 12,
        emiSchedule: summary.schedule
      };
      const prepayRes = applyPartPrepayment(cust0, 20000, { strategy: 'REDUCE_EMI' });
      expect(prepayRes.updatedCustomer.emiSchedule.every((e) => e.interestPaid === 0)).toBe(true);
    });

    test('Computes 5%, 10%, 15%, and 20% reducing-balance EMIs accurately', () => {
      expect(calculateAnnualLoanEmi(100000, 5, 24)).toBeCloseTo(4387.14, 1);
      expect(calculateAnnualLoanEmi(100000, 10, 24)).toBeCloseTo(4614.49, 1);
      expect(calculateAnnualLoanEmi(100000, 15, 24)).toBeCloseTo(4848.66, 1);
      expect(calculateAnnualLoanEmi(100000, 20, 24)).toBeCloseTo(5089.58, 1);
    });

    test('Example ₹1,00,000 @ 20% p.a. / 24 months full schedule closes exactly at ₹0', () => {
      const ex = calculateAnnualLoanSummary({
        solarCost: 100000,
        downPayment: 0,
        loanAmount: 100000,
        annualInterestRate: 20,
        durationMonths: 24,
        startDate: '2026-01-01'
      });
      expect(ex.monthlyEmi).toBeCloseTo(5089.58, 2);
      expect(ex.schedule).toHaveLength(24);
      const totalPrincipalSum = ex.schedule.reduce((s, r) => s + r.principalPaid, 0);
      expect(totalPrincipalSum).toBeCloseTo(100000, 1);
      expect(ex.schedule[0].interestPaid).toBeCloseTo(1666.67, 2);
      expect(ex.schedule[23].interestPaid).toBeLessThan(ex.schedule[0].interestPaid);
      expect(ex.schedule[23].principalPaid).toBeGreaterThan(ex.schedule[0].principalPaid);
      expect(ex.schedule[23].remainingBalance).toBe(0);
    });

    test('customerSubmitUtrSchema supports both utrNumber and utr cleanly', () => {
      expect(customerSubmitUtrSchema.safeParse({ emiNumber: 1, utr: '428190123456' }).success).toBe(true);
      expect(customerSubmitUtrSchema.safeParse({ emiNumber: 1, utrNumber: '428190123456', paymentApp: 'PhonePe' }).success).toBe(true);
    });
  });

  describe('3. Automated 7-Day, 3-Day, Due-Today, & Overdue Notifications', () => {
    const custId = 'TEST-EMI-NOTIF-730';
    const checkDate = new Date('2027-03-10T06:00:00.000Z'); // IST: 2027-03-10 11:30
    const checkDateIST = getISTDateString(checkDate);

    beforeEach(async () => {
      await db.deleteOne('customers', { customerId: custId }).catch(() => {});
      await db.deleteOne('audit_runs', { auditDate: checkDateIST }).catch(() => {});
      const oldN = await db.find('notifications', { customerId: custId });
      for (const n of oldN) await db.deleteOne('notifications', { _id: n._id }).catch(() => {});

      const schedule = [
        { emiNumber: 1, dueDate: '2027-03-08', emiAmount: 5000, principalPaid: 4200, interestPaid: 800, remainingBalance: 15800, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 }, // 2d overdue
        { emiNumber: 2, dueDate: '2027-03-10', emiAmount: 5000, principalPaid: 4250, interestPaid: 750, remainingBalance: 11550, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 }, // due today
        { emiNumber: 3, dueDate: '2027-03-13', emiAmount: 5000, principalPaid: 4300, interestPaid: 700, remainingBalance: 7250, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 }, // 3 days before due
        { emiNumber: 4, dueDate: '2027-03-17', emiAmount: 5000, principalPaid: 4350, interestPaid: 650, remainingBalance: 2900, status: 'Pending', paidAmount: 0, lateFee: 0, totalOutstanding: 5000 }  // 7 days before due
      ];

      await db.create('customers', {
        customerId: custId,
        fullName: 'Notification Reminder Test',
        loanAmount: 20000,
        interestRate: 12,
        interestRateType: 'annual',
        emiDuration: 4,
        loanStatus: 'Active',
        paymentStatus: 'Pending',
        emiSchedule: schedule
      });
    });

    afterEach(async () => {
      await db.deleteOne('customers', { customerId: custId }).catch(() => {});
      await db.deleteOne('audit_runs', { auditDate: checkDateIST }).catch(() => {});
      const notifs = await db.find('notifications', { customerId: custId });
      for (const n of notifs) await db.deleteOne('notifications', { _id: n._id }).catch(() => {});
    });

    test('Creates 7d, 3d, due-today, and overdue notifications accurately in one audit run', async () => {
      await runDailyInterestAndPenaltyCheck(checkDate, { triggeredBy: 'smart-emi-test', force: true, onlyCustomerId: custId });
      const notifs = await db.find('notifications', { customerId: custId });
      const types = notifs.map((n) => n.type);
      expect(types).toContain('EMI_Reminder_7d');
      expect(types).toContain('EMI_Reminder_3d');
      expect(types).toContain('EMI_Due_Today');
      expect(types.some((t) => t.startsWith('Customer_Overdue_'))).toBe(true);
    });
  });
});
