import { z } from 'zod';
import {
  optIndianMobile,
  optStr,
  reqEmail,
  reqIndianMobile,
  reqIsoDate,
  reqStr
} from './common.js';

const pinCodeReqSchema = z.preprocess(
  (v) => (v === undefined || v === null ? undefined : String(v).trim()),
  z
    .string({ required_error: 'PIN Code is required' })
    .regex(/^[1-9][0-9]{5}$/, 'PIN Code must be a valid 6-digit Indian postal code')
);

export const WORKER_APPLICATION_STATUS_VALUES = [
  'Pending Review',
  'Application Received',
  'Under Review',
  'Shortlisted',
  'Interview Scheduled',
  'Interview Completed',
  'Recommended for Hiring',
  'Approved',
  'Rejected',
  'Withdrawn'
];

export const MANAGER_ALLOWED_APPLICATION_STATUS_VALUES = [
  'Under Review',
  'Shortlisted',
  'Interview Scheduled',
  'Interview Completed',
  'Recommended for Hiring'
];

export const workerApplicationCreateSchema = z.object({
  fullName: reqStr('Full Name', { min: 2, max: 120 }),
  mobileNumber: reqIndianMobile('Mobile Number'),
  email: reqEmail('Email Address'),
  whatsappNumber: optIndianMobile('WhatsApp Number'),
  currentAddress: reqStr('Current Address', { min: 5, max: 350 }),
  district: reqStr('District', { min: 2, max: 80 }),
  state: reqStr('State', { min: 2, max: 80 }),
  pinCode: pinCodeReqSchema,
  educationalQualification: reqStr('Educational Qualification', { min: 2, max: 120 }),
  previousWorkExperience: optStr('Previous Work Experience', { max: 500 }),
  previousSolarExperience: z.preprocess(
    (v) => {
      if (typeof v === 'boolean') return v;
      const s = String(v ?? '').trim().toLowerCase();
      if (['yes', 'true', '1'].includes(s)) return true;
      if (['no', 'false', '0'].includes(s)) return false;
      return v;
    },
    z.boolean({ required_error: 'Please indicate whether you have previous solar industry experience (Yes/No)' })
  ),
  skills: reqStr('Skills', { min: 2, max: 400 }),
  preferredJoiningDate: reqIsoDate('Preferred Joining Date'),
  additionalInformation: optStr('Additional Information', { max: 800 }),
  consentAccepted: z.preprocess(
    (v) => v === true || String(v).toLowerCase() === 'true' || v === '1' || v === 'on',
    z.literal(true, { errorMap: () => ({ message: 'You must consent to application data processing before submitting' }) })
  ),
  turnstileToken: optStr('Security token', { max: 4096 })
});

export const applicationOtpRequestSchema = z.object({
  applicationId: reqStr('Application ID', { min: 4, max: 40 }),
  mobileNumber: reqIndianMobile('Registered Mobile Number')
});

export const applicationOtpVerifySchema = z.object({
  applicationId: reqStr('Application ID', { min: 4, max: 40 }),
  mobileNumber: reqIndianMobile('Registered Mobile Number'),
  otp: z
    .string({ required_error: '6-digit OTP is required' })
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification OTP')
});

export const applicationWithdrawSchema = z.object({
  applicationId: reqStr('Application ID', { min: 4, max: 40 }),
  reason: optStr('Withdrawal reason', { max: 400 })
});

export const applicationAssignManagerSchema = z.object({
  managerId: reqStr('Assigned Manager ID', { min: 2, max: 60 }),
  notes: optStr('Assignment note', { max: 400 })
});

export const managerReviewApplicationSchema = z
  .object({
    status: z.enum(MANAGER_ALLOWED_APPLICATION_STATUS_VALUES, {
      errorMap: () => ({
        message: `Managers can update status to: ${MANAGER_ALLOWED_APPLICATION_STATUS_VALUES.join(', ')}. Final hiring Approval/Rejection is restricted to the Owner.`
      })
    }),
    interviewDate: optStr('Interview Date/Time', { max: 100 }),
    interviewMode: optStr('Interview Mode', { max: 60 }),
    interviewNotes: optStr('Interview Notes', { max: 1000 }),
    recommendationSummary: optStr('Hiring Recommendation Summary', { max: 600 })
  })
  .superRefine((data, ctx) => {
    if (data.status === 'Recommended for Hiring' && (!data.recommendationSummary && !data.interviewNotes)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['recommendationSummary'],
        message: 'Provide interview notes or a recommendation summary when recommending an applicant to the Owner'
      });
    }
  });

export const ownerDecisionSchema = z
  .object({
    decision: z.enum(['Approved', 'Rejected']),
    assignedManagerId: optStr('Assigned Manager ID', { max: 60 }),
    department: optStr('Department', { max: 100 }),
    designation: optStr('Designation', { max: 120 }),
    customTargetPanels: z.coerce.number().int().min(1).max(100).optional(),
    customBaseSalary: z.coerce.number().min(0).max(500000).optional(),
    notes: optStr('Owner decision notes', { max: 600 })
  })
  .superRefine((data, ctx) => {
    if (data.decision === 'Rejected' && (!data.notes || data.notes.trim().length < 3)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['notes'],
        message: 'Provide a brief reason when rejecting an application'
      });
    }
  });
