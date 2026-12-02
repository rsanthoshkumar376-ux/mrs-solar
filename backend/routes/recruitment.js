import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import express from 'express';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { validateBody, validateUploadedFiles } from '../middleware/validate.js';
import { createFileMetadataSchema } from '../schemas/common.js';
import {
  applicationAssignManagerSchema,
  applicationOtpRequestSchema,
  applicationOtpVerifySchema,
  applicationWithdrawSchema,
  managerReviewApplicationSchema,
  ownerDecisionSchema,
  workerApplicationCreateSchema
} from '../schemas/recruitmentSchemas.js';
import { sendAccountInvitationEmail, sendEmail } from '../utils/email.js';
import { getDocumentFromVault, saveDocument } from '../utils/storage.js';
import {
  emitDeduplicatedNotification,
  ensureDefaultSalaryStructures,
  getCurrentISTMonth,
  normalizeEmployeeRole,
  resolveSalaryStructure,
  syncMonthlyTargetsAndAlerts
} from '../utils/salaryPerformanceEngine.js';

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'mrs_solari_secret_key_13579';

// In-process test observer hook (never exposed over HTTP)
let otpObserverCallback = null;
export function registerRecruitmentOtpObserver(fn) {
  otpObserverCallback = typeof fn === 'function' ? fn : null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

const applicationUploadFields = upload.fields([
  { name: 'profilePhoto', maxCount: 1 },
  { name: 'resume', maxCount: 1 }
]);

const applicationFileSchema = createFileMetadataSchema({
  label: 'Application attachment',
  maxSizeBytes: 8 * 1024 * 1024,
  allowedMimeTypes: [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ],
  allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.doc', '.docx']
});

function normalizeMobile(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\+?91/, '')
    .replace(/^0+/, '')
    .replace(/[\s-]/g, '');
}

function hashOtp(rawOtp) {
  return crypto.createHash('sha256').update(String(rawOtp || '')).digest('hex');
}

function maskEmailAddress(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean.includes('@')) return '***';
  const [u, domain] = clean.split('@');
  if (u.length <= 2) return `${u[0] || '*'}***@${domain}`;
  return `${u.slice(0, 2)}***${u.slice(-1)}@${domain}`;
}

