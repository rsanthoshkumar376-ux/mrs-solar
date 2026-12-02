import {
  applicationOtpVerifySchema,
  managerReviewApplicationSchema,
  ownerDecisionSchema,
  workerApplicationCreateSchema
} from '../schemas/recruitmentSchemas.js';

describe('MRS SOLAR Worker Recruitment & Application Zod Validation', () => {
  const validApp = {
    fullName: 'Arjun Kumar',
    mobileNumber: '+91 9876543210',
    email: 'ARJUN.SOLAR@Example.COM',
    whatsappNumber: '9876543210',
    currentAddress: '12 Gandhi Road, Avadi',
    district: 'Thiruvallur',
    state: 'Tamil Nadu',
    pinCode: '600054',
    educationalQualification: 'ITI Electrician',
    previousWorkExperience: '2 years industrial wiring',
    previousSolarExperience: 'Yes',
    skills: 'Panel mounting, DC string wiring, inverter setup',
    preferredJoiningDate: '2026-12-10',
    additionalInformation: 'Ready for field travel',
    consentAccepted: true
  };

  test('normalizes and validates a complete worker application cleanly', () => {
    const res = workerApplicationCreateSchema.safeParse(validApp);
    expect(res.success).toBe(true);
    expect(res.data.mobileNumber).toBe('9876543210');
    expect(res.data.email).toBe('arjun.solar@example.com');
    expect(res.data.previousSolarExperience).toBe(true);
    expect(res.data.consentAccepted).toBe(true);
  });

  test('rejects missing consent, invalid PIN code, and invalid mobile numbers', () => {
    const noConsent = workerApplicationCreateSchema.safeParse({ ...validApp, consentAccepted: false });
    expect(noConsent.success).toBe(false);

    const badPin = workerApplicationCreateSchema.safeParse({ ...validApp, pinCode: '123' });
    expect(badPin.success).toBe(false);

    const badMobile = workerApplicationCreateSchema.safeParse({ ...validApp, mobileNumber: '12345' });
    expect(badMobile.success).toBe(false);
  });

  test('blocks managers from setting Approved/Rejected statuses and enforces rejection notes for Owner', () => {
    const mgrApproveAttempt = managerReviewApplicationSchema.safeParse({
      status: 'Approved',
      interviewNotes: 'Great candidate'
    });
    expect(mgrApproveAttempt.success).toBe(false);

    const mgrRecommendNoSummary = managerReviewApplicationSchema.safeParse({
      status: 'Recommended for Hiring'
    });
    expect(mgrRecommendNoSummary.success).toBe(false);

    const ownerRejectNoReason = ownerDecisionSchema.safeParse({
      decision: 'Rejected',
      notes: 'No'
    });
    expect(ownerRejectNoReason.success).toBe(false);

    const validOtp = applicationOtpVerifySchema.safeParse({
      applicationId: 'APP-2026-1001',
      mobileNumber: '9876543210',
      otp: '123456'
    });
    expect(validOtp.success).toBe(true);
  });
});
