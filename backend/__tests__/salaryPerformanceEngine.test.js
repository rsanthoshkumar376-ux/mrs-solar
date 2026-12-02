import crypto from 'crypto';
import {
  buildDailyWeeklyProgress,
  computeEmployeePayrollBreakdown,
  DEFAULT_MANAGER_CONFIG,
  DEFAULT_WORKER_CONFIG,
  evaluateMonthExceptions,
  evaluatePaceStatus,
  resolveSalaryStructure
} from '../utils/salaryPerformanceEngine.js';
import {
  decryptUpiVpa,
  encryptUpiVpa,
  initiateUpiPayout,
  maskUpiVpa,
  verifyPayoutWebhookSignature,
  verifyUpiBeneficiary
} from '../utils/payoutProvider.js';

describe('MRS SOLAR Compliant Salary & Performance Engine', () => {
  test('resolves configured defaults correctly (Worker ₹15,000 / 7 panels, Manager ₹40,000 / 7x multiplier)', () => {
    const wStruct = resolveSalaryStructure({ employeeId: 'EMP-1001', role: 'worker' }, '2026-11', []);
    expect(wStruct.baseMonthlySalary).toBe(15000);
    expect(wStruct.defaultMonthlyPanelTarget).toBe(7);

    const mStruct = resolveSalaryStructure({ employeeId: 'MGR-1001', role: 'manager' }, '2026-11', []);
    expect(mStruct.baseMonthlySalary).toBe(40000);
    expect(mStruct.managerTeamTargetMultiplier).toBe(7);

    // Individual override wins over role default
    const customStructures = [
      { ...DEFAULT_WORKER_CONFIG },
      { ...DEFAULT_WORKER_CONFIG, employeeId: 'EMP-1001', baseMonthlySalary: 18500, defaultMonthlyPanelTarget: 9 }
    ];
    const overridden = resolveSalaryStructure({ employeeId: 'EMP-1001', role: 'worker' }, '2026-11', customStructures);
    expect(overridden.baseMonthlySalary).toBe(18500);
    expect(overridden.defaultMonthlyPanelTarget).toBe(9);
    expect(overridden.scope).toBe('individual');
  });

  test('Worker achieving 5/7 verified panels = 71.43% without auto-deducting earned fixed salary', () => {
    const breakdown = computeEmployeePayrollBreakdown({
      employee: { employeeId: 'EMP-001', fullName: 'Employee 001', role: 'worker', status: 'active' },
      month: '2026-11',
      structure: DEFAULT_WORKER_CONFIG,
      targetRecord: { effectiveTargetPanels: 7, completedPanels: 5, pendingPanels: 2, rejectedPanels: 0 },
      monthExceptions: { isActiveInMonth: true, isMidMonthJoiner: false, daysInMonth: 30, activeDaysInMonth: 30 },
      adjustments: []
    });

    expect(breakdown.achievementPct).toBe(71.43);
    expect(breakdown.earnedFixedWages).toBe(15000);
    expect(breakdown.performanceIncentive).toBe(0);
    expect(breakdown.approvedDeductionsApplied).toBe(0);
    expect(breakdown.finalPayableSalary).toBe(15000);
    expect(breakdown.complianceNote).toMatch(/Fixed monthly wages protected/i);
  });

  test('Worker exceeding target (9/7 verified panels) receives 100% milestone bonus + extra panel incentive', () => {
    const breakdown = computeEmployeePayrollBreakdown({
      employee: { employeeId: 'EMP-002', fullName: 'Top Installer', role: 'worker', status: 'active' },
      month: '2026-11',
      structure: DEFAULT_WORKER_CONFIG,
      targetRecord: { effectiveTargetPanels: 7, completedPanels: 9, pendingPanels: 0, rejectedPanels: 0 },
      monthExceptions: { isActiveInMonth: true, isMidMonthJoiner: false, daysInMonth: 30, activeDaysInMonth: 30 },
      adjustments: []
    });

    expect(breakdown.achievementPct).toBe(128.57);
    expect(breakdown.milestoneBonusAmount).toBe(1000);
    expect(breakdown.extraPanelBonusAmount).toBe(1000); // 2 extra panels * ₹500
    expect(breakdown.performanceIncentive).toBe(2000);
    expect(breakdown.finalPayableSalary).toBe(17000);
  });

  test('Legal minimum wage floor prevents approved deductions from cutting net salary below statutory minimum', () => {
    const breakdown = computeEmployeePayrollBreakdown({
      employee: { employeeId: 'EMP-003', fullName: 'Worker Three', role: 'worker', status: 'active' },
      month: '2026-11',
      structure: { ...DEFAULT_WORKER_CONFIG, baseMonthlySalary: 16000, minimumLegalWage: 15000 },
      targetRecord: { effectiveTargetPanels: 7, completedPanels: 4, pendingPanels: 0, rejectedPanels: 0 },
      monthExceptions: { isActiveInMonth: true, isMidMonthJoiner: false, daysInMonth: 30, activeDaysInMonth: 30 },
      adjustments: [
        { adjustmentId: 'ADJ-1', status: 'Approved', direction: 'deduction', amount: 3000 },
        { adjustmentId: 'ADJ-2', status: 'Pending', direction: 'deduction', amount: 5000 }
      ]
    });

    expect(breakdown.approvedDeductionsRequested).toBe(3000);
    expect(breakdown.approvedDeductionsApplied).toBe(1000); // Capped to preserve ₹15,000 floor!
    expect(breakdown.wageFloorApplied).toBe(true);
    expect(breakdown.finalPayableSalary).toBe(15000);
    expect(breakdown.pendingAdjustmentsCount).toBe(1);
  });

  test('Manager team target & salary (5 workers -> 35 target, 30 completed = 85.71%) with responsibility blend', () => {
    const breakdown = computeEmployeePayrollBreakdown({
      employee: { employeeId: 'MGR-1001', fullName: 'Suresh Kumar', role: 'manager', status: 'active' },
      month: '2026-11',
      structure: DEFAULT_MANAGER_CONFIG,
      targetRecord: { effectiveTargetPanels: 35, completedPanels: 30, pendingPanels: 2, rejectedPanels: 1 },
      monthExceptions: { isActiveInMonth: true, isMidMonthJoiner: false, daysInMonth: 30, activeDaysInMonth: 30 },
      adjustments: [],
      managerialScoreOverride: 95
    });

    expect(breakdown.achievementPct).toBe(85.71);
    expect(breakdown.originalBaseSalary).toBe(40000);
    expect(breakdown.earnedFixedWages).toBe(40000);
    expect(breakdown.managerialScore).toBe(95);
    expect(breakdown.weightedPerformanceScore).toBe(87.57); // 85.71 * 0.8 + 95 * 0.2
    expect(breakdown.finalPayableSalary).toBe(40000);
  });

  test('Pro-rata joining date and approved leaves adjust working expectations without penalizing approved leave pay', () => {
    const exc = evaluateMonthExceptions({
      employee: { employeeId: 'EMP-JOIN', joiningDate: '2026-11-16', status: 'active' },
      month: '2026-11',
      leaves: [
        { employeeId: 'EMP-JOIN', status: 'Approved', startDate: '2026-11-20', endDate: '2026-11-22' }
      ],
      attendance: [
        { employeeId: 'EMP-JOIN', date: '2026-11-16', status: 'Present' },
        { employeeId: 'EMP-JOIN', date: '2026-11-17', status: 'Present' }
      ]
    });

    expect(exc.isActiveInMonth).toBe(true);
    expect(exc.isMidMonthJoiner).toBe(true);
    expect(exc.activeDaysInMonth).toBe(15);
    expect(exc.approvedLeaveDays).toBe(3);
    expect(exc.effectiveWorkingDays).toBe(12);
    expect(exc.fixedSalaryProrationFactor).toBe(0.5);
    expect(exc.attendanceDaysPresent).toBe(2);
  });

  test('Pace evaluation and daily/weekly progress series accurately separate Approved vs Pending', () => {
    const paceBehind = evaluatePaceStatus({
      month: '2026-11',
      effectiveTargetPanels: 7,
      completedPanels: 1,
      referenceDateStr: '2026-11-20'
    });
    expect(paceBehind.isBehindTarget).toBe(true);
    expect(paceBehind.statusLabel).toBe('Behind Target');

    const series = buildDailyWeeklyProgress(
      [
        { installationDate: '2026-11-03', installationMonth: '2026-11', panelsCount: 3, panelsVerified: 3, status: 'Approved' },
        { installationDate: '2026-11-10', installationMonth: '2026-11', panelsCount: 2, panelsVerified: 0, status: 'Submitted' },
        { installationDate: '2026-11-18', installationMonth: '2026-11', panelsCount: 2, panelsVerified: 2, status: 'Approved' }
      ],
      '2026-11',
      7
    );

    expect(series.weekly[0].approvedPanels).toBe(3);
    expect(series.weekly[1].pendingPanels).toBe(2);
    expect(series.weekly[1].approvedPanels).toBe(0);
    expect(series.weekly[2].approvedPanels).toBe(2);
    expect(series.weekly[3].cumulativeApproved).toBe(5);
    expect(series.daily.length).toBe(3);
  });

  test('UPI encryption/masking, sandbox VPA validation & HMAC-SHA256 webhook signature verification', async () => {
    const rawVpa = 'Karthik.Solar@okaxis';
    const enc = encryptUpiVpa(rawVpa);
    expect(enc).not.toContain('karthik');
    expect(decryptUpiVpa(enc)).toBe('karthik.solar@okaxis');
    expect(maskUpiVpa(rawVpa)).toBe('ka***ar@okaxis');

    const validRes = await verifyUpiBeneficiary({
      vpa: 'karthik.solar@okaxis',
      fullName: 'Karthik Raja',
      employeeId: 'EMP-1001',
      config: { effectiveChannel: 'sandbox', mode: 'sandbox' }
    });
    expect(validRes.verified).toBe(true);
    expect(validRes.status).toBe('VERIFIED');

    const failRes = await verifyUpiBeneficiary({
      vpa: 'fail.invalid@okaxis',
      fullName: 'Bad Handle',
      employeeId: 'EMP-1001',
      config: { effectiveChannel: 'sandbox', mode: 'sandbox' }
    });
    expect(failRes.verified).toBe(false);
    expect(failRes.status).toBe('FAILED');

    const pendingPayout = await initiateUpiPayout({
      transactionId: 'TXN-TEST-PENDING',
      idempotencyKey: 'IDEM-TEST-1',
      vpa: 'pending.worker@oksbi',
      amountInr: 15000,
      month: '2099-01',
      config: { effectiveChannel: 'sandbox', mode: 'sandbox', autoSettleSandbox: true }
    });
    expect(pendingPayout.status).toBe('PROCESSING');
    expect(pendingPayout.providerConfirmed).toBe(false);

    // Cashfree V2 webhook HMAC check
    const rawBody = JSON.stringify({ type: 'TRANSFER_SUCCESS', data: { transfer_id: 'TXN-1' } });
    const ts = String(Date.now());
    const secret = 'test_cf_secret_123';
    process.env.CASHFREE_WEBHOOK_SECRET = secret;
    const validSig = crypto.createHmac('sha256', secret).update(`${ts}${rawBody}`).digest('base64');

    const okSigCheck = await verifyPayoutWebhookSignature({
      provider: 'cashfree',
      rawBody,
      headers: { 'x-webhook-signature': validSig, 'x-webhook-timestamp': ts }
    });
    expect(okSigCheck.valid).toBe(true);

    const badSigCheck = await verifyPayoutWebhookSignature({
      provider: 'cashfree',
      rawBody,
      headers: { 'x-webhook-signature': 'tampered_sig', 'x-webhook-timestamp': ts }
    });
    expect(badSigCheck.valid).toBe(false);
  });
});
