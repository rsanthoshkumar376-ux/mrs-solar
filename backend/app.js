import './instrument.js';
import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'path';
import fs from 'fs/promises';
import syncFs from 'fs';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import dns from 'dns';

// Enforce IPv4 first to prevent ENETUNREACH errors on cloud hosting
if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}

// Import local modules
import { db, connectDB, checkDatabaseHealth } from './database/db.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import customerRoutes from './routes/customer.js';
import cronRoutes from './routes/cron.js';
import aiRoutes from './routes/ai.js';
import workforceRoutes, { seedWorkforceDefaults } from './routes/workforce.js';
import passwordManagementRoutes from './routes/passwordManagement.js';
import supportRoutes from './routes/support.js';
import managerRoutes from './routes/manager.js';
import referralRoutes, { calculateReferralTier } from './routes/referrals.js';
import solarCloudRoutes from './routes/solarCloud.js';
import analyticsRoutes from './routes/analytics.js';
import availabilityRoutes from './routes/availability.js';
import webhookRoutes from './routes/webhooks.js';
import locationRoutes from './routes/locations.js';
import reportRoutes from './routes/reports.js';
import payrollPerformanceRoutes from './routes/payrollPerformance.js';
import recruitmentRoutes from './routes/recruitment.js';
import { trackBackendAnalytics } from './utils/posthog.js';
import { runDailyInterestAndPenaltyCheck } from './utils/scheduler.js';
import { authenticateToken, authorizeRole, optionalAuthenticateToken } from './middleware/auth.js';
import {
  Sentry,
  captureBackendException,
  getSentryEnvironment,
  sanitizeUrl,
  setupExpressSentry
} from './instrument.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config();

export const app = express();

// High-speed response compression (Gzip/Brotli)
app.use(compression());

// Safe request diagnostics & 5xx API error telemetry middleware (never captures PII/secrets)
app.use((req, res, next) => {
  const startedAt = Date.now();
  const incomingReqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
  req.requestId = incomingReqId || crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);

  const initialEndpoint = sanitizeUrl(req.originalUrl || req.url || req.path || '/');
  const isolationScope = Sentry.getIsolationScope();
  isolationScope.setTag('app', 'mrs-solar');
  isolationScope.setTag('service', 'mrs-solar-backend');
  isolationScope.setTag('environment', getSentryEnvironment());
  isolationScope.setTag('api.endpoint', initialEndpoint);
  isolationScope.setTag('http.method', req.method);
  isolationScope.setContext('api', {
    endpoint: initialEndpoint,
    method: req.method,
    request_id: req.requestId
  });

  res.on('finish', () => {
    const endpoint = sanitizeUrl(req.originalUrl || req.url || req.path || '/');
    const durationMs = Date.now() - startedAt;

    Sentry.addBreadcrumb({
      category: 'http',
      type: 'http',
      message: `${req.method} ${endpoint} -> ${res.statusCode}`,
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warning' : 'info',
      data: {
        endpoint,
        method: req.method,
        status_code: res.statusCode,
        duration_ms: durationMs
      }
    });

    if (res.sentry) {
      res.locals.sentryCaptured = true;
    }

    if (res.statusCode >= 500 && !res.locals.sentryCaptured) {
      res.locals.sentryCaptured = true;
      res.locals.sentryEventId = captureBackendException(
        new Error(`API server error (${res.statusCode}) on ${req.method} ${endpoint}`),
        {
          req,
          status: res.statusCode,
          endpoint,
          extra: { duration_ms: durationMs, request_id: req.requestId }
        }
      );
    }
  });

  next();
});

// Enable CORS
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Turnstile-Token', 'X-Analytics-Consent']
}));