async function writeRecruitmentAudit({
  action,
  applicationId,
  actor = {},
  targetEmployeeId = null,
  notes = '',
  before = null,
  after = null
}) {
  await db
    .create('account_activity_logs', {
      logId: `REC-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      category: 'WORKER_RECRUITMENT_AUDIT',
      action,
      entityId: applicationId,
      targetEmployeeId,
      actorId: actor.employeeId || actor.id || actor.username || 'APPLICANT',
      actorName: actor.fullName || actor.username || 'Applicant',
      actorRole: actor.role || 'public',
      before,
      after,
      notes,
      createdAt: new Date().toISOString()
    })
    .catch((err) => console.warn('[RecruitmentAudit] Log failed:', err?.message));
}

function buildRecruitmentEmailHtml({ heading, badgeText, applicantName, bodyText, metadata = [] }) {
  const esc = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const rows = metadata
    .filter(([, val]) => val !== undefined && val !== null && val !== '')
    .map(
      ([k, val]) =>
        `<tr><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:12px;">${esc(k)}</td><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0;color:#0B132B;font-weight:700;font-size:12px;">${esc(val)}</td></tr>`
    )
    .join('');

  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#ffffff;">
    <div style="background:#0B132B;padding:20px 24px;border-bottom:4px solid #FFB703;">
      <div style="color:#FFB703;font-size:11px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;">MRS SOLAR • ${esc(badgeText)}</div>
      <h2 style="color:#ffffff;margin:6px 0 0;font-size:18px;">${esc(heading)}</h2>
    </div>
    <div style="padding:22px 24px;color:#1e293b;font-size:14px;line-height:1.6;">
      <p style="margin-top:0;">Dear <strong>${esc(applicantName)}</strong>,</p>
      <p>${esc(bodyText)}</p>
      ${rows ? `<table style="width:100%;border-collapse:collapse;margin-top:14px;background:#f8fafc;">${rows}</table>` : ''}
      <p style="margin:20px 0 0;font-size:12px;color:#64748b;">Regards,<br/><strong>MRS SOLAR Recruitment &amp; Workforce Team</strong></p>
    </div>
  </div>`;
}

async function sendRecruitmentApplicantEmail({ to, applicantName, badgeText, heading, bodyText, metadata, templateType, targetId }) {
  if (!to || !String(to).includes('@')) return;
  const html = buildRecruitmentEmailHtml({ heading, badgeText, applicantName, bodyText, metadata });
  await sendEmail(
    { to, subject: `MRS SOLAR • ${heading}`, html, text: `${heading}\n\nDear ${applicantName},\n${bodyText}` },
    heading,
    {
      recipientName: applicantName,
      recipientRole: 'Applicant',
      targetId: targetId || to,
      templateType: templateType || 'RECRUITMENT_UPDATE',
      allowDuplicate: true
    }
  ).catch((err) => console.warn('[Recruitment] Email skipped:', err?.message));
}

function sanitizeApplicationForView(app, role = 'manager') {
  return {
    applicationId: app.applicationId,
    fullName: app.fullName,
    mobileNumber: app.mobileNumber,
    email: app.email,
    whatsappNumber: app.whatsappNumber || '',
    currentAddress: app.currentAddress,
    district: app.district,
    state: app.state,
    pinCode: app.pinCode,
    educationalQualification: app.educationalQualification,
    previousWorkExperience: app.previousWorkExperience || '',
    previousSolarExperience: Boolean(app.previousSolarExperience),
    skills: app.skills,
    preferredJoiningDate: app.preferredJoiningDate,
    additionalInformation: app.additionalInformation || '',
    hasProfilePhoto: Boolean(app.photoDocRef),
    profilePhotoName: app.photoOriginalName || null,
    hasResume: Boolean(app.resumeDocRef),
    resumeFileName: app.resumeOriginalName || null,
    status: app.status,
    stageLabel: app.stageLabel || app.status,
    assignedManagerId: app.assignedManagerId || null,
    assignedManagerName: app.assignedManagerName || null,
    interviewDate: app.interviewDate || null,
    interviewMode: app.interviewMode || null,
    interviewNotes: Array.isArray(app.interviewNotes) ? app.interviewNotes : [],
    recommendationSummary: app.recommendationSummary || '',
    ownerDecision: app.ownerDecision || null,
    ownerDecisionNotes: app.ownerDecisionNotes || '',
    ownerDecisionBy: app.ownerDecisionBy || null,
    ownerDecisionAt: app.ownerDecisionAt || null,
    approvedEmployeeId: app.approvedEmployeeId || null,
    statusHistory: Array.isArray(app.statusHistory) ? app.statusHistory : [],
    submittedAt: app.submittedAt || app.createdAt,
    updatedAt: app.updatedAt,
    ...(role === 'admin' ? { consentAcceptedAt: app.consentAcceptedAt } : {})
  };
}

// ─── 1. PUBLIC WORKER APPLICATION SUBMISSION ──────────────────────────────────

router.post(
  '/apply',
  applicationUploadFields,
  validateUploadedFiles({ customSchema: applicationFileSchema, required: false }),
  validateBody(workerApplicationCreateSchema),
  async (req, res) => {
    try {
      const data = req.validatedBody;
      const cleanMobile = normalizeMobile(data.mobileNumber);
      const cleanEmail = String(data.email).trim().toLowerCase();

      const [existingApps, existingEmployees, existingUsers] = await Promise.all([
        db.find('worker_applications'),
        db.find('employees'),
        db.find('users')
      ]);

      // Prevent duplicate active applications
      const dupApp = (existingApps || []).find((a) => {
        if (['Rejected', 'Withdrawn'].includes(String(a.status))) return false;
        const aMob = normalizeMobile(a.mobileNumber);
        const aEmail = String(a.email || '').trim().toLowerCase();
        return (cleanMobile && aMob === cleanMobile) || (cleanEmail && aEmail === cleanEmail);
      });

      if (dupApp) {
        return res.status(409).json({
          message: `An active worker application (${dupApp.applicationId}) already exists for this mobile number or email address.`,
          existingApplicationId: dupApp.applicationId,
          status: dupApp.status
        });
      }

      // Prevent existing active employee/worker from re-applying
      const dupEmp = (existingEmployees || []).find((e) => {
        if (String(e.status || '').toLowerCase() === 'inactive') return false;
        return (
          (cleanMobile && normalizeMobile(e.mobileNumber) === cleanMobile) ||
          (cleanEmail && String(e.email || '').trim().toLowerCase() === cleanEmail)
        );
      });
      const dupUser = (existingUsers || []).find(
        (u) =>
          u.role !== 'customer' &&
          ((cleanEmail && String(u.email || '').trim().toLowerCase() === cleanEmail) ||
            (cleanMobile && normalizeMobile(u.mobileNumber) === cleanMobile))
      );
      if (dupEmp || dupUser) {
        return res.status(409).json({
          message: 'An employee account already exists for this email or mobile number. Please sign in via Worker Login or activate your invitation link.'
        });
      }

      const year = new Date().getFullYear();
      const seqNum = 1001 + (existingApps || []).length;
      const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
      const applicationId = `APP-${year}-${seqNum}-${rand}`;
      const nowIso = new Date().toISOString();

      let photoDocRef = null;
      let photoOriginalName = null;
      let resumeDocRef = null;
      let resumeOriginalName = null;

      const photoFile = req.files?.profilePhoto?.[0];
      if (photoFile?.buffer) {
        photoDocRef = await saveDocument(photoFile, applicationId, 'applicant_photo');
        photoOriginalName = photoFile.originalname;
      }
      const resumeFile = req.files?.resume?.[0];
      if (resumeFile?.buffer) {
        resumeDocRef = await saveDocument(resumeFile, applicationId, 'applicant_resume');
        resumeOriginalName = resumeFile.originalname;
      }

      const appRecord = await db.create('worker_applications', {
        applicationId,
        fullName: data.fullName,
        mobileNumber: cleanMobile,
        email: cleanEmail,
        whatsappNumber: data.whatsappNumber ? normalizeMobile(data.whatsappNumber) : '',
        currentAddress: data.currentAddress,
        district: data.district,
        state: data.state,
        pinCode: data.pinCode,
        educationalQualification: data.educationalQualification,
        previousWorkExperience: data.previousWorkExperience || '',
        previousSolarExperience: Boolean(data.previousSolarExperience),
        skills: data.skills,
        preferredJoiningDate: data.preferredJoiningDate,
        additionalInformation: data.additionalInformation || '',
        photoDocRef,
        photoOriginalName,
        resumeDocRef,
        resumeOriginalName,
        consentAccepted: true,
        consentAcceptedAt: nowIso,
        status: 'Pending Review',
        stageLabel: 'Application Received',
        assignedManagerId: null,
        assignedManagerName: null,
        interviewDate: null,
        interviewMode: null,
        interviewNotes: [],
        recommendationSummary: '',
        ownerDecision: null,
        ownerDecisionNotes: '',
        ownerDecisionBy: null,
        ownerDecisionAt: null,
        approvedEmployeeId: null,
        statusHistory: [
          {
            status: 'Pending Review',
            stageLabel: 'Application Received',
            updatedBy: data.fullName,
            notes: 'Worker job application submitted cleanly with privacy consent.',
            timestamp: nowIso
          }
        ],
        submittedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso
      });

      // Notify Owner + Email acknowledgement to Applicant
      await emitDeduplicatedNotification({
        dedupeKey: `REC_APP_RCV:${applicationId}`,
        recipientId: 'ADMIN',
        role: 'admin',
        type: 'APPLICATION_RECEIVED',
        title: `New Worker Application: ${data.fullName} (${applicationId})`,
        message: `${data.fullName} from ${data.district}, ${data.state} applied for Worker Position. Solar Exp: ${data.previousSolarExperience ? 'Yes' : 'No'}.`,
        metadata: { applicationId, district: data.district, fullName: data.fullName }
      });

      sendRecruitmentApplicantEmail({
        to: cleanEmail,
        applicantName: data.fullName,
        badgeText: 'Application Received',
        heading: `Application Received — ${applicationId}`,
        bodyText: 'Thank you for applying for a Worker position with MRS SOLAR! Your application status is currently Pending Review. Keep your Application ID to track status using your registered mobile number & OTP.',
        metadata: [
          ['Application ID', applicationId],
          ['Initial Status', 'Pending Review (Application Received)'],
          ['District / State', `${data.district}, ${data.state}`],
          ['Preferred Joining Date', data.preferredJoiningDate]
        ],
        templateType: 'APPLICATION_RECEIVED',
        targetId: applicationId
      });

      await writeRecruitmentAudit({
        action: 'WORKER_APPLICATION_SUBMITTED',
        applicationId,
        notes: `New application from ${data.fullName} (${data.district})`
      });

      res.status(201).json({
        success: true,
        message: 'Application submitted successfully! Keep your Application ID to track progress.',
        applicationId: appRecord.applicationId,
        status: appRecord.status,
        stageLabel: appRecord.stageLabel,
        submittedAt: appRecord.submittedAt
      });
    } catch (error) {
      console.error('[Recruitment] Submit error:', error);
      res.status(500).json({ message: 'Failed to submit worker application' });
    }
  }
);

// ─── 2. APPLICANT OTP STATUS VERIFICATION & WITHDRAWAL ────────────────────────

router.post('/status/request-otp', validateBody(applicationOtpRequestSchema), async (req, res) => {
  try {
    const cleanAppId = req.validatedBody.applicationId.trim().toUpperCase();
    const cleanMob = normalizeMobile(req.validatedBody.mobileNumber);

    const allApps = await db.find('worker_applications');
    const app = (allApps || []).find(
      (a) =>
        String(a.applicationId || '').toUpperCase() === cleanAppId &&
        normalizeMobile(a.mobileNumber) === cleanMob
    );

    if (!app) {
      return res.status(404).json({
        message: 'No application matched that Application ID and registered mobile number.'
      });
    }

    const plainOtp = String(crypto.randomInt(100000, 1000000));
    const now = Date.now();
    const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();

    await db.deleteMany('worker_application_otps', { applicationId: app.applicationId }).catch(() => {});
    await db.create('worker_application_otps', {
      otpId: `AOTP-${now.toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      applicationId: app.applicationId,
      mobileNumber: cleanMob,
      otpHash: hashOtp(plainOtp),
      attempts: 0,
      used: false,
      expiresAt,
      createdAt: new Date(now).toISOString()
    });

    if (otpObserverCallback) {
      otpObserverCallback({ applicationId: app.applicationId, mobileNumber: cleanMob, otp: plainOtp });
    }

    sendRecruitmentApplicantEmail({
      to: app.email,
      applicantName: app.fullName,
      badgeText: 'Application Status OTP',
      heading: `Verification OTP: ${plainOtp}`,
      bodyText: `Use the 6-digit One-Time Password below to view or manage your MRS SOLAR worker application (${app.applicationId}). Valid for 10 minutes.`,
      metadata: [
        ['Application ID', app.applicationId],
        ['One-Time Password (OTP)', plainOtp],
        ['Expires In', '10 minutes']
      ],
      templateType: 'APPLICATION_STATUS_OTP',
      targetId: app.applicationId
    });

    res.json({
      success: true,
      message: `A 6-digit verification OTP has been dispatched to your registered contact (${maskEmailAddress(app.email)}).`,
      maskedEmail: maskEmailAddress(app.email),
      expiresInMinutes: 10
    });
  } catch (error) {
    console.error('[Recruitment] Request OTP error:', error);
    res.status(500).json({ message: 'Failed to issue application verification OTP' });
  }
});

router.post('/status/verify-otp', validateBody(applicationOtpVerifySchema), async (req, res) => {
  try {
    const cleanAppId = req.validatedBody.applicationId.trim().toUpperCase();
    const cleanMob = normalizeMobile(req.validatedBody.mobileNumber);
    const cleanOtp = req.validatedBody.otp.trim();

    const otpRec = await db.findOne('worker_application_otps', {
      applicationId: cleanAppId,
      mobileNumber: cleanMob
    });

    if (!otpRec || otpRec.used) {
      return res.status(400).json({ message: 'No active OTP request found. Please request a fresh OTP.' });
    }
    if (otpRec.expiresAt && new Date() > new Date(otpRec.expiresAt)) {
      return res.status(400).json({ message: 'OTP has expired. Please request a new verification OTP.' });
    }
    if (Number(otpRec.attempts || 0) >= 5) {
      return res.status(429).json({ message: 'Too many invalid OTP attempts. Request a new OTP.' });
    }

    if (hashOtp(cleanOtp) !== otpRec.otpHash) {
      await db.updateOne('worker_application_otps', { _id: otpRec._id }, { attempts: Number(otpRec.attempts || 0) + 1 });
      return res.status(401).json({ message: 'Incorrect OTP code. Please check and try again.' });
    }

    await db.updateOne('worker_application_otps', { _id: otpRec._id }, { used: true, verifiedAt: new Date().toISOString() });

    const app = await db.findOne('worker_applications', { applicationId: cleanAppId });
    if (!app) return res.status(404).json({ message: 'Application record not found' });

    const applicationToken = jwt.sign(
      { scope: 'applicant_status', applicationId: app.applicationId, mobileNumber: cleanMob },
      JWT_SECRET,
      { expiresIn: '30m' }
    );

    res.json({
      success: true,
      applicationToken,
      application: {
        applicationId: app.applicationId,
        fullName: app.fullName,
        district: app.district,
        state: app.state,
        preferredJoiningDate: app.preferredJoiningDate,
        status: app.status,
        stageLabel: app.stageLabel || app.status,
        assignedManagerName: app.assignedManagerName || null,
        interviewDate: app.interviewDate || null,
        interviewMode: app.interviewMode || null,
        ownerDecisionNotes: app.ownerDecisionNotes || '',
        approvedEmployeeId: app.approvedEmployeeId || null,
        canWithdraw: !['Approved', 'Rejected', 'Withdrawn'].includes(app.status),
        statusHistory: app.statusHistory || [],
        submittedAt: app.submittedAt || app.createdAt,
        updatedAt: app.updatedAt
      }
    });
  } catch (error) {
    console.error('[Recruitment] Verify OTP error:', error);
    res.status(500).json({ message: 'Failed to verify application OTP' });
  }
});

router.post('/withdraw', validateBody(applicationWithdrawSchema), async (req, res) => {
  try {
    const rawHeader = req.headers['x-application-token'] || req.headers.authorization || '';
    const token = String(rawHeader).replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return res.status(401).json({ message: 'OTP verification is required before withdrawing an application' });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ message: 'Verification session expired. Verify OTP again.' });
    }

    const cleanAppId = req.validatedBody.applicationId.trim().toUpperCase();
    if (decoded?.scope !== 'applicant_status' || decoded.applicationId !== cleanAppId) {
      return res.status(403).json({ message: 'Verification token does not match this Application ID' });
    }

    const app = await db.findOne('worker_applications', { applicationId: cleanAppId });
    if (!app) return res.status(404).json({ message: 'Application not found' });

    if (app.status === 'Approved') {
      return res.status(409).json({
        message: 'Application has already been approved and entered employee onboarding. Contact the Owner directly.'
      });
    }
    if (app.status === 'Withdrawn') {
      return res.status(409).json({ message: 'Application is already withdrawn.' });
    }

    const nowIso = new Date().toISOString();
    const reason = req.validatedBody.reason || 'Withdrawn by applicant';
    const nextHistory = [
      ...(Array.isArray(app.statusHistory) ? app.statusHistory : []),
      {
        status: 'Withdrawn',
        stageLabel: 'Withdrawn by Applicant',
        updatedBy: app.fullName,
        notes: reason,
        timestamp: nowIso
      }
    ];

    const updated = await db.updateOne(
      'worker_applications',
      { _id: app._id },
      {
        status: 'Withdrawn',
        stageLabel: 'Withdrawn',
        withdrawnAt: nowIso,
        withdrawalReason: reason,
        statusHistory: nextHistory,
        updatedAt: nowIso
      }
    );

    await emitDeduplicatedNotification({
      dedupeKey: `REC_WITHDRAWN:${app.applicationId}`,
      recipientId: 'ADMIN',
      role: 'admin',
      type: 'APPLICATION_WITHDRAWN',
      title: `Application Withdrawn: ${app.fullName} (${app.applicationId})`,
      message: `${app.fullName} withdrew their worker application. Reason: ${reason}`,
      metadata: { applicationId: app.applicationId, reason }
    });

    await writeRecruitmentAudit({
      action: 'WORKER_APPLICATION_WITHDRAWN',
      applicationId: app.applicationId,
      before: { status: app.status },
      after: { status: 'Withdrawn' },
      notes: reason
    });

    res.json({
      success: true,
      message: 'Your worker application has been withdrawn successfully.',
      status: updated.status,
      withdrawnAt: updated.withdrawnAt
    });
  } catch (error) {
    console.error('[Recruitment] Withdraw error:', error);
    res.status(500).json({ message: 'Failed to withdraw application' });
  }
});

// ─── 3. OWNER & MANAGER "WORKER RECRUITMENT" DASHBOARD ───────────────────────

router.get(
  '/applications',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  async (req, res) => {
    try {
      const [allApps, employees, activityLogs] = await Promise.all([
        db.find('worker_applications'),
        db.find('employees'),
        db.find('account_activity_logs')
      ]);

      const role = req.user.role;
      let visible = (allApps || []).slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      if (role === 'manager') {
        visible = visible.filter((a) => a.assignedManagerId === req.user.employeeId);
      }

      if (req.query.status && req.query.status !== 'all') {
        const sFilter = String(req.query.status).trim().toLowerCase();
        visible = visible.filter((a) => String(a.status || '').toLowerCase() === sFilter);
      }
      if (req.query.district && req.query.district !== 'all') {
        const dFilter = String(req.query.district).trim().toLowerCase();
        visible = visible.filter((a) => String(a.district || '').toLowerCase() === dFilter);
      }
      if (req.query.search) {
        const q = String(req.query.search).trim().toLowerCase();
        visible = visible.filter(
          (a) =>
            String(a.applicationId || '').toLowerCase().includes(q) ||
            String(a.fullName || '').toLowerCase().includes(q) ||
            String(a.district || '').toLowerCase().includes(q) ||
            String(a.skills || '').toLowerCase().includes(q)
        );
      }

      const managersMap = new Map();
      for (const e of employees || []) {
        if (normalizeEmployeeRole(e.role) === 'manager' && e.status !== 'inactive' && !managersMap.has(e.employeeId)) {
          managersMap.set(e.employeeId, {
            employeeId: e.employeeId,
            fullName: e.fullName,
            department: e.department || 'Operations'
          });
        }
      }

      const countByStatus = (st) => visible.filter((a) => a.status === st).length;
      const stats = {
        total: visible.length,
        pendingReview: visible.filter((a) => a.status === 'Pending Review' || a.status === 'Application Received').length,
        underReview: countByStatus('Under Review'),
        shortlisted: countByStatus('Shortlisted'),
        interviewScheduled: countByStatus('Interview Scheduled'),
        interviewCompleted: countByStatus('Interview Completed'),
        recommended: countByStatus('Recommended for Hiring'),
        approved: countByStatus('Approved'),
        rejected: countByStatus('Rejected'),
        withdrawn: countByStatus('Withdrawn')
      };

      const recruitmentAudit = role === 'admin'
        ? (activityLogs || [])
            .filter((l) => l.category === 'WORKER_RECRUITMENT_AUDIT')
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
            .slice(0, 50)
        : [];

      res.json({
        success: true,
        stats,
        applications: visible.map((a) => sanitizeApplicationForView(a, role)),
        managers: role === 'admin' ? Array.from(managersMap.values()) : [],
        auditLogs: recruitmentAudit
      });
    } catch (error) {
      console.error('[Recruitment] List applications error:', error);
      res.status(500).json({ message: 'Failed to load worker applications' });
    }
  }
);

router.get(
  '/applications/:id/document/:kind',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  async (req, res) => {
    try {
      const app =
        (await db.findOne('worker_applications', { applicationId: req.params.id })) ||
        (await db.findOne('worker_applications', { _id: req.params.id }));
      if (!app) return res.status(404).json({ message: 'Application not found' });

      if (req.user.role === 'manager' && app.assignedManagerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied: Applicant not assigned to you' });
      }

      const docRef = req.params.kind === 'photo' ? app.photoDocRef : app.resumeDocRef;
      if (!docRef || !docRef.startsWith('vault://')) {
        return res.status(404).json({ message: 'Requested attachment not available' });
      }

      const docId = docRef.replace('vault://', '');
      const vaultDoc = await getDocumentFromVault(docId);
      if (!vaultDoc) return res.status(404).json({ message: 'Document could not be retrieved' });

      res.setHeader('Content-Type', vaultDoc.mimeType || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${vaultDoc.fileName || 'attachment'}"`);
      res.send(vaultDoc.buffer);
    } catch (error) {
      res.status(500).json({ message: 'Failed to retrieve applicant document' });
    }
  }
);

router.put(
  '/applications/:id/assign-manager',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(applicationAssignManagerSchema),
  async (req, res) => {
    try {
      const app =
        (await db.findOne('worker_applications', { applicationId: req.params.id })) ||
        (await db.findOne('worker_applications', { _id: req.params.id }));
      if (!app) return res.status(404).json({ message: 'Application not found' });

      if (['Approved', 'Rejected', 'Withdrawn'].includes(app.status)) {
        return res.status(409).json({ message: `Cannot assign manager to a ${app.status} application` });
      }

      const { managerId, notes } = req.validatedBody;
      const mgr = await db.findOne('employees', { employeeId: managerId });
      if (!mgr || normalizeEmployeeRole(mgr.role) !== 'manager') {
        return res.status(400).json({ message: 'Selected user is not an active Manager' });
      }

      const nowIso = new Date().toISOString();
      const nextStatus =
        app.status === 'Pending Review' || app.status === 'Application Received' ? 'Under Review' : app.status;
      const history = [
        ...(Array.isArray(app.statusHistory) ? app.statusHistory : []),
        {
          status: nextStatus,
          stageLabel: `Assigned to ${mgr.fullName}`,
          updatedBy: req.user.fullName || 'Owner',
          notes: notes || `Assigned to Manager ${mgr.fullName} (${mgr.employeeId})`,
          timestamp: nowIso
        }
      ];

      const updated = await db.updateOne(
        'worker_applications',
        { _id: app._id },
        {
          assignedManagerId: mgr.employeeId,
          assignedManagerName: mgr.fullName,
          status: nextStatus,
          stageLabel: nextStatus,
          statusHistory: history,
          updatedAt: nowIso
        }
      );

      await emitDeduplicatedNotification({
        dedupeKey: `REC_ASSIGN:${app.applicationId}:${mgr.employeeId}`,
        recipientId: mgr.employeeId,
        role: 'manager',
        type: 'APPLICATION_ASSIGNED',
        title: `Applicant Assigned for Review: ${app.fullName}`,
        message: `Owner assigned applicant ${app.fullName} (${app.applicationId}, ${app.district}) to you for screening & interview.`,
        metadata: { applicationId: app.applicationId, district: app.district }
      });

      await writeRecruitmentAudit({
        action: 'APPLICATION_ASSIGNED_TO_MANAGER',
        applicationId: app.applicationId,
        actor: req.user,
        before: { assignedManagerId: app.assignedManagerId, status: app.status },
        after: { assignedManagerId: mgr.employeeId, status: nextStatus },
        notes: `Assigned ${app.applicationId} to ${mgr.fullName}`
      });

      res.json({ success: true, application: sanitizeApplicationForView(updated, 'admin') });
    } catch (error) {
      console.error('[Recruitment] Assign manager error:', error);
      res.status(500).json({ message: 'Failed to assign application to manager' });
    }
  }
);

router.post(
  '/applications/:id/manager-review',
  authenticateToken,
  authorizeRole(['admin', 'manager']),
  validateBody(managerReviewApplicationSchema),
  async (req, res) => {
    try {
      const app =
        (await db.findOne('worker_applications', { applicationId: req.params.id })) ||
        (await db.findOne('worker_applications', { _id: req.params.id }));
      if (!app) return res.status(404).json({ message: 'Application not found' });

      if (req.user.role === 'manager' && app.assignedManagerId !== req.user.employeeId) {
        return res.status(403).json({ message: 'Access denied: Managers can only review applications assigned to them' });
      }
      if (['Approved', 'Rejected', 'Withdrawn'].includes(app.status)) {
        return res.status(409).json({ message: `Cannot modify an application already marked "${app.status}"` });
      }

      const { status, interviewDate, interviewMode, interviewNotes, recommendationSummary } = req.validatedBody;
      const nowIso = new Date().toISOString();

      const updatedNotesList = [...(Array.isArray(app.interviewNotes) ? app.interviewNotes : [])];
      if (interviewNotes) {
        updatedNotesList.push({
          note: interviewNotes,
          status,
          authorId: req.user.employeeId || req.user.username,
          authorName: req.user.fullName || req.user.username,
          authorRole: req.user.role,
          timestamp: nowIso
        });
      }

      const nextHistory = [
        ...(Array.isArray(app.statusHistory) ? app.statusHistory : []),
        {
          status,
          stageLabel: status,
          updatedBy: req.user.fullName || req.user.username,
          notes: recommendationSummary || interviewNotes || `Stage updated to ${status}`,
          timestamp: nowIso
        }
      ];

      const updated = await db.updateOne(
        'worker_applications',
        { _id: app._id },
        {
          status,
          stageLabel: status,
          interviewDate: interviewDate ?? app.interviewDate,
          interviewMode: interviewMode ?? app.interviewMode,
          interviewNotes: updatedNotesList,
          recommendationSummary: recommendationSummary || app.recommendationSummary,
          statusHistory: nextHistory,
          updatedAt: nowIso
        }
      );

      if (status === 'Shortlisted') {
        await emitDeduplicatedNotification({
          dedupeKey: `REC_SHORTLIST:${app.applicationId}:${nowIso.slice(0, 13)}`,
          recipientId: 'ADMIN',
          role: 'admin',
          type: 'APPLICATION_SHORTLISTED',
          title: `Applicant Shortlisted: ${app.fullName}`,
          message: `${req.user.fullName || 'Manager'} shortlisted ${app.fullName} (${app.applicationId}).`,
          metadata: { applicationId: app.applicationId }
        });
        sendRecruitmentApplicantEmail({
          to: app.email,
          applicantName: app.fullName,
          badgeText: 'Application Shortlisted',
          heading: `Great News! Application Shortlisted (${app.applicationId})`,
          bodyText: 'Your MRS SOLAR worker application has been shortlisted by our Operations team. We will notify you shortly with interview details.',
          metadata: [
            ['Application ID', app.applicationId],
            ['Status', 'Shortlisted'],
            ['Reviewing Manager', app.assignedManagerName || req.user.fullName || 'Operations Team']
          ],
          templateType: 'APPLICATION_SHORTLISTED',
          targetId: app.applicationId
        });
      }

      if (status === 'Interview Scheduled') {
        await emitDeduplicatedNotification({
          dedupeKey: `REC_INT_SCHED:${app.applicationId}:${nowIso.slice(0, 13)}`,
          recipientId: 'ADMIN',
          role: 'admin',
          type: 'INTERVIEW_SCHEDULED',
          title: `Interview Scheduled: ${app.fullName}`,
          message: `Interview for ${app.fullName} (${app.applicationId}) scheduled: ${updated.interviewDate || 'TBD'} (${updated.interviewMode || 'In-Person'}).`,
          metadata: { applicationId: app.applicationId, interviewDate: updated.interviewDate }
        });
        sendRecruitmentApplicantEmail({
          to: app.email,
          applicantName: app.fullName,
          badgeText: 'Interview Scheduled',
          heading: `Interview Scheduled — ${app.applicationId}`,
          bodyText: 'Your interview for the MRS SOLAR Worker position has been scheduled.',
          metadata: [
            ['Application ID', app.applicationId],
            ['Interview Date/Time', updated.interviewDate || 'To be confirmed'],
            ['Mode', updated.interviewMode || 'In-Person / Office'],
            ['Interviewer', app.assignedManagerName || req.user.fullName || 'Team Manager']
          ],
          templateType: 'INTERVIEW_SCHEDULED',
          targetId: app.applicationId
        });
      }

      if (status === 'Recommended for Hiring') {
        await emitDeduplicatedNotification({
          dedupeKey: `REC_HIRE_REC:${app.applicationId}:${nowIso.slice(0, 13)}`,
          recipientId: 'ADMIN',
          role: 'admin',
          type: 'RECOMMENDED_FOR_HIRING',
          title: `Owner Hiring Decision Needed: ${app.fullName}`,
          message: `${req.user.fullName || 'Manager'} recommended ${app.fullName} (${app.applicationId}) for hiring approval. Summary: ${updated.recommendationSummary}`,
          metadata: { applicationId: app.applicationId, managerId: req.user.employeeId }
        });
      }

      await writeRecruitmentAudit({
        action: 'APPLICATION_MANAGER_REVIEWED',
        applicationId: app.applicationId,
        actor: req.user,
        before: { status: app.status },
        after: { status },
        notes: recommendationSummary || interviewNotes || `Updated to ${status}`
      });

      res.json({ success: true, application: sanitizeApplicationForView(updated, req.user.role) });
    } catch (error) {
      console.error('[Recruitment] Manager review error:', error);
      res.status(500).json({ message: 'Failed to update application review' });
    }
  }
);

router.post(
  '/applications/:id/owner-decision',
  authenticateToken,
  authorizeRole(['admin']),
  validateBody(ownerDecisionSchema),
  async (req, res) => {
    try {
      const app =
        (await db.findOne('worker_applications', { applicationId: req.params.id })) ||
        (await db.findOne('worker_applications', { _id: req.params.id }));
      if (!app) return res.status(404).json({ message: 'Application not found' });

      if (app.status === 'Approved') {
        return res.status(409).json({
          message: `Application already approved (Employee ID: ${app.approvedEmployeeId})`
        });
      }
      if (app.status === 'Withdrawn') {
        return res.status(409).json({ message: 'Applicant withdrew this application.' });
      }

      const {
        decision,
        assignedManagerId,
        department,
        designation,
        customTargetPanels,
        customBaseSalary,
        notes
      } = req.validatedBody;
      const nowIso = new Date().toISOString();

      if (decision === 'Rejected') {
        const nextHistory = [
          ...(Array.isArray(app.statusHistory) ? app.statusHistory : []),
          {
            status: 'Rejected',
            stageLabel: 'Rejected by Owner',
            updatedBy: req.user.fullName || 'Owner',
            notes: notes || 'Application declined',
            timestamp: nowIso
          }
        ];

        const rejectedApp = await db.updateOne(
          'worker_applications',
          { _id: app._id },
          {
            status: 'Rejected',
            stageLabel: 'Rejected',
            ownerDecision: 'Rejected',
            ownerDecisionNotes: notes || '',
            ownerDecisionBy: req.user.fullName || req.user.username || 'Owner',
            ownerDecisionAt: nowIso,
            statusHistory: nextHistory,
            updatedAt: nowIso
          }
        );

        await emitDeduplicatedNotification({
          dedupeKey: `REC_REJECT:${app.applicationId}`,
          recipientId: app.assignedManagerId || 'ADMIN',
          role: app.assignedManagerId ? 'manager' : 'admin',
          type: 'APPLICATION_REJECTED',
          title: `Application Declined: ${app.fullName} (${app.applicationId})`,
          message: `Owner declined ${app.fullName}: ${notes}`,
          metadata: { applicationId: app.applicationId }
        });

        sendRecruitmentApplicantEmail({
          to: app.email,
          applicantName: app.fullName,
          badgeText: 'Application Decision',
          heading: `Update on Your MRS SOLAR Application (${app.applicationId})`,
          bodyText: `Thank you for your interest in MRS SOLAR. After review, we are unable to move forward with your application at this time. Notes: ${notes}`,
          metadata: [
            ['Application ID', app.applicationId],
            ['Status', 'Rejected']
          ],
          templateType: 'APPLICATION_REJECTED',
          targetId: app.applicationId
        });

        await writeRecruitmentAudit({
          action: 'APPLICATION_REJECTED',
          applicationId: app.applicationId,
          actor: req.user,
          before: { status: app.status },
          after: { status: 'Rejected' },
          notes
        });

        return res.json({
          success: true,
          message: 'Application rejected cleanly. No employee account was created.',
          application: sanitizeApplicationForView(rejectedApp, 'admin')
        });
      }

      // ─── OWNER APPROVAL & AUTOMATIC ONBOARDING WORKFLOW ─────────────────────
      const allEmployees = await db.find('employees');
      const numbers = (allEmployees || [])
        .filter((e) => String(e.employeeId || '').startsWith('EMP-'))
        .map((e) => parseInt(String(e.employeeId).split('-')[1], 10))
        .filter((n) => !isNaN(n) && n > 0);
      const nextEmpNum = (numbers.length > 0 ? Math.max(...numbers) : 1000) + 1;
      const newEmployeeId = `EMP-${nextEmpNum}`;

      const targetMgrId = assignedManagerId || app.assignedManagerId || 'MGR-1001';
      const mgr = (allEmployees || []).find((e) => e.employeeId === targetMgrId && normalizeEmployeeRole(e.role) === 'manager');

      const salt = await bcrypt.genSalt(10);
      const lockedTempPassword = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), salt);

      const todayStr = nowIso.slice(0, 10);
      const effectiveJoiningDate =
        app.preferredJoiningDate && app.preferredJoiningDate <= todayStr ? app.preferredJoiningDate : todayStr;

      const newEmployee = await db.create('employees', {
        employeeId: newEmployeeId,
        username: newEmployeeId.toLowerCase(),
        fullName: app.fullName,
        email: app.email,
        mobileNumber: app.mobileNumber,
        whatsappNumber: app.whatsappNumber || app.mobileNumber,
        role: 'worker',
        department: department || 'Solar Installation & Field Operations',
        designation: designation || 'Solar Installation Technician',
        managerId: mgr ? mgr.employeeId : targetMgrId,
        managerName: mgr ? mgr.fullName : app.assignedManagerName || '',
        joiningDate: effectiveJoiningDate,
        preferredJoiningDate: app.preferredJoiningDate || null,
        address: `${app.currentAddress}, ${app.district}, ${app.state} - ${app.pinCode}`,
        district: app.district,
        state: app.state,
        pinCode: app.pinCode,
        skills: app.skills,
        sourceApplicationId: app.applicationId,
        status: 'pending_activation',
        accountStatus: 'Pending Activation',
        password: lockedTempPassword,
        mustChangePassword: true,
        isDefaultPassword: false,
        createdByRole: 'admin',
        createdById: req.user.username || 'admin',
        createdByName: req.user.fullName || 'MRS SOLAR Owner',
        createdAt: nowIso,
        updatedAt: nowIso
      });

      // Sync into matching Manager team if present
      if (mgr) {
        const mgrTeam = await db.findOne('teams', { managerId: mgr.employeeId });
        if (mgrTeam) {
          const updatedMembers = Array.from(new Set([...(mgrTeam.memberIds || []), newEmployeeId]));
          await db.updateOne('teams', { _id: mgrTeam._id }, { memberIds: updatedMembers }).catch(() => {});
        }
      }

      // Generate secure 7-day single-use employee activation invitation (worker picks own User ID & Password!)
      const activationToken = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      await db.create('account_invitations', {
        token: activationToken,
        invitationType: 'worker',
        targetId: newEmployeeId,
        fullName: app.fullName,
        email: app.email,
        mobileNumber: app.mobileNumber,
        createdById: req.user.username || 'admin',
        createdByName: req.user.fullName || 'MRS SOLAR Owner',
        createdByRole: 'Owner',
        status: 'pending',
        expiresAt,
        createdAt: nowIso,
        updatedAt: nowIso
      });

      const inviteRes = await sendAccountInvitationEmail({
        to: app.email,
        fullName: app.fullName,
        category: 'Worker',
        registrationId: newEmployeeId,
        activationToken,
        invitedByName: req.user.fullName || 'MRS SOLAR Owner',
        invitedByRole: 'Owner',
        department: newEmployee.department,
        designation: newEmployee.designation
      }).catch((err) => ({ success: false, error: err?.message }));

      sendRecruitmentApplicantEmail({
        to: app.email,
        applicantName: app.fullName,
        badgeText: 'Application Approved',
        heading: `Welcome to MRS SOLAR! Application Approved (${newEmployeeId})`,
        bodyText: `Congratulations! Your Worker application (${app.applicationId}) has been approved by the Owner. Your Employee ID is ${newEmployeeId}. Please open your separate MRS SOLAR Account Activation Invitation email to choose your personal User ID and Password to access the Worker Portal.`,
        metadata: [
          ['Employee ID', newEmployeeId],
          ['Assigned Manager', newEmployee.managerName || newEmployee.managerId],
          ['Monthly Target & Salary Policy', 'Configured default (7 verified solar panels/month, ₹15,000 fixed structure)']
        ],
        templateType: 'APPLICATION_APPROVED',
        targetId: app.applicationId
      });

      // Automatically enroll into Target & Salary Management System cleanly (using Owner-configured defaults unless customized)
      const currentMonth = getCurrentISTMonth();
      const structures = await ensureDefaultSalaryStructures();
      const defaultWorkerStruct = resolveSalaryStructure(newEmployee, currentMonth, structures);
      const enrolledTargetPanels =
        customTargetPanels !== undefined && customTargetPanels !== null
          ? Number(customTargetPanels)
          : Number(defaultWorkerStruct.defaultMonthlyPanelTarget || 7);

      if (customBaseSalary !== undefined && customBaseSalary !== null) {
        await db.create('salary_structures', {
          structureId: `STR-${newEmployeeId}-${currentMonth}`,
          scope: 'employee',
          role: 'worker',
          employeeId: newEmployeeId,
          month: currentMonth,
          baseMonthlySalary: Number(customBaseSalary),
          minimumLegalWage: Number(defaultWorkerStruct.minimumLegalWage || 15000),
          defaultMonthlyPanelTarget: enrolledTargetPanels,
          incentivePerExtraPanel: Number(defaultWorkerStruct.incentivePerExtraPanel || 500),
          milestoneBonusAt100Pct: Number(defaultWorkerStruct.milestoneBonusAt100Pct || 1000),
          notes: `Custom hiring structure set during onboarding approval (${app.applicationId})`,
          updatedBy: req.user.username || 'admin',
          createdAt: nowIso,
          updatedAt: nowIso
        });
      }

      // Initialize full onboarding month target so new recruit immediately starts with configured target (default 7 panels)
      await db.create('employee_monthly_targets', {
        targetId: `EMT-${currentMonth}-${newEmployeeId}`,
        month: currentMonth,
        employeeId: newEmployeeId,
        employeeName: app.fullName,
        role: 'worker',
        managerId: newEmployee.managerId,
        structureId: defaultWorkerStruct.structureId,
        baseMonthlySalary:
          customBaseSalary !== undefined && customBaseSalary !== null
            ? Number(customBaseSalary)
            : Number(defaultWorkerStruct.baseMonthlySalary || 15000),
        configuredTargetPanels: Number(defaultWorkerStruct.defaultMonthlyPanelTarget || 7),
        effectiveTargetPanels: enrolledTargetPanels,
        completedPanels: 0,
        pendingPanels: 0,
        rejectedPanels: 0,
        remainingPanels: enrolledTargetPanels,
        achievementPct: 0,
        expectedPacePct: 0,
        isBehindTarget: false,
        statusLabel: 'On Track',
        approvedCount: 0,
        isCustomTarget: true,
        customTargetUpdatedBy: req.user.username || 'admin',
        createdAt: nowIso,
        updatedAt: nowIso
      });

      await syncMonthlyTargetsAndAlerts({ month: currentMonth, actor: req.user }).catch((err) =>
        console.warn('[Recruitment] Initial target sync note:', err?.message)
      );

      const nextHistory = [
        ...(Array.isArray(app.statusHistory) ? app.statusHistory : []),
        {
          status: 'Approved',
          stageLabel: `Approved & Invited (${newEmployeeId})`,
          updatedBy: req.user.fullName || 'Owner',
          notes: notes || `Approved for hire cleanly; assigned to Manager ${newEmployee.managerName || newEmployee.managerId}`,
          timestamp: nowIso
        }
      ];

      const approvedApp = await db.updateOne(
        'worker_applications',
        { _id: app._id },
        {
          status: 'Approved',
          stageLabel: 'Approved',
          assignedManagerId: newEmployee.managerId,
          assignedManagerName: newEmployee.managerName,
          ownerDecision: 'Approved',
          ownerDecisionNotes: notes || '',
          ownerDecisionBy: req.user.fullName || req.user.username || 'Owner',
          ownerDecisionAt: nowIso,
          approvedEmployeeId: newEmployeeId,
          invitationStatus: inviteRes?.success === false ? 'Email Dispatch Note' : 'Invitation Sent',
          statusHistory: nextHistory,
          updatedAt: nowIso
        }
      );

      await emitDeduplicatedNotification({
        dedupeKey: `REC_APPROVED:${app.applicationId}`,
        recipientId: newEmployee.managerId || 'ADMIN',
        role: newEmployee.managerId ? 'manager' : 'admin',
        type: 'APPLICATION_APPROVED',
        title: `New Hired Worker Added to Team: ${app.fullName} (${newEmployeeId})`,
        message: `Owner approved ${app.fullName} (${app.applicationId}). Monthly target (7 panels) & salary structure configured; activation invite sent to ${app.email}.`,
        metadata: { applicationId: app.applicationId, employeeId: newEmployeeId, managerId: newEmployee.managerId }
      });

      await emitDeduplicatedNotification({
        dedupeKey: `REC_INVITE_SENT:${newEmployeeId}`,
        recipientId: 'ADMIN',
        role: 'admin',
        type: 'EMPLOYEE_INVITATION_SENT',
        title: `Employee Activation Invitation Sent (${newEmployeeId})`,
        message: `Secure activation link emailed to ${app.fullName} (${app.email}). Portal access activates once they set User ID & password.`,
        metadata: { applicationId: app.applicationId, employeeId: newEmployeeId }
      });

      await writeRecruitmentAudit({
        action: 'APPLICATION_APPROVED_AND_ONBOARDED',
        applicationId: app.applicationId,
        targetEmployeeId: newEmployeeId,
        actor: req.user,
        before: { status: app.status },
        after: { status: 'Approved', employeeId: newEmployeeId, managerId: newEmployee.managerId },
        notes: `Created ${newEmployeeId}, sent activation invite, assigned to ${newEmployee.managerId}, enrolled in monthly targets & salary system`
      });

      res.json({
        success: true,
        message: `Applicant approved cleanly! Employee ${newEmployeeId} created, activation invitation sent, and enrolled in Target & Salary Management.`,
        application: sanitizeApplicationForView(approvedApp, 'admin'),
        employee: {
          employeeId: newEmployee.employeeId,
          fullName: newEmployee.fullName,
          status: newEmployee.status,
          managerId: newEmployee.managerId,
          managerName: newEmployee.managerName
        },
        invitationSent: inviteRes?.success !== false
      });
    } catch (error) {
      console.error('[Recruitment] Owner decision error:', error);
      res.status(500).json({ message: 'Failed to process hiring decision' });
    }
  }
);

export default router;