// Body parser (captures exact UTF-8 rawBody for cryptographic webhook signature verification)
app.use(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    if (buf && buf.length > 0) {
      req.rawBody = buf.toString('utf8');
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Lazy DB Connection Middleware (Guarantees connection for Serverless / Vercel)
let isConnected = false;
app.use(async (req, res, next) => {
  if (!isConnected) {
    try {
      await connectDB();
      isConnected = true;
      seedWorkforceDefaults().catch(() => {});
    } catch (err) {
      console.warn('DB lazy connection note:', err.message);
    }
  }
  next();
});

// Serve Uploaded Files
const uploadsPath = path.join(__dirname, 'data', 'uploads');
app.use('/uploads', express.static(uploadsPath));

// Serve Frontend Static Production Build (declared before SPA HTML router)
const frontendDistPath = path.join(__dirname, '..', 'frontend', 'dist');

// Serve React SPA on direct HTML browser navigations before non-/api route aliases (e.g. /manager?tab=map)
app.use((req, res, next) => {
  const accept = String(req.headers.accept || '');
  const isSpaHtmlNav =
    req.method === 'GET' &&
    accept.includes('text/html') &&
    !req.path.startsWith('/api/') &&
    !req.path.startsWith('/uploads/') &&
    !req.path.startsWith('/assets/') &&
    !req.path.startsWith('/health') &&
    !req.path.startsWith('/webhooks') &&
    !/\.(js|css|map|png|jpg|jpeg|gif|svg|ico|json|apk|woff|woff2|ttf)$/i.test(req.path);

  if (isSpaHtmlNav) {
    const indexPath = path.join(frontendDistPath, 'index.html');
    if (syncFs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
  }
  next();
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/customer', customerRoutes);
app.use('/api/cron', cronRoutes);
app.use(['/api/ai', '/ai'], aiRoutes);
app.use(['/api/workforce', '/workforce'], workforceRoutes);
app.use('/api/admin/password-management', passwordManagementRoutes);
app.use(['/api/support', '/support'], supportRoutes);
app.use(['/api/manager', '/manager'], managerRoutes);
app.use(['/api/referrals', '/referrals'], referralRoutes);
app.use(['/api/solar-cloud', '/solar-cloud'], solarCloudRoutes);
app.use(['/api/analytics', '/analytics'], analyticsRoutes);
app.use(['/api/availability', '/availability'], availabilityRoutes);
app.use(['/api/webhooks', '/webhooks'], webhookRoutes);
app.use(['/api/locations', '/locations'], locationRoutes);
app.use(['/api/reports', '/reports'], reportRoutes);
app.use(['/api/payroll-performance', '/payroll-performance'], payrollPerformanceRoutes);
app.use(['/api/recruitment', '/recruitment'], recruitmentRoutes);

// Serve Service Worker with no-cache and root scope allowed
app.get('/sw.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(frontendDistPath, 'sw.js'));
});

// Block direct HTTP access to hidden source maps in every environment
app.use((req, res, next) => {
  if (req.path.endsWith('.map')) {
    return res.status(404).json({ message: 'Not Found' });
  }
  next();
});

app.use(express.static(frontendDistPath));

// Direct Android APK Download Endpoint
app.get(['/api/download-apk', '/MRS-SOLAR.apk', '/download/apk'], (req, res) => {
  const possiblePaths = [
    path.join(frontendDistPath, 'MRS-SOLAR.apk'),
    path.join(__dirname, '..', 'frontend', 'public', 'MRS-SOLAR.apk'),
    path.join(__dirname, 'test_download.apk')
  ];
  for (const apkPath of possiblePaths) {
    if (syncFs.existsSync(apkPath)) {
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="MRS-SOLAR.apk"');
      return res.sendFile(path.resolve(apkPath));
    }
  }
  res.redirect('https://github.com/rsanthoshkumar376-ux/mrs-solar/releases/download/app-release/MRS-SOLAR.apk');
});

// Secure Public API & Database Health Check (Zero secrets, connection strings, or infra config exposed)
async function healthCheckHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const dbHealth = await checkDatabaseHealth({ timeoutMs: 3500 });
  const isDbDown = dbHealth.status === 'down';
  const httpStatus = isDbDown ? 503 : 200;

  if (req.method === 'HEAD') {
    return res.status(httpStatus).end();
  }

  return res.status(httpStatus).json({
    status: isDbDown ? 'down' : dbHealth.status === 'degraded' ? 'degraded' : 'ok',
    timestamp: new Date().toISOString(),
    services: {
      backend: {
        status: 'up',
        httpStatus
      },
      database: {
        status: dbHealth.status,
        latencyMs: dbHealth.latencyMs
      }
    }
  });
}

app.get(['/api/health', '/health'], healthCheckHandler);
app.head(['/api/health', '/health'], healthCheckHandler);

// Controlled Sentry verification endpoint (restricted in production unless Admin JWT or ALLOW_SENTRY_TEST=true)
app.get('/api/health/sentry-test', optionalAuthenticateToken, (req, res, next) => {
  const isProd = getSentryEnvironment() === 'production';
  const isAllowed = !isProd || process.env.ALLOW_SENTRY_TEST === 'true' || req.user?.role === 'admin';
  if (!isAllowed) {
    return res.status(403).json({ error: 'Forbidden', message: 'Controlled Sentry verification endpoint requires admin access in production.' });
  }

  const mode = String(req.query?.mode || 'error').toLowerCase();
  if (mode === 'message') {
    const eventId = captureBackendException(
      new Error('Controlled MRS SOLAR backend diagnostic message'),
      {
        req,
        status: 200,
        level: 'info',
        tags: { test_event: 'true', mode: 'message' },
        extra: { diagnostic: 'controlled_verification', secretCheck: 'masked_by_scrubber' }
      }
    );
    return res.json({
      ok: true,
      mode: 'message',
      environment: getSentryEnvironment(),
      requestId: req.requestId,
      referenceId: eventId || null
    });
  }

  const err = new Error('Controlled MRS SOLAR backend Sentry test error');
  err.status = 500;
  return next(err);
});

import { verifyTurnstile } from './middleware/turnstile.js';
import { handleMulterAndValidationErrors, validateBody } from './middleware/validate.js';
import { leadSubmitSchema } from './schemas/mrsSolarSchemas.js';

// Role-scoped leads listing endpoint for Admin, Manager, and Worker portals
app.get(['/api/leads', '/leads'], authenticateToken, authorizeRole(['admin', 'manager', 'worker']), async (req, res) => {
  try {
    const allLeads = (await db.find('leads')) || [];
    let filtered = allLeads;
    if (req.user.role === 'worker') {
      const empId = req.user.employeeId;
      filtered = allLeads.filter(
        (l) => l.assignedToId === empId || l.workerId === empId || !l.assignedToId
      );
    } else if (req.user.role === 'manager') {
      const empId = req.user.employeeId;
      const employees = (await db.find('employees')) || [];
      const teamIds = new Set(
        employees.filter((e) => e.managerId === empId || e.employeeId === empId).map((e) => e.employeeId)
      );
      filtered = allLeads.filter(
        (l) => !l.assignedToId || teamIds.has(l.assignedToId) || l.managerId === empId
      );
    }
    const sorted = [...filtered].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json(sorted);
  } catch (err) {
    console.error('Fetch leads error:', err);
    res.status(500).json({ message: 'Failed to load leads' });
  }
});

// Public Solar ROI Leads submission endpoint (Free Lead Capture & Referral Inquiries)
app.post(['/api/leads', '/leads'], verifyTurnstile, validateBody(leadSubmitSchema), async (req, res) => {
  try {
    const { fullName, mobileNumber, email, district, monthlyEbBill, systemCapacity, estimatedSubsidy, roofType, notes, referralCode, loanTenureMonths } = req.body;
    if (!fullName || !mobileNumber) {
      return res.status(400).json({ message: 'Name and mobile number are required.' });
    }
    const lead = await db.create('leads', {
      fullName: String(fullName).trim(),
      mobileNumber: String(mobileNumber).trim(),
      email: email ? String(email).trim() : '',
      district: district || 'Thiruvallur',
      monthlyEbBill: Number(monthlyEbBill) || 0,
      systemCapacity: Number(systemCapacity) || 1,
      estimatedSubsidy: Number(estimatedSubsidy) || 30000,
      roofType: roofType || 'RCC Concrete',
      referralCode: referralCode ? String(referralCode).trim() : '',
      loanTenureMonths: Number(loanTenureMonths) || 60,
      notes: notes || '',
      status: 'New',
      createdAt: new Date().toISOString()
    });

    // If referred by an existing customer, automatically register in referrals for Manager & Owner confirmation
    if (referralCode && referralCode.trim()) {
      try {
        const cleanRef = referralCode.trim().replace(/^MRS-/i, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        const allCusts = (await db.find('customers')) || [];
        const referrer = allCusts.find(cust => {
          const cId = (cust.customerId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
          return cId === cleanRef;
        });

        if (referrer) {
          const allRefs = (await db.find('referrals')) || [];
          const myApproved = allRefs.filter(r => r.referrerCustomerId === referrer.customerId && r.status === 'approved');
          const tierInfo = calculateReferralTier(myApproved.length);
          const newRefId = `REF-${Date.now().toString().slice(-6)}`;

          await db.create('referrals', {
            referralId: newRefId,
            referrerCustomerId: referrer.customerId,
            referrerName: referrer.fullName || referrer.customerId,
            referrerMobile: referrer.mobileNumber || '',
            referredName: String(fullName).trim(),
            referredMobile: String(mobileNumber).trim().slice(-10),
            systemCapacityKw: Number(systemCapacity) || 3,
            district: district || referrer.district || 'Thiruvallur',
            referralTier: tierInfo.tier,
            rewardAmount: tierInfo.reward,
            status: 'pending_approval',
            appliedToEmi: false,
            appliedEmiNumber: null,
            notes: `Submitted via Referral Website (Code: ${referralCode})`,
            createdAt: new Date().toISOString(),
            approvedBy: null,
            approvedAt: null
          });

          const notifTitle = `🎁 New Referral Lead: ${fullName} (₹${tierInfo.reward})`;
          const notifMsg = `${referrer.fullName} referred ${fullName} (${mobileNumber}). Tier ${tierInfo.tier} reward of ₹${tierInfo.reward} ready for Manager/Owner confirmation.`;
          await Promise.all([
            db.create('notifications', {
              role: 'manager',
              type: 'NEW_REFERRAL',
              title: notifTitle,
              message: notifMsg,
              referralId: newRefId,
              read: false,
              createdAt: new Date().toISOString()
            }),
            db.create('notifications', {
              role: 'admin',
              type: 'NEW_REFERRAL',
              title: notifTitle,
              message: notifMsg,
              referralId: newRefId,
              read: false,
              createdAt: new Date().toISOString()
            })
          ]);
        }
      } catch (refErr) {
        console.warn('Auto-referral creation warning:', refErr.message);
      }
    }

    // Notify Administrator of new prospective lead / referral inquiry
    try {
      await db.create('notifications', {
        role: 'admin',
        type: 'NEW_LEAD',
        title: `☀️ New Solar Inquiry: ${fullName}`,
        message: `${fullName} (${mobileNumber}) from ${district || 'Thiruvallur'} inquired for a ${systemCapacity || 3} kW solar system.${referralCode ? ` Referred by: ${referralCode}` : ''}`,
        leadId: lead._id,
        read: false,
        createdAt: new Date().toISOString()
      });
    } catch (notifErr) {
      console.warn('Admin notification warning:', notifErr.message);
    }

    trackBackendAnalytics({
      event: 'referral_lead_submitted',
      req,
      properties: {
        portal_section: referralCode ? 'referral_portal' : 'calculator',
        has_referral_code: Boolean(referralCode && String(referralCode).trim()),
        capacity_kw: Number(systemCapacity) || 1
      }
    }).catch(() => {});

    res.json({ success: true, message: 'Inquiry submitted successfully! Our solar engineer will contact you shortly.', leadId: lead._id });
  } catch (err) {
    console.error('Lead submission error:', err);
    res.status(500).json({ message: err.message || 'Failed to submit inquiry. Please try again.' });
  }
});

// App Version & Update Info Endpoint
app.get('/api/version', (req, res) => {
  res.json({
    version: '1.4.0',
    buildNumber: 140,
    releaseDate: '2026-10-11',
    apkDownloadUrl: '/api/download-apk',
    cloudMirrorUrl: 'https://github.com/rsanthoshkumar376-ux/mrs-solar/releases/download/app-release/MRS-SOLAR.apk',
    changelog: [
      'Admin UPI Settings: Configure & dynamically select active payment UPI',
      'Dynamic Customer Quick Pay QR Code with 1-Tap GPay / PhonePe / Paytm',
      'Customer record editing (Personal, Bank, Solar specs)',
      '12-digit UPI UTR payment verification & receipts',
      'Automated Bank CSV Statement Reconciler'
    ]
  });
});

// SPA Fallback for Client-Side Routing (React Router)
app.get('*', (req, res) => {
  if (!req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
    if (req.path.includes('/assets/') || /\.(js|css|png|jpg|jpeg|gif|svg|ico|json|woff|woff2|ttf)$/i.test(req.path)) {
      const fileName = path.basename(req.path);
      const assetPath = path.join(frontendDistPath, 'assets', fileName);
      return res.sendFile(assetPath, (err) => {
        if (err) {
          res.status(404).json({ message: 'Static asset not found' });
        }
      });
    }

    const indexPath = path.join(frontendDistPath, 'index.html');
    res.sendFile(indexPath, (err) => {
      if (err) {
        res.status(200).send('<h1>MRS SOLAR Server is Running!</h1><p>Frontend is currently initializing.</p>');
      }
    });
  } else {
    res.status(404).json({ message: 'Resource Not Found' });
  }
});

// Translate Multer upload limits and Zod errors into structured 400 validation JSON
app.use(handleMulterAndValidationErrors);

// Final customer-safe JSON error responder (expressIntegration v11 already captures unhandled route errors)
app.use((err, req, res, next) => {
  const status = err?.status || err?.statusCode || 500;
  res.locals.sentryCaptured = true;
  if (res.sentry) {
    res.locals.sentryEventId = res.sentry;
  } else if (status >= 500) {
    res.locals.sentryEventId = res.sentry || undefined;
  }

  if (res.headersSent) {
    return next(err);
  }

  return res.status(status).json({
    error: status >= 500 ? 'Internal Server Error' : 'Request Failed',
    message:
      status >= 500
        ? 'An unexpected server error occurred. Our technical team has been notified.'
        : (err?.publicMessage || err?.message || 'Unable to process your request.'),
    requestId: req.requestId,
    referenceId: res.locals.sentryEventId || res.sentry || undefined
  });
});

// Seed Initial Admin User
export async function seedAdmin() {
  try {
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash('2332', salt);

    const adminUser = await db.findOne('users', { role: 'admin' });
    if (!adminUser) {
      console.log('Seeding initial owner/admin account...');
      await db.create('users', {
        username: 'MRSassociates',
        password: hashedPassword,
        role: 'admin'
      });
      console.log('Owner account seeded: MRSassociates / 2332');
    } else {
      await db.updateOne('users', { _id: adminUser._id }, { username: 'MRSassociates', password: hashedPassword });
      console.log('Owner account updated: MRSassociates / 2332');
    }

    const customers = await db.find('customers');
    for (const c of customers) {
      if (c.mobileNumber) {
        const cSalt = await bcrypt.genSalt(10);
        const cHash = await bcrypt.hash(String(c.mobileNumber).trim(), cSalt);
        const userAcc = await db.findOne('users', { customerId: c.customerId });
        if (userAcc) {
          await db.updateOne('users', { _id: userAcc._id }, { 
            username: c.fullName ? c.fullName.trim() : c.customerId,
            password: cHash 
          });
        }
      }
    }
  } catch (error) {
    console.error('Failed to seed admin user:', error);
  }
}

export { connectDB, db, uploadsPath, frontendDistPath };
export default app;
