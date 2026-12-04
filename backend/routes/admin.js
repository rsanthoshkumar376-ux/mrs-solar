import express from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { 
  calculateAnnualLoanSummary,
  generateAmortizationSchedule, 
  generateAnnualAmortizationSchedule,
  MAX_ANNUAL_INTEREST_RATE,
  recalculateCustomerEmiStatus,
  processPartialEmiPayment,
  calculateEarlyClosurePayoff,
  processEarlyClosure,
  applyPartPrepayment,
  toPaise,
  toRupees,
  validateAnnualInterestRate
} from '../utils/calculations.js';
import {
  computeCustomerLoanSnapshot,
  getEmiSettings,
  isDuplicateUtr,
  renderDownloadableReceiptHtml,
  saveEmiSettings
} from '../utils/emiSettings.js';
import { logAdminAction } from '../utils/logger.js';
import { runDailyInterestAndPenaltyCheck } from '../utils/scheduler.js';
import {
  sendReceiptEmail,
  sendInstallationUpdateEmail,
  sendAccountInvitationEmail,
  retryFailedEmailDelivery,
  testEmailConnection,
  getEmailConfig,
  VALID_EMAIL_PROVIDERS
} from '../utils/email.js';
import { 
  saveDocument, 
  getDocumentFromVault, 
  verifySignedExpiringToken, 
  resolveCustomerDocumentUrls, 
  maskAadhaar 
} from '../utils/storage.js';
import { 
  getUpiConfig, 
  getActiveUpiAccount, 
  setActiveUpiAccount, 
  saveUpiAccount, 
  deleteUpiAccount 
} from '../utils/upiConfig.js';
import { calculateSolarStats, getFormattedDate } from '../utils/solarStats.js';
import { enrichCustomerWithSubsidy } from '../utils/subsidyHelper.js';
import { validateBody, validateUploadedFiles } from '../middleware/validate.js';
import {
  adminCustomerCreateSchema,
  adminCustomerEmailUpdateSchema,
  adminCustomerSubsidyUpdateSchema,
  adminCustomerUpdateSchema,
  commissioningChecklistSchema,
  earlyClosureSchema,
  emiCalculateSchema,
  markEmiPaidSchema,
  ownerAdjustLoanTermsSchema,
  ownerEmiSettingsSchema,
  ownerLoanApplicationDecisionSchema,
  ownerRejectUtrSchema,
  partialPaymentSchema,
  partPrepaymentSchema,
  reconcileCsvBodySchema,
  solarLogEntrySchema
} from '../schemas/mrsSolarSchemas.js';

const router = express.Router();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// In-Memory Storage: Never write sensitive identity documents to ephemeral local disk!
const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 } // 15MB max file size
});

const documentFields = [
  { name: 'aadhaarFile', maxCount: 1 },
  { name: 'panFile', maxCount: 1 },
  { name: 'photoFile', maxCount: 1 },
  { name: 'electricityBillFile', maxCount: 1 },
  { name: 'propertyProofFile', maxCount: 1 },
  { name: 'agreementFile', maxCount: 1 }
];

// In-Memory Dashboard Cache (1-2 minutes TTL to minimize DB scans)
let dashboardCache = { data: null, timestamp: 0 };
const DASHBOARD_CACHE_TTL = 90 * 1000; // 90 seconds

export function invalidateDashboardCache() {
  dashboardCache = { data: null, timestamp: 0 };
}

// 1. Dashboard Statistics (Cached for high performance)
router.get('/dashboard-stats', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    if (dashboardCache.data && (Date.now() - dashboardCache.timestamp < DASHBOARD_CACHE_TTL)) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(dashboardCache.data);
    }

    const customers = await db.find('customers');
    const payments = await db.find('payments');

    // Total counts
    const totalCustomers = customers.length;
    const activeCustomers = customers.filter(c => c.loanStatus === 'Active').length;
    const completedCustomers = customers.filter(c => c.loanStatus === 'Completed').length;
    const overdueCustomers = customers.filter(c => c.paymentStatus === 'Overdue').length;

    // Loan details
    const totalLoanAmount = customers.reduce((sum, c) => sum + (Number(c.loanAmount) || 0), 0);
    const totalCapacity = customers.reduce((sum, c) => sum + (Number(c.solarCapacity) || 0), 0);

    // Sum from payment records
    const totalAmountCollected = payments
      .filter(p => p.status === 'Paid')
      .reduce((sum, p) => sum + (Number(p.paidAmount) || 0), 0);

    const totalInterestCollected = payments
      .filter(p => p.status === 'Paid')
      .reduce((sum, p) => sum + (Number(p.interestPaid) || 0), 0);

    const totalLateFeeCollected = payments
      .filter(p => p.status === 'Paid')
      .reduce((sum, p) => sum + (Number(p.lateFeePaid) || 0), 0);

    const totalProfit = totalInterestCollected + totalLateFeeCollected;

    // Outstanding / Pending calculation
    const pendingPaymentsCount = customers.reduce((count, c) => {
      return count + (c.emiSchedule ? c.emiSchedule.filter(e => e.status !== 'Paid').length : 0);
    }, 0);

    const totalOutstandingAmount = customers.reduce((sum, c) => sum + (Number(c.totalOutstandingAmount) || 0), 0);

    // Monthly Collection Chart (Current year split by months)
    const currentYear = new Date().getFullYear();
    const monthlyCollection = Array(12).fill(0);
    const monthlyProfit = Array(12).fill(0);

    payments
      .filter(p => p.status === 'Paid' && new Date(p.paymentDate).getFullYear() === currentYear)
      .forEach(p => {
        const month = new Date(p.paymentDate).getMonth();
        monthlyCollection[month] += Number(p.paidAmount) || 0;
        monthlyProfit[month] += (Number(p.interestPaid) || 0) + (Number(p.lateFeePaid) || 0);
      });

    // Portfolio-at-Risk (PAR) & Financial P&L Analytics
    const now = new Date();
    let par0Amount = 0;   // Up-to-date / Paid / Due within 30 days
    let par30Amount = 0;  // 1-30 days overdue
    let par60Amount = 0;  // 31-60 days overdue
    let par90Amount = 0;  // 61-90 days overdue
    let npaAmount = 0;    // >90 days overdue (NPA)
    let totalPrincipalCollected = 0;

    payments
      .filter(p => p.status === 'Paid')
      .forEach(p => {
        totalPrincipalCollected += Number(p.principalPaid) || Math.max(0, (Number(p.paidAmount) || 0) - (Number(p.interestPaid) || 0) - (Number(p.lateFeePaid) || 0));
      });

    customers.forEach(c => {
      const schedule = Array.isArray(c.emiSchedule) ? c.emiSchedule : [];
      let maxOverdueDays = 0;

      schedule.forEach(emi => {
        if (emi.status !== 'Paid' && emi.dueDate) {
          const due = new Date(emi.dueDate);
          if (due < now) {
            const diffDays = Math.floor((now - due) / (1000 * 60 * 60 * 24));
            if (diffDays > maxOverdueDays) maxOverdueDays = diffDays;
          }
        }
      });

      const customerPrincipal = Number(c.loanAmount) || 0;
      if (maxOverdueDays === 0) {
        par0Amount += customerPrincipal;
      } else if (maxOverdueDays <= 30) {
        par30Amount += customerPrincipal;
      } else if (maxOverdueDays <= 60) {
        par60Amount += customerPrincipal;
      } else if (maxOverdueDays <= 90) {
        par90Amount += customerPrincipal;
      } else {
        npaAmount += customerPrincipal;
      }
    });

    const parMetrics = {
      par0Amount: Math.round(par0Amount),
      par30Amount: Math.round(par30Amount),
      par60Amount: Math.round(par60Amount),
      par90Amount: Math.round(par90Amount),
      npaAmount: Math.round(npaAmount),
      npaRatioPct: totalLoanAmount > 0 ? ((npaAmount / totalLoanAmount) * 100).toFixed(1) : '0.0',
      collectionEfficiencyPct: (totalAmountCollected + totalOutstandingAmount) > 0 
        ? ((totalAmountCollected / (totalAmountCollected + totalOutstandingAmount)) * 100).toFixed(1) 
        : '100.0',
      totalPrincipalDisbursed: totalLoanAmount,
      totalPrincipalCollected: Math.round(totalPrincipalCollected),
      totalInterestIncome: Math.round(totalInterestCollected),
      totalLateFeeIncome: Math.round(totalLateFeeCollected),
      netProfitMarginPct: totalLoanAmount > 0 ? ((totalProfit / totalLoanAmount) * 100).toFixed(1) : '0.0'
    };

    const [loanApplications, emiSettings] = await Promise.all([
      db.find('loan_applications').catch(() => []),
      getEmiSettings()
    ]);

    let totalActiveLoans = 0;
    let totalExpectedEmiAmount = 0;
    let totalPendingEmiAmount = 0;
    let totalOverdueEmiAmount = 0;
    let totalExpectedInterestIncome = 0;
    let pendingUtrVerificationCount = 0;

    customers.forEach((c) => {
      const snap = computeCustomerLoanSnapshot(c, now);
      if (snap.loanStatus !== 'Completed' && snap.loanStatus !== 'Closed' && snap.loanAmount > 0) {
        totalActiveLoans++;
      }
      totalExpectedEmiAmount += snap.totalExpectedRepayment;
      totalPendingEmiAmount += snap.totalPendingAmount;
      totalOverdueEmiAmount += snap.totalOverdueAmount;
      totalExpectedInterestIncome += snap.totalInterestExpected;
      if (snap.hasPendingUtr) {
        pendingUtrVerificationCount++;
      }
    });

    const pendingLoanApplicationsCount = loanApplications.filter((a) => a.status === 'Pending Owner Approval').length;

    const statsResult = {
      totalCustomers,
      activeCustomers,
      completedCustomers,
      overdueCustomers,
      totalActiveLoans,
      totalExpectedEmiAmount: Math.round(totalExpectedEmiAmount * 100) / 100,
      totalPendingEmiAmount: Math.round(totalPendingEmiAmount * 100) / 100,
      totalOverdueEmiAmount: Math.round(totalOverdueEmiAmount * 100) / 100,
      totalExpectedInterestIncome: Math.round(totalExpectedInterestIncome * 100) / 100,
      pendingUtrVerificationCount,
      pendingLoanApplicationsCount,
      emiSettings,
      totalSolarCapacityKw: totalCapacity,
      totalLoanAmount,
      totalAmountCollected,
      totalProfit,
      pendingPaymentsCount,
      totalOutstandingAmount,
      parMetrics,
      chartData: {
        months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
        collections: monthlyCollection.map(v => Math.round(v)),
        profits: monthlyProfit.map(v => Math.round(v))
      }
    };

    dashboardCache = { data: statsResult, timestamp: Date.now() };
    res.setHeader('X-Cache', 'MISS');
    res.json(statsResult);
  } catch (error) {
    console.error('Stats fetch error:', error);
    res.status(500).json({ message: 'Error loading dashboard statistics' });
  }
});

// 2. Customer List (with server-side filtering, search, and pagination)
router.get('/customers', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { search, loanStatus, paymentStatus, page, limit } = req.query;
    let customers = await db.find('customers');

    // Run active calculations to ensure penalty/days-late is absolutely up to date when viewed
    const checkDate = new Date();
    customers = customers.map(c => recalculateCustomerEmiStatus(c, checkDate));

    if (search) {
      const q = search.toLowerCase();
      customers = customers.filter(c => 
        (c.fullName && c.fullName.toLowerCase().includes(q)) ||
        (c.customerId && c.customerId.toLowerCase().includes(q)) ||
        (c.mobileNumber && c.mobileNumber.toLowerCase().includes(q)) ||
        (c.city && c.city.toLowerCase().includes(q)) ||
        (c.district && c.district.toLowerCase().includes(q))
      );
    }

    if (loanStatus) {
      customers = customers.filter(c => c.loanStatus === loanStatus);
    }

    if (paymentStatus) {
      customers = customers.filter(c => c.paymentStatus === paymentStatus);
    }

    // Sort newest first
    customers.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    // Mask Aadhaar for all customers in list
    const safeCustomers = customers.map(c => ({
      ...c,
      aadhaarNumber: maskAadhaar(c.aadhaarNumber)
    }));

    // Server-side pagination support if page query param provided
    if (page !== undefined) {
      const pageNum = Math.max(1, parseInt(page) || 1);
      const limitNum = Math.max(1, Math.min(100, parseInt(limit) || 10));
      const total = safeCustomers.length;
      const totalPages = Math.ceil(total / limitNum) || 1;
      const skip = (pageNum - 1) * limitNum;
      const paginatedData = safeCustomers.slice(skip, skip + limitNum);

      return res.json({
        customers: paginatedData,
        pagination: {
          total,
          page: pageNum,
          limit: limitNum,
          totalPages
        }
      });
    }

    res.json(safeCustomers);
  } catch (error) {
    console.error('Customers fetch error:', error);
    res.status(500).json({ message: 'Error retrieving customers' });
  }
});

// 3. Customer Details (with dynamic signed expiring URLs for documents)
router.get('/customers/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customer = (await db.findOne('customers', { _id: req.params.id })) || 
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    // Refresh status calculations in real time
    const updatedCustomer = recalculateCustomerEmiStatus(customer, new Date());
    
    // Resolve all documents to active, signed, expiring URLs (15 min validity)
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const safeCustomer = await resolveCustomerDocumentUrls(updatedCustomer, baseUrl);

    const enrichedCustomer = enrichCustomerWithSubsidy(safeCustomer);
    res.json(enrichedCustomer);
  } catch (error) {
    console.error('Customer fetch error:', error);
    res.status(500).json({ message: 'Error retrieving customer details' });
  }
});

// 4. Create Customer
import { verifyTurnstile } from '../middleware/turnstile.js';
import { trackBackendAnalytics } from '../utils/posthog.js';

router.post('/customers', authenticateToken, authorizeRole(['admin']), upload.fields(documentFields), verifyTurnstile, validateUploadedFiles({ preset: 'kycDocument', required: false }), validateBody(adminCustomerCreateSchema), async (req, res) => {
  try {
    const rawData = req.body;

    // Validate essential inputs
    if (!rawData.fullName || !rawData.mobileNumber || !rawData.loanAmount || !rawData.interestRate || !rawData.emiDuration) {
      return res.status(400).json({ message: 'Missing mandatory fields: Customer Name, Mobile Number, and Loan Details are required' });
    }

    const cleanEmail = String(rawData.email || '').trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@') || !cleanEmail.includes('.')) {
      return res.status(400).json({ message: 'Email Address is compulsory and must be a valid email (e.g. customer@gmail.com)' });
    }

    const cleanAadhaar = String(rawData.aadhaarNumber || '').trim();
    if (!cleanAadhaar) {
      return res.status(400).json({ message: 'Aadhaar Number is compulsory' });
    }

    // Auto-generate customer id
    const count = (await db.find('customers')).length + 1;
    const customerId = `SOL-${1000 + count}`;

    // Upload documents directly to private cloud storage (S3/R2/Cloudinary or Encrypted Cloud Vault)
    // NEVER write sensitive identity documents to the ephemeral local disk!
    const files = req.files || {};
    const docs = {};
    for (const f of documentFields) {
      if (files[f.name] && files[f.name][0]) {
        docs[f.name] = await saveDocument(files[f.name][0], customerId, f.name);
      } else {
        docs[f.name] = null;
      }
    }

    const emiSettings = await getEmiSettings();
    const loanAmount = Number(rawData.loanAmount);
    const rawInterestRate = Number(rawData.interestRate);
    const interestRateType = rawData.interestRateType === 'monthly' ? 'monthly' : 'annual';
    const effectiveAnnualRate = interestRateType === 'annual' ? rawInterestRate : rawInterestRate * 12;

    if (!Number.isFinite(rawInterestRate) || rawInterestRate < 0 || effectiveAnnualRate > emiSettings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Annual interest rate cannot exceed ${emiSettings.maxAnnualInterestRate}% per annum (hard limit 20% p.a.).`
      });
    }

    const monthlyRate = interestRateType === 'annual' ? rawInterestRate / 1200 : rawInterestRate / 100;
    const emiDuration = Math.min(120, Math.max(1, Number(rawData.emiDuration) || 12));
    const startDate = rawData.loanStartDate || new Date().toISOString().split('T')[0];

    // Generate EMI Schedule
    const emiSchedule = interestRateType === 'annual'
      ? generateAnnualAmortizationSchedule(loanAmount, rawInterestRate, emiDuration, startDate)
      : generateAmortizationSchedule(loanAmount, monthlyRate, emiDuration, startDate);
    const monthlyEmi = emiSchedule.length > 0 ? emiSchedule[0].emiAmount : 0;

    // Auto-link referral provenance if this customer matches a submitted referral or referralCode
    const cleanNewMob = String(rawData.mobileNumber || '').replace(/\D/g, '').slice(-10);
    let linkedReferralCode = rawData.referralCode ? String(rawData.referralCode).trim() : '';
    let linkedReferrerId = rawData.referredByCustomerId ? String(rawData.referredByCustomerId).trim() : '';
    let matchedReferralRec = null;
    try {
      const allRefs = (await db.find('referrals')) || [];
      matchedReferralRec = allRefs.find(r => cleanNewMob.length === 10 && String(r.referredMobile || '').replace(/\D/g, '').slice(-10) === cleanNewMob);
      if (matchedReferralRec) {
        linkedReferrerId = linkedReferrerId || matchedReferralRec.referrerCustomerId || '';
        if (!linkedReferralCode && matchedReferralRec.referrerCustomerId) {
          linkedReferralCode = `MRS-${matchedReferralRec.referrerCustomerId.replace(/[^a-zA-Z0-9]/g, '')}`;
        }
      }
    } catch (refLinkErr) {}

    // Create Customer (Mask Aadhaar to store only last 4 digits)
    const customer = await db.create('customers', {
      customerId,
      fullName: rawData.fullName,
      fatherName: rawData.fatherName || '',
      motherName: rawData.motherName || '',
      mobileNumber: rawData.mobileNumber,
      alternateNumber: rawData.alternateNumber || '',
      email: cleanEmail || '',
      address: rawData.address || '',
      city: rawData.city || '',
      district: rawData.district || '',
      state: rawData.state || '',
      pinCode: rawData.pinCode || '',
      aadhaarNumber: maskAadhaar(rawData.aadhaarNumber),
      panNumber: rawData.panNumber || '',
      occupation: rawData.occupation || '',
      monthlyIncome: Number(rawData.monthlyIncome) || 0,
      bankDetails: {
        bankName: rawData.bankName || '',
        accountNumber: rawData.accountNumber || '',
        ifscCode: rawData.ifscCode || ''
      },
      nomineeDetails: rawData.nomineeDetails || '',
      installationAddress: rawData.installationAddress || '',
      latitude: rawData.latitude ? Number(rawData.latitude) : null,
      longitude: rawData.longitude ? Number(rawData.longitude) : null,
      tnebConsumerNumber: rawData.tnebConsumerNumber ? String(rawData.tnebConsumerNumber).trim() : '',
      solarCapacity: Number(rawData.solarCapacity) || 0,
      solarBrand: rawData.solarBrand || '',
      solarCost: Number(rawData.solarCost) || 0,
      installationDate: rawData.installationDate || '',
      warrantyDetails: rawData.warrantyDetails || '',
      referralCode: linkedReferralCode || undefined,
      referredByCustomerId: linkedReferrerId || undefined,
      solarLogs: [],
      loanAmount,
      downPayment: Number(rawData.downPayment) || 0,
      interestRate: rawInterestRate,
      annualInterestRate: Math.round(effectiveAnnualRate * 10000) / 10000,
      interestRateType,
      batteryFreeMode: true,
      emiDuration,
      monthlyEmi,
      loanStartDate: startDate,
      loanEndDate: emiSchedule.length > 0 ? emiSchedule[emiSchedule.length - 1].dueDate : '',
      loanStatus: 'Active',
      paymentStatus: 'Pending',
      remarks: rawData.remarks || '',
      documents: docs,
      emiSchedule,
      latePaymentCharges: 0,
      totalOutstandingAmount: emiSchedule.reduce((sum, e) => sum + e.emiAmount, 0)
    });

    if (matchedReferralRec && matchedReferralRec._id) {
      db.updateOne('referrals', { _id: matchedReferralRec._id }, { referredCustomerId: customerId }).catch(() => {});
    }

    // Create corresponding Customer User for login (username = fullName, password = mobileNumber)
    const salt = await bcrypt.genSalt(10);
    const rawPassword = String(rawData.mobileNumber || 'password123').trim();
    const hashedPassword = await bcrypt.hash(rawPassword, salt);
    await db.create('users', {
      username: rawData.fullName ? rawData.fullName.trim() : customerId,
      customerId: customerId,
      password: hashedPassword,
      role: 'customer'
    });

    await logAdminAction(req.user.username, 'CREATE_CUSTOMER', customerId, { name: customer.fullName });

    // Push notification for new customer
    await db.create('notifications', {
      role: 'admin',
      customerId: customerId,
      title: 'New Customer Registered',
      message: `Customer ${customer.fullName} (${customerId}) added with Loan of ₹${loanAmount.toLocaleString('en-IN')}.`,
      type: 'New_Customer',
      read: false
    });

    invalidateDashboardCache();
    res.status(201).json(customer);
  } catch (error) {
    console.error('Create customer error:', error);
    res.status(500).json({ message: 'Error creating customer record' });
  }
});

// 4b. Update Customer Email
router.put('/customers/:id/email', authenticateToken, authorizeRole(['admin']), validateBody(adminCustomerEmailUpdateSchema), async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.includes('@') || !email.includes('.')) {
      return res.status(400).json({ message: 'Valid email address is compulsory' });
    }
    const cleanEmail = email.trim().toLowerCase();
    const customer = (await db.findOne('customers', { _id: req.params.id })) || (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    await db.updateOne('customers', { _id: customer._id }, { email: cleanEmail });
    res.json({ message: `Customer email successfully updated to ${cleanEmail}`, email: cleanEmail });
  } catch (error) {
    console.error('Update email error:', error);
    res.status(500).json({ message: 'Error updating customer email' });
  }
});

// 4b.2 Update PM Surya Ghar Subsidy Lifecycle Stage
router.put('/customers/:id/subsidy', authenticateToken, authorizeRole(['admin']), validateBody(adminCustomerSubsidyUpdateSchema), async (req, res) => {
  try {
    const { stage, applicationNumber, notes, eligibleAmount, stageDates: inputDates } = req.body;
    const stageNum = Number(stage);
    if (!stageNum || stageNum < 1 || stageNum > 5) {
      return res.status(400).json({ message: 'Invalid stage number (must be between 1 and 5)' });
    }

    const customer = (await db.findOne('customers', { _id: req.params.id })) ||
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const currentDetails = customer.subsidyDetails || {};
    const stageDates = { ...(currentDetails.stageDates || {}), ...(inputDates || {}) };
    const todayStr = new Date().toISOString().split('T')[0];
    if (!stageDates[stageNum]) {
      stageDates[stageNum] = todayStr;
    }

    const parsedEligible = Number(eligibleAmount);

    const updatedSubsidy = {
      ...currentDetails,
      currentStage: stageNum,
      applicationNumber: applicationNumber !== undefined ? String(applicationNumber).trim() : (currentDetails.applicationNumber || `PMSGY-TN-2026-${(customer.customerId || '').replace(/[^a-zA-Z0-9]/g, '')}`),
      eligibleAmount: !isNaN(parsedEligible) && parsedEligible > 0 ? parsedEligible : currentDetails.eligibleAmount,
      stageDates,
      lastUpdated: todayStr,
      notes: notes !== undefined ? notes : (currentDetails.notes || '')
    };

    if (stageNum === 5) {
      updatedSubsidy.disbursedDate = stageDates[5] || todayStr;
    }

    await db.updateOne('customers', { _id: customer._id }, { subsidyDetails: updatedSubsidy });

    const stageLabels = {
      1: 'PM Surya Ghar Portal Application Submitted',
      2: 'TNEB Net-Meter Feasibility Approved',
      3: 'Solar Plant Installation & Commissioning Verified',
      4: 'Bi-Directional Net-Meter Inspection & Subsidy Claim',
      5: 'Subsidy Amount Disbursed'
    };
    if (customer.email && customer.email.includes('@')) {
      sendInstallationUpdateEmail({
        customer,
        project: {
          projectId: `SUB-${customer.customerId}`,
          customerId: customer.customerId,
          customerName: customer.fullName,
          capacityKw: customer.solarCapacity,
          siteAddress: customer.installationAddress || customer.address
        },
        stageTitle: stageLabels[stageNum] || `Solar Installation & Subsidy Stage ${stageNum}`,
        milestoneStatus: stageNum === 5 ? 'Completed' : 'In Progress',
        completionPct: Math.min(100, stageNum * 20),
        updateSummary: notes || `Updated installation/subsidy stage to Step ${stageNum}/5.`,
        updatedBy: req.user?.username || 'MRS SOLAR Operations'
      }).catch((e) => console.warn('[Email] Subsidy/Installation update note:', e?.message));
    }

    await db.create('audit_logs', {
      action: 'SUBSIDY_STAGE_UPDATE',
      category: 'SUBSIDY',
      details: `Updated PM Surya Ghar subsidy stage to ${stageNum} for ${customer.fullName} (${customer.customerId})`,
      customerId: customer.customerId,
      performedBy: req.user.username || 'admin',
      timestamp: new Date().toISOString()
    });

    trackBackendAnalytics({
      event: 'subsidy_milestone_updated',
      user: req.user,
      req,
      properties: {
        portal_section: 'owner_admin',
        subsidy_stage: stageNum
      }
    }).catch(() => {});

    res.json({
      success: true,
      message: 'PM Surya Ghar subsidy stage updated successfully',
      subsidyDetails: updatedSubsidy
    });
  } catch (error) {
    console.error('Update subsidy error:', error);
    res.status(500).json({ message: 'Error updating subsidy details' });
  }
});

// 4c. Secure Document Viewing with Signed Expiring Token (Zero Local Disk Storage)
router.get('/documents/view/:docId', async (req, res) => {
  try {
    const { docId } = req.params;
    const { expires, sig } = req.query;

    const tokenCheck = verifySignedExpiringToken(docId, expires, sig);
    if (!tokenCheck.valid) {
      return res.status(403).send(`
        <!DOCTYPE html>
        <html>
          <head><meta charset="utf-8"><title>MRS SOLAR - Link Expired</title></head>
          <body style="margin:0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #0f172a; color: #f8fafc; text-align: center;">
            <div style="background: #1e293b; padding: 2.5rem; border-radius: 1.25rem; border: 1px solid #334155; max-width: 460px; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);">
              <div style="font-size: 2.5rem; margin-bottom: 0.75rem;">🔒</div>
              <h2 style="color: #f87171; margin-bottom: 0.5rem; font-size: 1.25rem;">Access Denied / Expired Link</h2>
              <p style="color: #94a3b8; font-size: 0.875rem; line-height: 1.5;">${tokenCheck.reason}</p>
              <p style="color: #64748b; font-size: 0.75rem; margin-top: 1.5rem; border-top: 1px solid #334155; padding-top: 1rem;">MRS SOLAR — Bank-Grade Identity Document Protection</p>
            </div>
          </body>
        </html>
      `);
    }

    const doc = await getDocumentFromVault(docId);
    if (!doc) {
      return res.status(404).send('Document not found in vault.');
    }

    // Set secure delivery headers
    res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.fileName || 'document')}"`);
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    res.send(doc.buffer);
  } catch (err) {
    console.error('Document view error:', err);
    res.status(500).send('Error retrieving document');
  }
});

// 5. Edit Customer Details (Owner / Staff Portal)
router.put('/customers/:id', authenticateToken, authorizeRole(['admin']), upload.fields(documentFields), validateUploadedFiles({ preset: 'kycDocument', required: false }), validateBody(adminCustomerUpdateSchema), async (req, res) => {
  try {
    const rawData = req.body;
    const oldCustomer = (await db.findOne('customers', { _id: req.params.id })) || 
                        (await db.findOne('customers', { customerId: req.params.id }));

    if (!oldCustomer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    const files = req.files || {};
    const updatedDocs = { ...(oldCustomer.documents || {}) };
    for (const f of documentFields) {
      if (files[f.name] && files[f.name][0]) {
        updatedDocs[f.name] = await saveDocument(files[f.name][0], oldCustomer.customerId, f.name);
      }
    }

    const pin = rawData.pinCode || rawData.pincode || oldCustomer.pinCode || oldCustomer.pincode || '';

    // Strict guard: never allow unauthorized/unagreed mutation of agreed loan terms or >20% p.a. rate
    const tryingToChangeLoanTerms =
      (rawData.interestRate !== undefined && Number(rawData.interestRate) !== Number(oldCustomer.interestRate)) ||
      (rawData.loanAmount !== undefined && Number(rawData.loanAmount) !== Number(oldCustomer.loanAmount)) ||
      (rawData.emiDuration !== undefined && Number(rawData.emiDuration) !== Number(oldCustomer.emiDuration));

    if (tryingToChangeLoanTerms) {
      if (rawData.interestRate !== undefined && Number(rawData.interestRate) > MAX_ANNUAL_INTEREST_RATE) {
        return res.status(400).json({
          message: `Annual interest rate cannot exceed ${MAX_ANNUAL_INTEREST_RATE}% per annum.`
        });
      }
      const customerAgreed = rawData.customerAgreed === true || rawData.customerAgreed === 'true';
      if (!customerAgreed) {
        return res.status(400).json({
          message: 'Existing customer loan terms (interest rate, loan amount, tenure) cannot be modified without explicit customer agreement. Use the Loan Term Amendment workflow.'
        });
      }
    }

    const updatedCustomer = {
      ...oldCustomer,
      fullName: rawData.fullName ? rawData.fullName.trim() : oldCustomer.fullName,
      fatherName: rawData.fatherName !== undefined ? rawData.fatherName : oldCustomer.fatherName,
      motherName: rawData.motherName !== undefined ? rawData.motherName : oldCustomer.motherName,
      mobileNumber: rawData.mobileNumber ? rawData.mobileNumber.trim() : oldCustomer.mobileNumber,
      alternateNumber: rawData.alternateNumber !== undefined ? rawData.alternateNumber : oldCustomer.alternateNumber,
      email: rawData.email !== undefined ? rawData.email.trim().toLowerCase() : oldCustomer.email,
      address: rawData.address !== undefined ? rawData.address : oldCustomer.address,
      city: rawData.city !== undefined ? rawData.city : oldCustomer.city,
      district: rawData.district !== undefined ? rawData.district : oldCustomer.district,
      state: rawData.state !== undefined ? rawData.state : oldCustomer.state,
      pinCode: pin,
      pincode: pin,
      aadhaarNumber: rawData.aadhaarNumber !== undefined ? maskAadhaar(rawData.aadhaarNumber) : maskAadhaar(oldCustomer.aadhaarNumber),
      panNumber: rawData.panNumber !== undefined ? rawData.panNumber : oldCustomer.panNumber,
      occupation: rawData.occupation !== undefined ? rawData.occupation : oldCustomer.occupation,
      monthlyIncome: rawData.monthlyIncome !== undefined ? Number(rawData.monthlyIncome) : oldCustomer.monthlyIncome,
      bankDetails: {
        bankName: rawData.bankName !== undefined ? rawData.bankName : (oldCustomer.bankDetails ? oldCustomer.bankDetails.bankName : ''),
        accountNumber: rawData.accountNumber !== undefined ? rawData.accountNumber : (oldCustomer.bankDetails ? oldCustomer.bankDetails.accountNumber : ''),
        ifscCode: rawData.ifscCode !== undefined ? rawData.ifscCode : (oldCustomer.bankDetails ? oldCustomer.bankDetails.ifscCode : '')
      },
      nomineeDetails: rawData.nomineeDetails !== undefined ? rawData.nomineeDetails : oldCustomer.nomineeDetails,
      installationAddress: rawData.installationAddress !== undefined ? rawData.installationAddress : oldCustomer.installationAddress,
      tnebConsumerNumber: rawData.tnebConsumerNumber !== undefined ? String(rawData.tnebConsumerNumber).trim() : (oldCustomer.tnebConsumerNumber || ''),
      solarCapacity: rawData.solarCapacity !== undefined ? Number(rawData.solarCapacity) : oldCustomer.solarCapacity,
      solarBrand: rawData.solarBrand !== undefined ? rawData.solarBrand : oldCustomer.solarBrand,
      solarCost: rawData.solarCost !== undefined ? Number(rawData.solarCost) : oldCustomer.solarCost,
      installationDate: rawData.installationDate !== undefined ? rawData.installationDate : oldCustomer.installationDate,
      warrantyDetails: rawData.warrantyDetails !== undefined ? rawData.warrantyDetails : oldCustomer.warrantyDetails,
      latitude: rawData.latitude !== undefined ? (rawData.latitude ? Number(rawData.latitude) : null) : oldCustomer.latitude,
      longitude: rawData.longitude !== undefined ? (rawData.longitude ? Number(rawData.longitude) : null) : oldCustomer.longitude,
      remarks: rawData.remarks !== undefined ? rawData.remarks : oldCustomer.remarks,
      documents: updatedDocs,
      updatedAt: new Date().toISOString()
    };

    // Save customer
    const saved = await db.updateOne('customers', { _id: oldCustomer._id }, updatedCustomer);

    // Synchronize login credentials in users table if name or mobile changed
    if (updatedCustomer.fullName !== oldCustomer.fullName || updatedCustomer.mobileNumber !== oldCustomer.mobileNumber) {
      const userAccount = await db.findOne('users', { customerId: oldCustomer.customerId });
      if (userAccount) {
        const userUpdate = { username: updatedCustomer.fullName.trim() };
        if (updatedCustomer.mobileNumber !== oldCustomer.mobileNumber) {
          const salt = await bcrypt.genSalt(10);
          userUpdate.password = await bcrypt.hash(updatedCustomer.mobileNumber.trim(), salt);
        }
        await db.updateOne('users', { _id: userAccount._id }, userUpdate);
      }
    }

    invalidateDashboardCache();
    await logAdminAction(req.user.username, 'EDIT_CUSTOMER', oldCustomer.customerId, { edits: Object.keys(rawData) });

    res.json(saved || updatedCustomer);
  } catch (error) {
    console.error('Edit customer error:', error);
    res.status(500).json({ message: 'Error editing customer details' });
  }
});

// 5a. Solar Stats for Customer (Generation, Runtime, Consumption, Savings)
router.get('/customers/:id/solar-stats', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customer = (await db.findOne('customers', { _id: req.params.id })) || 
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const stats = calculateSolarStats(customer);
    res.json(stats);
  } catch (error) {
    console.error('Customer solar stats error:', error);
    res.status(500).json({ message: 'Error retrieving solar statistics' });
  }
});

// 5b. Log Daily Solar Generation & Runtime for Customer
router.post('/customers/:id/solar-log', authenticateToken, authorizeRole(['admin']), validateBody(solarLogEntrySchema), async (req, res) => {
  try {
    const customer = (await db.findOne('customers', { _id: req.params.id })) || 
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const { date, unitsGenerated, runtimeHours, unitsConsumed, gridExport, gridImport, notes } = req.body;
    const logDate = date || getFormattedDate();
    const unitsGen = Number(unitsGenerated) || 0;
    const runtime = Number(runtimeHours) || 0;
    const consumed = unitsConsumed !== undefined ? Number(unitsConsumed) : Math.round(unitsGen * 0.75 * 10) / 10;
    const exported = gridExport !== undefined && gridExport !== '' ? Number(gridExport) : Math.max(0, Math.round((unitsGen - consumed) * 10) / 10);
    const imported = gridImport !== undefined && gridImport !== '' ? Number(gridImport) : 0;

    const logs = Array.isArray(customer.solarLogs) ? [...customer.solarLogs] : [];
    const existingIndex = logs.findIndex(l => l.date === logDate);

    const logEntry = {
      date: logDate,
      unitsGenerated: unitsGen,
      runtimeHours: runtime,
      unitsConsumed: consumed,
      gridExport: exported,
      gridImport: imported,
      notes: notes || '',
      loggedAt: new Date().toISOString(),
      loggedBy: req.user.username
    };

    if (existingIndex >= 0) {
      logs[existingIndex] = { ...logs[existingIndex], ...logEntry };
    } else {
      logs.push(logEntry);
    }

    // Sort newest first
    logs.sort((a, b) => new Date(b.date) - new Date(a.date));

    await db.updateOne('customers', { _id: customer._id }, { solarLogs: logs });
    await logAdminAction(req.user.username, 'LOG_SOLAR_READING', customer.customerId, { date: logDate, units: unitsGen, runtime });

    const updatedCustomer = await db.findOne('customers', { _id: customer._id });
    const stats = calculateSolarStats(updatedCustomer);

    res.json({ success: true, message: 'Solar meter reading recorded successfully.', stats });
  } catch (error) {
    console.error('Solar log error:', error);
    res.status(500).json({ message: 'Error saving solar meter reading' });
  }
});

// 6a. Delete All Customer Records (Clear all customer records from app, web, and DB)
router.delete('/customers', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const allCustomers = await db.find('customers');
    const customerCount = allCustomers.length;

    // 1. Delete all customer records
    await db.deleteMany('customers', {});

    // 2. Delete all customer login user accounts (keep admin accounts intact)
    await db.deleteMany('users', { role: 'customer' });

    // 3. Delete all payment records linked to customers
    await db.deleteMany('payments', {});

    // 4. Delete all customer documents
    await db.deleteMany('customer_documents', {});

    // 5. Delete customer notifications
    const allNotifs = await db.find('notifications');
    for (const n of allNotifs) {
      if (n.customerId || n.role === 'customer') {
        await db.deleteOne('notifications', { _id: n._id });
      }
    }

    invalidateDashboardCache();
    await logAdminAction(req.user.username, 'CLEAR_ALL_CUSTOMERS', 'ALL', { count: customerCount });

    res.json({ 
      success: true, 
      message: `Successfully cleared all ${customerCount} customer record(s) and related data from the app and website.`,
      deletedCount: customerCount
    });
  } catch (error) {
    console.error('Clear all customers error:', error);
    res.status(500).json({ message: 'Error clearing customer records' });
  }
});

// 6. Delete Single Customer
router.delete('/customers/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customer = (await db.findOne('customers', { _id: req.params.id })) ||
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    // Delete customer
    await db.deleteOne('customers', { _id: customer._id });
    // Delete corresponding customer user
    await db.deleteOne('users', { customerId: customer.customerId });

    invalidateDashboardCache();
    await logAdminAction(req.user.username, 'DELETE_CUSTOMER', customer.customerId, { name: customer.fullName });

    res.json({ message: `Successfully deleted customer ${customer.fullName} and their records.` });
  } catch (error) {
    console.error('Delete customer error:', error);
    res.status(500).json({ message: 'Error deleting customer' });
  }
});

// 7. Update Payment (Mark EMI as Paid, record UTR & calculate late fee on-demand)
router.post('/payments/mark-paid', authenticateToken, authorizeRole(['admin']), validateBody(markEmiPaidSchema), async (req, res) => {
  const { customerId, emiNumber, paymentDate, remarks, email, utrNumber } = req.body;

  if (!customerId || !emiNumber) {
    return res.status(400).json({ message: 'Customer ID and EMI Number are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    // If admin provided or updated customer email, update customer record immediately
    let targetEmail = (customer.email || '').trim().toLowerCase();
    if (email && email.trim() && email.includes('@')) {
      const cleanEmail = email.trim().toLowerCase();
      if (cleanEmail !== targetEmail) {
        targetEmail = cleanEmail;
        customer.email = targetEmail;
        await db.updateOne('customers', { _id: customer._id }, { email: targetEmail });
      }
    }

    const scheduleIndex = customer.emiSchedule.findIndex(e => e.emiNumber === Number(emiNumber));
    if (scheduleIndex === -1) {
      return res.status(404).json({ message: `EMI #${emiNumber} not found in customer schedule` });
    }

    const emi = customer.emiSchedule[scheduleIndex];
    if (emi.status === 'Paid') {
      return res.status(400).json({ message: `EMI #${emiNumber} has already been marked as Paid` });
    }

    // Enforce sequential payment order (EMI #1 must be paid before EMI #2, etc.)
    const priorPending = customer.emiSchedule.find(e => e.emiNumber < Number(emiNumber) && e.status !== 'Paid');
    if (priorPending) {
      return res.status(400).json({ 
        message: `Payments must be verified in order! Please verify EMI #${priorPending.emiNumber} before paying EMI #${emiNumber}.` 
      });
    }

    // Calculate late fee and total paid amount accurately on demand
    const paidDate = paymentDate ? new Date(paymentDate) : new Date();
    const recalculated = recalculateCustomerEmiStatus(customer, paidDate);
    const emiAtPaidDate = recalculated.emiSchedule[scheduleIndex];
    const lateFee = Number(emiAtPaidDate?.lateFee || 0);
    const baseEmi = Number(emi.emiAmount || 0);
    const totalPaidAmount = Math.round((baseEmi + lateFee) * 100) / 100;
    const finalUtr = utrNumber ? String(utrNumber).trim().toUpperCase() : (customer.submittedUtr ? String(customer.submittedUtr).trim().toUpperCase() : '');

    if (finalUtr) {
      const dupCheck = await isDuplicateUtr(finalUtr, customerId, Number(emiNumber));
      if (dupCheck.duplicate) {
        return res.status(409).json({
          message: `Duplicate UTR blocked: UTR / Reference ${finalUtr} is already used on ${dupCheck.customerId} (EMI #${dupCheck.emiNumber || '?'}).`
        });
      }
    }

    // Check if customer has an approved referral discount available
    const referralDiscountAvailable = Number(customer.referralDiscountAvailable) || 0;
    let referralDiscountApplied = 0;
    let netPaidByCustomer = totalPaidAmount;

    if (referralDiscountAvailable > 0) {
      referralDiscountApplied = Math.min(referralDiscountAvailable, totalPaidAmount);
      netPaidByCustomer = Math.max(0, totalPaidAmount - referralDiscountApplied);
      customer.referralDiscountAvailable = Math.max(0, referralDiscountAvailable - referralDiscountApplied);

      // Also mark approved referrals as applied to this EMI
      try {
        const allRefs = (await db.find('referrals')) || [];
        const unappliedRefs = allRefs.filter(r => r.referrerCustomerId === customer.customerId && r.status === 'approved' && !r.appliedToEmi);
        let remDisc = referralDiscountApplied;
        for (const ref of unappliedRefs) {
          if (remDisc <= 0) break;
          const refReward = Number(ref.rewardAmount) || 0;
          await db.updateOne('referrals', { _id: ref._id }, {
            appliedToEmi: true,
            appliedEmiNumber: Number(emiNumber),
            appliedDate: paidDate.toISOString()
          });
          remDisc -= refReward;
        }
      } catch (refErr) {
        console.warn('Could not update referrals appliedToEmi flag:', refErr.message);
      }
    }

    // Mark paid in schedule
    customer.emiSchedule[scheduleIndex].status = 'Paid';
    customer.emiSchedule[scheduleIndex].paidAmount = totalPaidAmount;
    customer.emiSchedule[scheduleIndex].referralDiscountApplied = referralDiscountApplied;
    customer.emiSchedule[scheduleIndex].netPaidByCustomer = netPaidByCustomer;
    customer.emiSchedule[scheduleIndex].paidDate = paidDate.toISOString().split('T')[0];
    customer.emiSchedule[scheduleIndex].lateFee = lateFee;
    customer.emiSchedule[scheduleIndex].totalOutstanding = 0;
    customer.emiSchedule[scheduleIndex].utrNumber = finalUtr;
    customer.emiSchedule[scheduleIndex].remarks = remarks || (referralDiscountApplied > 0 
      ? `Paid remaining ₹${netPaidByCustomer.toLocaleString('en-IN')} (₹${referralDiscountApplied.toLocaleString('en-IN')} Referral Discount applied)` 
      : (finalUtr ? `Paid via UPI (UTR: ${finalUtr})` : 'Marked paid by admin'));

    // Clear requestingEmi and submittedUtr if matching this EMI
    if (customer.requestingEmi === Number(emiNumber)) {
      delete customer.requestingEmi;
      delete customer.submittedUtr;
      delete customer.submittedUtrAt;
      customer.utrStatus = 'Verified';
      customer.verifiedBy = req.user.username;
      customer.verifiedAt = new Date().toISOString();
    }

    // Recalculate customer loan levels
    const updatedCustomer = recalculateCustomerEmiStatus(customer, new Date());
    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);

    // Generate a printable Payment Receipt Record
    const receiptId = `REC-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord = await db.create('payments', {
      receiptId,
      customerId,
      customerName: customer.fullName,
      emiNumber: Number(emiNumber),
      paymentDate: paidDate.toISOString().split('T')[0],
      paidAmount: totalPaidAmount,
      baseEmiAmount: baseEmi,
      referralDiscountApplied,
      netPaidByCustomer,
      interestPaid: Number(emi.interestPaid || 0),
      principalPaid: Number(emi.principalPaid || 0),
      lateFeePaid: lateFee,
      daysLate: Number(emiAtPaidDate?.daysLate || 0),
      utrNumber: finalUtr,
      status: 'Paid',
      remarks: remarks || (finalUtr ? `Paid via UPI (UTR: ${finalUtr})` : 'Standard payment')
    });

    invalidateDashboardCache();

    // Create log
    await logAdminAction(req.user.username, 'MARK_EMI_PAID', customerId, {
      emiNumber,
      paidAmount: totalPaidAmount,
      receiptId,
      utrNumber: finalUtr
    });

    // Create notifications
    await db.create('notifications', {
      customerId,
      role: 'customer',
      title: 'Payment Confirmation',
      message: `Your payment of ₹${paymentRecord.paidAmount.toLocaleString('en-IN')} for EMI #${emiNumber} has been confirmed. Receipt ID: ${receiptId}.${finalUtr ? ` (UTR: ${finalUtr})` : ''}`,
      type: 'Payment_Received_Cust',
      read: false
    });

    await db.create('notifications', {
      role: 'admin',
      customerId,
      title: 'Payment Received',
      message: `Payment of ₹${paymentRecord.paidAmount.toLocaleString('en-IN')} confirmed from ${customer.fullName} for EMI #${emiNumber}.${finalUtr ? ` UTR: ${finalUtr}` : ''}`,
      type: 'Payment_Received_Admin',
      read: false
    });

    // Send receipt email reliably in background to customer's Gmail
    if (targetEmail && targetEmail.includes('@')) {
      sendReceiptEmail(paymentRecord, { ...customer, email: targetEmail }, targetEmail)
        .then(result => {
          if (result && result.success) {
            console.log(`[Email] Receipt sent to ${targetEmail} for EMI #${emiNumber}: ${result.messageId}`);
          } else {
            console.warn(`[Email] Receipt delivery issue for ${targetEmail}:`, result?.error || result?.reason);
          }
        })
        .catch(err => {
          console.warn('[Email] Background delivery error:', err.message);
        });
    }

    res.json({ 
      message: `EMI #${emiNumber} marked as Paid successfully!${targetEmail ? ` Receipt sent to ${targetEmail}.` : ' (No customer email found)'}`, 
      payment: paymentRecord,
      recipientEmail: targetEmail
    });
  } catch (error) {
    console.error('Mark payment paid error:', error);
    res.status(500).json({ message: 'Error marking payment as paid' });
  }
});

// 7b. Send / Resend Receipt via Email
router.post('/payments/send-receipt-email', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  const { customerId, emiNumber, email } = req.body;
  if (!customerId || !emiNumber) {
    return res.status(400).json({ message: 'Customer ID and EMI Number are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const allPayments = await db.find('payments');
    let payment = allPayments.find(p => p.customerId === customerId && Number(p.emiNumber) === Number(emiNumber));
    
    // If not in payments collection, build from emiSchedule
    if (!payment && customer.emiSchedule) {
      const emi = customer.emiSchedule.find(e => Number(e.emiNumber) === Number(emiNumber));
      if (emi && emi.status === 'Paid') {
        payment = {
          receiptId: `REC-${Date.now().toString().slice(-6)}`,
          customerId,
          customerName: customer.fullName,
          emiNumber: Number(emiNumber),
          paymentDate: emi.paidDate || new Date().toISOString().split('T')[0],
          paidAmount: emi.paidAmount || (emi.emiAmount + (emi.lateFee || 0)),
          baseEmiAmount: emi.emiAmount,
          interestPaid: emi.interestPaid,
          principalPaid: emi.principalPaid,
          lateFeePaid: emi.lateFee || 0,
          remarks: emi.remarks || 'Standard payment'
        };
      }
    }

    if (!payment) {
      return res.status(404).json({ message: `No paid payment record found for EMI #${emiNumber}` });
    }

    // Ensure payment amounts are positive valid numbers
    const emiInSchedule = customer.emiSchedule?.find(e => Number(e.emiNumber) === Number(emiNumber));
    const baseAmount = Number(payment.baseEmiAmount || emiInSchedule?.emiAmount || 0);
    const lateFee = Number(payment.lateFeePaid || emiInSchedule?.lateFee || 0);
    let validPaidAmount = Number(payment.paidAmount);
    if (!validPaidAmount || isNaN(validPaidAmount) || validPaidAmount <= 0) {
      validPaidAmount = Math.round((baseAmount + lateFee) * 100) / 100;
    }
    payment.paidAmount = validPaidAmount;
    payment.baseEmiAmount = baseAmount;
    payment.lateFeePaid = lateFee;
    if (emiInSchedule) {
      payment.interestPaid = Number(emiInSchedule.interestPaid || payment.interestPaid || 0);
      payment.principalPaid = Number(emiInSchedule.principalPaid || payment.principalPaid || 0);
    }

    const recipient = email || customer.email;
    if (!recipient) {
      return res.status(400).json({ message: 'No email address found for this customer. Please enter an email address.' });
    }

    const result = await sendReceiptEmail(payment, customer, recipient);
    if (result.success) {
      await logAdminAction(req.user.username, 'SEND_RECEIPT_EMAIL', customerId, { emiNumber, recipient });
      res.json({ message: `Receipt successfully sent to ${recipient}!` });
    } else {
      res.status(500).json({ message: `Failed to send email: ${result.error || result.reason}` });
    }
  } catch (error) {
    console.error('Send receipt email error:', error);
    res.status(500).json({ message: 'Error sending receipt email' });
  }
});

// 7c. Partial Payment on EMI (Integer Paise Precision)
router.post('/payments/partial-payment', authenticateToken, authorizeRole(['admin']), validateBody(partialPaymentSchema), async (req, res) => {
  const { customerId, emiNumber, amount, paymentDate, remarks } = req.body;
  if (!customerId || !emiNumber || !amount || Number(amount) <= 0) {
    return res.status(400).json({ message: 'Customer ID, EMI Number, and a positive amount are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const paidDate = paymentDate ? new Date(paymentDate) : new Date();
    const { updatedCustomer, paymentSummary } = processPartialEmiPayment(
      customer,
      Number(emiNumber),
      Number(amount),
      paidDate,
      remarks
    );

    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);

    const receiptId = `REC-PART-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord = await db.create('payments', {
      receiptId,
      customerId,
      customerName: customer.fullName,
      emiNumber: Number(emiNumber),
      paymentDate: paidDate.toISOString().split('T')[0],
      paidAmount: Number(amount),
      isPartialPayment: true,
      isFullySettled: paymentSummary.isFullySettled,
      remainingUnpaidOnEmi: paymentSummary.remainingUnpaidRupees,
      status: paymentSummary.isFullySettled ? 'Paid' : 'Partially Paid',
      remarks: remarks || `Partial payment of ₹${amount}`
    });

    await logAdminAction(req.user.username, 'PARTIAL_EMI_PAYMENT', customerId, {
      emiNumber,
      amount,
      receiptId,
      isFullySettled: paymentSummary.isFullySettled
    });

    await db.create('notifications', {
      customerId,
      role: 'customer',
      title: paymentSummary.isFullySettled ? 'EMI Fully Settled' : 'Partial Payment Received',
      message: `Received ₹${Number(amount).toLocaleString('en-IN')} for EMI #${emiNumber}. Receipt: ${receiptId}.${paymentSummary.isFullySettled ? ' EMI is now fully paid.' : ` Remaining on this EMI: ₹${paymentSummary.remainingUnpaidRupees.toLocaleString('en-IN')}.`}`,
      type: 'Payment_Received_Cust',
      read: false
    });

    if (customer.email && customer.email.includes('@')) {
      sendReceiptEmail(paymentRecord, customer, customer.email).catch((e) =>
        console.warn('[Email] Partial payment receipt note:', e?.message)
      );
    }

    invalidateDashboardCache();
    res.json({
      message: paymentSummary.isFullySettled ? `EMI #${emiNumber} fully paid!` : `Partial payment of ₹${amount} recorded for EMI #${emiNumber}.`,
      payment: paymentRecord,
      summary: paymentSummary,
      customer: updatedCustomer
    });
  } catch (error) {
    console.error('Partial payment error:', error);
    res.status(400).json({ message: error.message || 'Error processing partial payment' });
  }
});

// 7d. Early Closure Payoff Quote
router.get('/loans/payoff-quote/:customerId', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customer = await db.findOne('customers', { customerId: req.params.customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const asOfDate = req.query.date ? new Date(req.query.date) : new Date();
    const quote = calculateEarlyClosurePayoff(customer, asOfDate);

    res.json({
      customerId: customer.customerId,
      fullName: customer.fullName,
      quoteDate: asOfDate.toISOString().split('T')[0],
      ...quote
    });
  } catch (error) {
    console.error('Payoff quote error:', error);
    res.status(500).json({ message: 'Error calculating early closure quote' });
  }
});

// 7e. Early Closure / Foreclosure Settlement
router.post('/loans/early-closure', authenticateToken, authorizeRole(['admin']), validateBody(earlyClosureSchema), async (req, res) => {
  const { customerId, amountPaid, paymentDate, remarks } = req.body;
  if (!customerId || !amountPaid || Number(amountPaid) <= 0) {
    return res.status(400).json({ message: 'Customer ID and valid payoff amount are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const payDate = paymentDate ? new Date(paymentDate) : new Date();
    const { updatedCustomer, closureSummary } = processEarlyClosure(
      customer,
      Number(amountPaid),
      payDate,
      remarks
    );

    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);

    const receiptId = `REC-CLOSE-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord = await db.create('payments', {
      receiptId,
      customerId,
      customerName: customer.fullName,
      paymentDate: payDate.toISOString().split('T')[0],
      paidAmount: Number(amountPaid),
      isEarlyClosure: true,
      status: 'Paid',
      remarks: remarks || 'Full early closure / foreclosure settlement'
    });

    await logAdminAction(req.user.username, 'EARLY_CLOSURE_SETTLEMENT', customerId, {
      amountPaid,
      receiptId,
      unearnedInterestSaved: closureSummary.unearnedInterestSaved
    });

    await db.create('notifications', {
      customerId,
      role: 'customer',
      title: 'Congratulations! Loan Closed Early',
      message: `Your solar loan has been fully foreclosed and settled early with payment of ₹${Number(amountPaid).toLocaleString('en-IN')}. Thank you!`,
      type: 'Loan_Completed_Cust',
      read: false
    });

    if (customer.email && customer.email.includes('@')) {
      sendReceiptEmail({ ...paymentRecord, emiNumber: 'FINAL-SETTLEMENT' }, customer, customer.email).catch((e) =>
        console.warn('[Email] Early closure receipt note:', e?.message)
      );
    }

    invalidateDashboardCache();
    res.json({
      message: 'Loan successfully foreclosed and settled early!',
      payment: paymentRecord,
      closureSummary,
      customer: updatedCustomer
    });
  } catch (error) {
    console.error('Early closure error:', error);
    res.status(400).json({ message: error.message || 'Error processing early closure' });
  }
});

// 7f. Part-Prepayment towards Principal (Tenure / EMI reduction)
router.post('/loans/part-prepayment', authenticateToken, authorizeRole(['admin']), validateBody(partPrepaymentSchema), async (req, res) => {
  const { customerId, amount, strategy, paymentDate, remarks } = req.body;
  if (!customerId || !amount || Number(amount) <= 0) {
    return res.status(400).json({ message: 'Customer ID and a positive prepayment amount are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const payDate = paymentDate ? new Date(paymentDate) : new Date();
    const { updatedCustomer, prepaymentSummary } = applyPartPrepayment(
      customer,
      Number(amount),
      {
        strategy: strategy || 'REDUCE_TENURE',
        paymentDate: payDate,
        remarks
      }
    );

    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);

    const receiptId = `REC-PREPAY-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const paymentRecord = await db.create('payments', {
      receiptId,
      customerId,
      customerName: customer.fullName,
      paymentDate: payDate.toISOString().split('T')[0],
      paidAmount: Number(amount),
      isPartPrepayment: true,
      strategy: prepaymentSummary.strategy,
      status: 'Paid',
      remarks: remarks || `Part-prepayment towards principal (${prepaymentSummary.strategy})`
    });

    await logAdminAction(req.user.username, 'PART_PREPAYMENT', customerId, {
      amount,
      receiptId,
      strategy: prepaymentSummary.strategy,
      newRemainingTenureMonths: prepaymentSummary.newRemainingTenureMonths
    });

    await db.create('notifications', {
      customerId,
      role: 'customer',
      title: 'Principal Prepayment Applied',
      message: `Your part-prepayment of ₹${Number(amount).toLocaleString('en-IN')} has been applied to reduce loan principal. Strategy: ${prepaymentSummary.strategy === 'REDUCE_TENURE' ? 'Reduced Tenure' : 'Reduced EMI'}.`,
      type: 'Payment_Received_Cust',
      read: false
    });

    if (customer.email && customer.email.includes('@')) {
      sendReceiptEmail({ ...paymentRecord, emiNumber: 'PRINCIPAL-PREPAY' }, customer, customer.email).catch((e) =>
        console.warn('[Email] Part-prepayment receipt note:', e?.message)
      );
    }

    invalidateDashboardCache();
    res.json({
      message: `Part-prepayment of ₹${amount} applied successfully!`,
      payment: paymentRecord,
      summary: prepaymentSummary,
      customer: updatedCustomer
    });
  } catch (error) {
    console.error('Part-prepayment error:', error);
    res.status(400).json({ message: error.message || 'Error processing part-prepayment' });
  }
});

// 8. Delete / Undo a Payment (Reverse Paid → Pending)
router.delete('/payments/delete-payment', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  const { customerId, emiNumber } = req.body;

  if (!customerId || !emiNumber) {
    return res.status(400).json({ message: 'Customer ID and EMI Number are required' });
  }

  try {
    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const scheduleIndex = customer.emiSchedule.findIndex(e => e.emiNumber === Number(emiNumber));
    if (scheduleIndex === -1) {
      return res.status(404).json({ message: `EMI #${emiNumber} not found in schedule` });
    }

    const emi = customer.emiSchedule[scheduleIndex];
    if (emi.status !== 'Paid') {
      return res.status(400).json({ message: `EMI #${emiNumber} is not marked as Paid — nothing to delete` });
    }

    // Enforce reverse-sequential deletion order (only the latest paid installment can be deleted from last onwards)
    const laterPaidEmi = customer.emiSchedule.find(
      e => e.emiNumber > Number(emiNumber) && e.status === 'Paid'
    );
    if (laterPaidEmi) {
      return res.status(400).json({
        message: `Sequential Protection: Cannot delete EMI #${emiNumber} because later installment EMI #${laterPaidEmi.emiNumber} is already marked as Paid. Please delete EMI #${laterPaidEmi.emiNumber} first.`
      });
    }

    // Reset EMI back to Pending
    customer.emiSchedule[scheduleIndex].status = 'Pending';
    customer.emiSchedule[scheduleIndex].paidAmount = 0;
    customer.emiSchedule[scheduleIndex].paidDate = null;
    customer.emiSchedule[scheduleIndex].lateFee = 0;
    customer.emiSchedule[scheduleIndex].remarks = '';

    // Clear requestingEmi if it matches this EMI
    if (customer.requestingEmi === Number(emiNumber)) {
      customer.requestingEmi = null;
    }

    // Recalculate customer status
    const updatedCustomer = recalculateCustomerEmiStatus(customer, new Date());
    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);

    // Remove the payment record from payments collection
    const allPayments = await db.find('payments');
    const matchingPayment = allPayments.find(p => p.customerId === customerId && p.emiNumber === Number(emiNumber));
    if (matchingPayment) {
      await db.deleteOne('payments', { _id: matchingPayment._id });
    }

    invalidateDashboardCache();

    await logAdminAction(req.user.username, 'DELETE_EMI_PAYMENT', customerId, {
      emiNumber,
      note: 'EMI payment reversed to Pending by admin'
    });

    // Notify the customer that admin removed the payment (they need to re-pay)
    await db.create('notifications', {
      customerId,
      role: 'customer',
      title: 'Payment Record Removed',
      message: `Admin has reversed EMI #${emiNumber} payment record. The installment is now marked as Pending. Please contact MRS Associates if you have already paid.`,
      type: 'Payment_Removed',
      read: false
    });

    res.json({ message: `EMI #${emiNumber} payment successfully deleted. Status reset to Pending.` });
  } catch (error) {
    console.error('Delete payment error:', error);
    res.status(500).json({ message: 'Error deleting payment record' });
  }
});

// 8b. Bank Statement CSV Reconciler (Match by Amount + UTR or Narration)
router.post('/reconcile-bank-csv', authenticateToken, authorizeRole(['admin']), upload.single('csvFile'), validateUploadedFiles({ preset: 'csvStatement', required: true, requiredMessage: 'Please upload a bank statement CSV file.' }), validateBody(reconcileCsvBodySchema), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ message: 'Please upload a bank statement CSV file.' });
    }

    const autoApply = req.body.autoApply === 'true' || req.body.autoApply === true;
    const csvContent = req.file.buffer.toString('utf-8');
    const lines = csvContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

    if (lines.length < 2) {
      return res.status(400).json({ message: 'CSV file is empty or missing data lines.' });
    }

    // Robust CSV parser supporting quotes and commas
    const parseCsvLine = (line) => {
      const result = [];
      let current = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
          inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
          result.push(current.trim());
          current = '';
        } else {
          current += char;
        }
      }
      result.push(current.trim());
      return result;
    };

    // Find header line (supporting preface headers in Indian bank statements)
    let headerIdx = -1;
    let headers = [];
    for (let i = 0; i < Math.min(10, lines.length); i++) {
      const cols = parseCsvLine(lines[i]).map(c => c.toLowerCase().replace(/[^a-z0-9]/g, ''));
      if (cols.some(c => c.includes('date')) && 
         (cols.some(c => c.includes('narration') || c.includes('desc') || c.includes('particular')) ||
          cols.some(c => c.includes('credit') || c.includes('amount') || c.includes('deposit')))) {
        headerIdx = i;
        headers = parseCsvLine(lines[i]);
        break;
      }
    }

    if (headerIdx === -1) {
      headerIdx = 0;
      headers = parseCsvLine(lines[0]);
    }

    const headerLower = headers.map(h => h.toLowerCase());
    const dateIdx = headerLower.findIndex(h => h.includes('date'));
    const descIdx = headerLower.findIndex(h => h.includes('narration') || h.includes('desc') || h.includes('particular') || h.includes('remark') || h.includes('details'));
    const refIdx = headerLower.findIndex(h => h.includes('ref') || h.includes('utr') || h.includes('chq') || h.includes('cheque') || h.includes('txn'));
    let creditIdx = headerLower.findIndex(h => h.includes('credit') || h.includes('deposit') || h.includes('cr'));
    if (creditIdx === -1) {
      creditIdx = headerLower.findIndex(h => h.includes('amount'));
    }

    const rawRows = lines.slice(headerIdx + 1);
    const customers = await db.find('customers');
    const matched = [];
    const unmatched = [];

    const extractUtr = (str) => {
      if (!str) return '';
      const match = str.match(/\b\d{12}\b/);
      return match ? match[0] : '';
    };

    const parseAmount = (val) => {
      if (!val) return 0;
      const clean = String(val).replace(/[^0-9.-]/g, '');
      const num = parseFloat(clean);
      return isNaN(num) ? 0 : Math.round(num * 100) / 100;
    };

    for (let rIdx = 0; rIdx < rawRows.length; rIdx++) {
      const row = parseCsvLine(rawRows[rIdx]);
      if (row.length === 0 || row.every(c => !c)) continue;

      const dateVal = dateIdx !== -1 ? row[dateIdx] : '';
      const narrationVal = descIdx !== -1 ? row[descIdx] : '';
      const rawRefVal = refIdx !== -1 ? row[refIdx] : '';
      const creditVal = creditIdx !== -1 ? row[creditIdx] : '';
      const amount = parseAmount(creditVal);

      // Only evaluate inward credits
      if (amount <= 0) continue;

      const utr = extractUtr(rawRefVal) || extractUtr(narrationVal) || rawRefVal.replace(/[^0-9a-zA-Z]/g, '');

      let matchedCustomer = null;
      let matchedEmi = null;
      let matchReason = '';

      for (const cust of customers) {
        if (!cust.emiSchedule || cust.loanStatus === 'Completed') continue;

        const pendingEmis = cust.emiSchedule.filter(e => e.status !== 'Paid');
        if (pendingEmis.length === 0) continue;

        // 1. Customer submitted matching UTR
        if (utr && cust.submittedUtr && cust.submittedUtr === utr) {
          const emiToMatch = cust.emiSchedule.find(e => e.emiNumber === cust.requestingEmi && e.status !== 'Paid') || pendingEmis[0];
          matchedCustomer = cust;
          matchedEmi = emiToMatch;
          matchReason = `Customer submitted UTR match (${utr})`;
          break;
        }

        // 2. Narration matches Customer ID or Mobile + Amount matches EMI
        const narrationClean = narrationVal.toLowerCase();
        const matchesMobile = cust.mobileNumber && narrationClean.includes(cust.mobileNumber.toLowerCase());
        const matchesId = cust.customerId && narrationClean.includes(cust.customerId.toLowerCase());
        const matchesName = cust.fullName && cust.fullName.length > 3 && narrationClean.includes(cust.fullName.toLowerCase());

        const amountMatchEmi = pendingEmis.find(e => {
          const expected = Number(e.emiAmount) + Number(e.lateFee || 0);
          return Math.abs(expected - amount) <= 5 || Math.abs(Number(e.emiAmount) - amount) <= 5;
        });

        if (amountMatchEmi && (matchesMobile || matchesId || matchesName)) {
          matchedCustomer = cust;
          matchedEmi = amountMatchEmi;
          matchReason = `Amount (₹${amount}) + Identifier in narration (${matchesId ? cust.customerId : (matchesMobile ? cust.mobileNumber : cust.fullName)})`;
          break;
        }

        // 3. Exact 12-digit UTR with pending EMI amount
        if (utr && utr.length >= 10 && amountMatchEmi && cust.requestingEmi === amountMatchEmi.emiNumber) {
          matchedCustomer = cust;
          matchedEmi = amountMatchEmi;
          matchReason = `Exact UTR (${utr}) and EMI #${amountMatchEmi.emiNumber} amount match`;
          break;
        }
      }

      const txItem = {
        row: rIdx + 1,
        date: dateVal,
        narration: narrationVal,
        amount,
        utr: utr || rawRefVal || 'N/A'
      };

      if (matchedCustomer && matchedEmi) {
        matched.push({
          ...txItem,
          customerId: matchedCustomer.customerId,
          customerName: matchedCustomer.fullName,
          customerRecordId: matchedCustomer._id,
          emiNumber: matchedEmi.emiNumber,
          expectedAmount: matchedEmi.emiAmount,
          matchReason,
          status: 'Matched'
        });

        if (autoApply) {
          const paidDate = dateVal ? new Date(dateVal) : new Date();
          const validPaidDate = isNaN(paidDate.getTime()) ? new Date() : paidDate;
          
          const schedIdx = matchedCustomer.emiSchedule.findIndex(e => e.emiNumber === matchedEmi.emiNumber);
          if (schedIdx !== -1 && matchedCustomer.emiSchedule[schedIdx].status !== 'Paid') {
            matchedCustomer.emiSchedule[schedIdx].status = 'Paid';
            matchedCustomer.emiSchedule[schedIdx].paidAmount = amount;
            matchedCustomer.emiSchedule[schedIdx].paidDate = validPaidDate.toISOString().split('T')[0];
            matchedCustomer.emiSchedule[schedIdx].utrNumber = utr || '';
            matchedCustomer.emiSchedule[schedIdx].remarks = `Reconciled via Bank CSV (${utr || 'Auto'})`;
            
            delete matchedCustomer.requestingEmi;
            delete matchedCustomer.submittedUtr;
            delete matchedCustomer.submittedUtrAt;

            const recalculated = recalculateCustomerEmiStatus(matchedCustomer, new Date());
            await db.updateOne('customers', { _id: matchedCustomer._id }, recalculated);

            const receiptId = `REC-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
            await db.create('payments', {
              receiptId,
              customerId: matchedCustomer.customerId,
              customerName: matchedCustomer.fullName,
              emiNumber: matchedEmi.emiNumber,
              paymentDate: validPaidDate.toISOString().split('T')[0],
              paidAmount: amount,
              baseEmiAmount: matchedEmi.emiAmount,
              interestPaid: matchedEmi.interestPaid || 0,
              principalPaid: matchedEmi.principalPaid || 0,
              lateFeePaid: matchedEmi.lateFee || 0,
              utrNumber: utr || '',
              status: 'Paid',
              remarks: `Reconciled via Bank CSV Statement (${utr || 'Matched'})`
            });

            await db.create('notifications', {
              customerId: matchedCustomer.customerId,
              role: 'customer',
              title: 'Payment Reconciled & Approved',
              message: `Your payment of ₹${amount.toLocaleString('en-IN')} for EMI #${matchedEmi.emiNumber} has been verified via Bank statement. Receipt: ${receiptId}.`,
              type: 'Payment_Received_Cust',
              read: false
            });
          }
        }
      } else {
        unmatched.push({
          ...txItem,
          reason: 'No matching pending EMI or customer found for this amount/narration.'
        });
      }
    }

    if (autoApply && matched.length > 0) {
      invalidateDashboardCache();
      await logAdminAction(req.user.username, 'BANK_CSV_RECONCILIATION', 'ALL', {
        matchedCount: matched.length,
        unmatchedCount: unmatched.length
      });
    }

    res.json({
      success: true,
      totalProcessed: matched.length + unmatched.length,
      matchedCount: matched.length,
      unmatchedCount: unmatched.length,
      autoApplied: autoApply,
      matched,
      unmatched
    });
  } catch (error) {
    console.error('Bank CSV reconcile error:', error);
    res.status(500).json({ message: 'Error processing bank CSV reconciliation: ' + error.message });
  }
});

// 9. Trigger Scheduler manually (For admin convenience/testing)
router.post('/trigger-scheduler', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const force = Boolean(req.body?.force);
    const result = await runDailyInterestAndPenaltyCheck(new Date(), {
      force,
      triggeredBy: `manual-admin:${req.user.username}`
    });
    await logAdminAction(req.user.username, 'TRIGGER_SCHEDULER', 'SYSTEM', result);
    res.json({ message: 'Daily calculation run completed successfully', details: result });
  } catch (error) {
    console.error('Scheduler trigger error:', error);
    res.status(500).json({ message: 'Failed to run daily checks' });
  }
});

// 9b. Midnight Audit Runs Ledger
router.get('/audit-runs', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const runs = await db.find('audit_runs');
    runs.sort((a, b) => new Date(b.startedAt || b.createdAt || 0) - new Date(a.startedAt || a.createdAt || 0));
    res.json(runs.slice(0, 30));
  } catch (error) {
    console.error('Audit runs fetch error:', error);
    res.status(500).json({ message: 'Error loading audit runs' });
  }
});

// 9. Audit Logs
router.get('/audit-logs', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const logs = await db.find('audit_logs');
    // Sort in reverse chronological order
    logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    res.json(logs);
  } catch (error) {
    console.error('Audit logs fetch error:', error);
    res.status(500).json({ message: 'Error loading audit logs' });
  }
});

// 9a. Clear All Audit Logs
router.delete('/audit-logs', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const result = await db.deleteMany('audit_logs', {});
    res.json({ 
      message: 'All audit logs cleared successfully',
      deletedCount: result.deletedCount || 0
    });
  } catch (error) {
    console.error('Audit logs clear error:', error);
    res.status(500).json({ message: 'Error clearing audit logs' });
  }
});

// 9b. Email Settings, Active Provider Selection, Delivery Logs & Diagnostics
router.get('/email-settings', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const config = await getEmailConfig();
    const isRender = process.env.RENDER === 'true' || !!process.env.RENDER_SERVICE_ID || !!process.env.RENDER_EXTERNAL_URL;

    res.json({
      selectedProvider: config.selectedProvider,
      availableProviders: VALID_EMAIL_PROVIDERS,
      fallbackEnabled: config.fallbackEnabled,
      activeMethod: config.activeMethod,
      relayUrl: config.relayUrl,
      brevoApiKeyMasked: config.brevoApiKey ? `${config.brevoApiKey.slice(0, 8)}...${config.brevoApiKey.slice(-4)}` : '',
      resendApiKeyMasked: config.resendApiKey ? `${config.resendApiKey.slice(0, 8)}...${config.resendApiKey.slice(-4)}` : '',
      resendFromEmail: config.resendFromEmail,
      resendWebhookSecretConfigured: config.resendWebhookSecretConfigured,
      senderEmail: config.senderEmail,
      isRender
    });
  } catch (err) {
    console.error('Fetch email settings error:', err);
    res.status(500).json({ message: 'Failed to fetch email settings' });
  }
});

router.post('/email-settings', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const {
      provider,
      fallbackEnabled,
      relayUrl,
      brevoApiKey,
      resendApiKey,
      resendFromEmail,
      clearBrevoKey,
      clearResendKey,
      senderEmail
    } = req.body;
    let existing = await db.findOne('settings', { key: 'email' });

    const cleanProvider =
      typeof provider === 'string' && VALID_EMAIL_PROVIDERS.includes(provider.trim().toLowerCase())
        ? provider.trim().toLowerCase()
        : (existing?.provider || '');

    const resolvedBrevo = clearBrevoKey
      ? ''
      : (typeof brevoApiKey === 'string' && brevoApiKey.trim() ? brevoApiKey.trim() : (existing?.brevoApiKey || ''));

    const resolvedResend = clearResendKey
      ? ''
      : (typeof resendApiKey === 'string' && resendApiKey.trim() ? resendApiKey.trim() : (existing?.resendApiKey || ''));

    const updatedData = {
      key: 'email',
      provider: cleanProvider,
      fallbackEnabled: typeof fallbackEnabled === 'boolean' ? fallbackEnabled : (existing?.fallbackEnabled ?? true),
      relayUrl: typeof relayUrl === 'string' ? relayUrl.trim() : (existing?.relayUrl || ''),
      brevoApiKey: resolvedBrevo,
      resendApiKey: resolvedResend,
      resendFromEmail: typeof resendFromEmail === 'string' ? resendFromEmail.trim() : (existing?.resendFromEmail || ''),
      senderEmail: typeof senderEmail === 'string' && senderEmail.trim() ? senderEmail.trim() : (existing?.senderEmail || 'mrsassociates19@gmail.com')
    };

    if (existing) {
      await db.updateOne('settings', { _id: existing._id }, updatedData);
    } else {
      await db.create('settings', updatedData);
    }

    await logAdminAction(req.user.username, 'UPDATE_EMAIL_SETTINGS', 'SYSTEM', {
      selectedProvider: updatedData.provider || 'auto',
      fallbackEnabled: updatedData.fallbackEnabled,
      hasRelay: !!updatedData.relayUrl,
      hasBrevo: !!updatedData.brevoApiKey,
      hasResend: !!updatedData.resendApiKey
    });

    const refreshedConfig = await getEmailConfig();
    res.json({ 
      message: 'Email settings successfully updated and applied!',
      selectedProvider: refreshedConfig.selectedProvider,
      fallbackEnabled: refreshedConfig.fallbackEnabled,
      activeMethod: refreshedConfig.activeMethod
    });
  } catch (err) {
    console.error('Save email settings error:', err);
    res.status(500).json({ message: 'Failed to save email settings' });
  }
});

router.post('/email-settings/test', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  const { targetEmail, providerOverride } = req.body;
  const emailToSend = String(targetEmail || 'rsanthoshkumar376@gmail.com').trim();

  if (!emailToSend || !emailToSend.includes('@') || !emailToSend.includes('.')) {
    return res.status(400).json({ message: 'Please provide a valid destination email address for testing' });
  }

  try {
    const diagnostic = await testEmailConnection(emailToSend, {
      providerOverride: typeof providerOverride === 'string' ? providerOverride : undefined
    });
    if (diagnostic.success) {
      await logAdminAction(req.user.username, 'TEST_EMAIL_SUCCESS', 'SYSTEM', {
        targetEmail: emailToSend,
        method: diagnostic.method,
        fallbackUsed: Boolean(diagnostic.fallbackUsed)
      });
      res.json({
        success: true,
        message: `Test email successfully delivered to ${emailToSend} via ${diagnostic.method} in ${diagnostic.durationMs}ms!`,
        diagnostic
      });
    } else {
      res.status(500).json({
        success: false,
        message: `Email delivery failed: ${diagnostic.error || diagnostic.reason}`,
        diagnostic
      });
    }
  } catch (err) {
    console.error('Test email error:', err);
    res.status(500).json({ message: `Test email error: ${err.message}` });
  }
});

// 9c. Email Delivery Status & Failure Logs (Owner Only)
router.get('/email-logs', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { status, provider, templateType, search } = req.query;
    const allLogs = (await db.find('email_notifications')) || [];
    let filtered = [...allLogs].sort((a, b) => new Date(b.sentAt || 0) - new Date(a.sentAt || 0));

    if (status && status !== 'all') {
      filtered = filtered.filter((l) => String(l.deliveryStatus || '').toLowerCase() === String(status).toLowerCase());
    }
    if (provider && provider !== 'all') {
      filtered = filtered.filter((l) => String(l.providerUsed || '').toLowerCase() === String(provider).toLowerCase());
    }
    if (templateType && templateType !== 'all') {
      filtered = filtered.filter((l) => String(l.templateType || '').toUpperCase() === String(templateType).toUpperCase());
    }
    if (search && String(search).trim()) {
      const q = String(search).trim().toLowerCase();
      filtered = filtered.filter((l) =>
        String(l.recipientEmail || '').toLowerCase().includes(q) ||
        String(l.recipientName || '').toLowerCase().includes(q) ||
        String(l.targetId || '').toLowerCase().includes(q) ||
        String(l.subject || '').toLowerCase().includes(q) ||
        String(l.logId || '').toLowerCase().includes(q)
      );
    }

    const summary = {
      total: allLogs.length,
      sent: allLogs.filter((l) => l.deliveryStatus === 'sent').length,
      delivered: allLogs.filter((l) => l.deliveryStatus === 'delivered').length,
      failed: allLogs.filter((l) => l.deliveryStatus === 'failed').length,
      bounced: allLogs.filter((l) => l.deliveryStatus === 'bounced' || l.deliveryStatus === 'complained').length,
      delayed: allLogs.filter((l) => l.deliveryStatus === 'delayed').length,
      fallbackUsed: allLogs.filter((l) => Boolean(l.fallbackUsed)).length
    };

    const sanitizedLogs = filtered.slice(0, 150).map(({ replayPayload, ...safeLog }) => safeLog);
    res.json({ summary, logs: sanitizedLogs });
  } catch (err) {
    console.error('Fetch email logs error:', err);
    res.status(500).json({ message: 'Failed to fetch email delivery logs' });
  }
});

router.post('/email-logs/:id/retry', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const result = await retryFailedEmailDelivery(req.params.id);
    if (!result.found) {
      return res.status(404).json({ success: false, message: result.message });
    }
    if (result.duplicateBlocked) {
      return res.status(409).json({ success: false, message: result.message });
    }
    if (!result.success) {
      return res.status(502).json({ success: false, message: result.error || result.message || 'Retry delivery failed' });
    }
    await logAdminAction(req.user.username, 'RETRY_EMAIL_DELIVERY', req.params.id, {
      method: result.method,
      messageId: result.messageId
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('Retry email delivery error:', err);
    res.status(500).json({ success: false, message: 'Error retrying email delivery' });
  }
});

// 9d. Send / Resend Customer Account Activation Invite from Owner Portal (Zero Plaintext Passwords)
router.post('/customers/:id/send-invite', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customer =
      (await db.findOne('customers', { _id: req.params.id })) ||
      (await db.findOne('customers', { customerId: req.params.id }));

    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const recipient = String(req.body?.email || customer.email || '').trim().toLowerCase();
    if (!recipient || !recipient.includes('@') || !recipient.includes('.')) {
      return res.status(400).json({ message: 'Valid customer email is required to send invitation.' });
    }

    if (recipient !== customer.email) {
      await db.updateOne('customers', { _id: customer._id }, { email: recipient });
    }

    const activationToken = crypto.randomBytes(32).toString('hex');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await db.create('account_invitations', {
      token: activationToken,
      invitationType: 'customer',
      targetId: customer.customerId,
      fullName: customer.fullName,
      email: recipient,
      mobileNumber: customer.mobileNumber,
      createdById: req.user?.username || 'admin',
      createdByName: req.user?.fullName || 'MRS SOLAR Owner',
      createdByRole: 'Owner',
      status: 'pending',
      expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso
    });

    const emailResult = await sendAccountInvitationEmail({
      to: recipient,
      fullName: customer.fullName,
      category: 'Customer',
      registrationId: customer.customerId,
      activationToken,
      invitedByName: req.user?.fullName || 'MRS SOLAR Owner',
      invitedByRole: 'Owner',
      systemCapacity: customer.solarCapacity,
      district: customer.district
    });

    res.json({
      success: emailResult.success !== false,
      message:
        emailResult.success !== false
          ? `Account activation invitation sent to ${recipient}`
          : `Failed to send invitation: ${emailResult.error || emailResult.reason}`,
      delivery: emailResult
    });
  } catch (err) {
    console.error('Owner send customer invite error:', err);
    res.status(500).json({ message: 'Failed to send customer invitation' });
  }
});

// 9.5 UPI ID Management & Payment Route Configuration
router.get('/upi-settings', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const config = await getUpiConfig();
    const activeAccount = await getActiveUpiAccount();
    res.json({
      activeUpiId: config.activeUpiId,
      activeAccount,
      accounts: config.accounts || []
    });
  } catch (err) {
    console.error('Fetch UPI settings error:', err);
    res.status(500).json({ message: 'Failed to fetch UPI payment settings' });
  }
});

router.post('/upi-settings/select', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { upiId, id } = req.body;
    const target = await setActiveUpiAccount(upiId || id);
    await logAdminAction(req.user.username, 'SELECT_ACTIVE_UPI', target.upiId, {
      payeeName: target.payeeName,
      label: target.label
    });
    res.json({
      success: true,
      message: `Active payment UPI ID successfully switched to "${target.upiId}" (${target.payeeName})! All customer payments will now route to this account.`,
      activeAccount: target
    });
  } catch (err) {
    console.error('Select active UPI error:', err);
    res.status(400).json({ message: err.message || 'Failed to switch active UPI ID' });
  }
});

router.post('/upi-settings/account', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { id, upiId, payeeName, mobileNumber, bankName, label, setAsActive } = req.body;
    const result = await saveUpiAccount({ id, upiId, payeeName, mobileNumber, bankName, label, setAsActive });
    await logAdminAction(req.user.username, id ? 'UPDATE_UPI_ACCOUNT' : 'CREATE_UPI_ACCOUNT', result.account.upiId, {
      label: result.account.label,
      isActive: result.activeUpiId === result.account.upiId
    });
    res.json({
      success: true,
      message: `UPI account "${result.account.upiId}" saved successfully!`,
      account: result.account,
      activeUpiId: result.activeUpiId
    });
  } catch (err) {
    console.error('Save UPI account error:', err);
    res.status(400).json({ message: err.message || 'Failed to save UPI account' });
  }
});

router.delete('/upi-settings/account/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { id } = req.params;
    await deleteUpiAccount(id);
    await logAdminAction(req.user.username, 'DELETE_UPI_ACCOUNT', id);
    res.json({
      success: true,
      message: 'UPI account successfully removed'
    });
  } catch (err) {
    console.error('Delete UPI account error:', err);
    res.status(400).json({ message: err.message || 'Failed to remove UPI account' });
  }
});

// 10. Backup DB
router.post('/backup/create', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const backupResult = await db.backup();
    await logAdminAction(req.user.username, 'CREATE_BACKUP', backupResult.backupName);
    res.json({ message: 'Database backup completed successfully', ...backupResult });
  } catch (error) {
    console.error('Backup error:', error);
    res.status(500).json({ message: 'Database backup failed' });
  }
});

// 10b. Export Full Database as JSON
router.get('/backup/export-json', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const collections = ['users', 'customers', 'payments', 'notifications', 'audit_logs'];
    const exportData = {
      appName: 'MRS SOLAR Solar Panel Loan System',
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      collections: {}
    };

    for (const col of collections) {
      exportData.collections[col] = await db.find(col);
    }

    const content = JSON.stringify(exportData, null, 2);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename=MRS_SOLAR_Database_Backup_${Date.now()}.json`);
    res.send(content);
  } catch (error) {
    console.error('JSON export error:', error);
    res.status(500).json({ message: 'Failed to export JSON database backup' });
  }
});

// 10c. Export Customer Ledger as CA / Tally Compliant CSV
router.get('/backup/export-csv', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customers = await db.find('customers');
    const headers = [
      'Voucher Date', 'Voucher / Customer ID', 'Customer Ledger Name', 'Contact Mobile', 'State Code', 'Aadhaar (Masked)',
      'HSN / SAC', 'Gross Solar EPC Value (INR)', 'Down Payment (INR)', 'Loan Principal (INR)',
      'Interest Rate (%/mo)', 'Tenure (Months)', 'Monthly EMI (INR)', 'Total Amount Paid (INR)',
      'Net Outstanding Balance (INR)', 'Overdue Days', 'PAR Classification', 'Repayment Status'
    ];

    let csvContent = headers.join(',') + '\n';
    const now = new Date();

    customers.forEach(c => {
      const schedule = Array.isArray(c.emiSchedule) ? c.emiSchedule : [];
      let maxOverdueDays = 0;
      let totalPaid = 0;

      schedule.forEach(emi => {
        if (emi.status === 'Paid') {
          totalPaid += Number(emi.paidAmount) || (Number(emi.emiAmount) + (Number(emi.lateFee) || 0));
        } else if (emi.dueDate) {
          const due = new Date(emi.dueDate);
          if (due < now) {
            const diff = Math.floor((now - due) / (1000 * 60 * 60 * 24));
            if (diff > maxOverdueDays) maxOverdueDays = diff;
          }
        }
      });

      let parCategory = 'PAR-0 (Standard / Performing)';
      if (maxOverdueDays > 90) parCategory = 'PAR-90+ (Non-Performing Asset / NPA)';
      else if (maxOverdueDays > 60) parCategory = 'PAR-60 (Doubtful 61-90 Days)';
      else if (maxOverdueDays > 30) parCategory = 'PAR-30 (Substandard 31-60 Days)';
      else if (maxOverdueDays > 0) parCategory = 'PAR-Watchlist (1-30 Days)';

      const voucherDate = (c.loanStartDate || c.createdAt || '').slice(0, 10);

      const row = [
        `"${voucherDate}"`,
        `"${c.customerId || ''}"`,
        `"${(c.fullName || '').replace(/"/g, '""')}"`,
        `"${c.mobileNumber || ''}"`,
        `"33 (Tamil Nadu)"`,
        `"${maskAadhaar(c.aadhaarNumber)}"`,
        `"8541 / 995461"`,
        `"${c.solarCost || 0}"`,
        `"${c.downPayment || 0}"`,
        `"${c.loanAmount || 0}"`,
        `"${c.interestRate || 2}%"`,
        `"${c.emiDuration || 0}"`,
        `"${c.monthlyEmi || 0}"`,
        `"${Math.round(totalPaid)}"`,
        `"${c.totalOutstandingAmount || 0}"`,
        `"${maxOverdueDays}"`,
        `"${parCategory}"`,
        `"${c.paymentStatus || 'Pending'}"`
      ];
      csvContent += row.join(',') + '\n';
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=MRS_SOLAR_Tally_Audit_Ledger_${Date.now()}.csv`);
    res.send(csvContent);
  } catch (error) {
    console.error('CSV export error:', error);
    res.status(500).json({ message: 'Failed to export CA/Tally CSV ledger' });
  }
});

// 10d. Export Database as proper Excel (.xlsx) with multiple sheets
router.get('/backup/export-mdb', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const customers = await db.find('customers');
    const payments  = await db.find('payments');
    const notifications = await db.find('notifications');

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'MRS SOLAR System';
    workbook.created = new Date();

    // Helper: style a header row teal
    function styleHeader(sheet, columns) {
      sheet.columns = columns;
      const headerRow = sheet.getRow(1);
      headerRow.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = {
          top: { style: 'thin' }, bottom: { style: 'thin' },
          left: { style: 'thin' }, right: { style: 'thin' }
        };
      });
      headerRow.height = 22;
    }

    // ── Sheet 1: Customer Ledger ──────────────────────────────────────
    const sheet1 = workbook.addWorksheet('Customer Ledger');
    styleHeader(sheet1, [
      { header: 'Customer ID',        key: 'customerId',       width: 14 },
      { header: 'Full Name',          key: 'fullName',         width: 22 },
      { header: 'Mobile',             key: 'mobileNumber',     width: 14 },
      { header: 'Aadhaar',            key: 'aadhaarNumber',    width: 16 },
      { header: 'PAN',                key: 'panNumber',        width: 13 },
      { header: 'Address',            key: 'address',          width: 30 },
      { header: 'Solar kW',           key: 'solarCapacity',    width: 10 },
      { header: 'Solar Brand',        key: 'solarBrand',       width: 14 },
      { header: 'Solar Cost (₹)',     key: 'solarCost',        width: 14 },
      { header: 'Down Payment (₹)',   key: 'downPayment',      width: 16 },
      { header: 'Loan Amount (₹)',    key: 'loanAmount',       width: 16 },
      { header: 'Interest Rate (%)',  key: 'interestRate',     width: 16 },
      { header: 'EMI Duration (mo)',  key: 'emiDuration',      width: 16 },
      { header: 'Monthly EMI (₹)',    key: 'monthlyEmi',       width: 16 },
      { header: 'Loan Start',         key: 'loanStartDate',    width: 13 },
      { header: 'Loan End',           key: 'loanEndDate',      width: 13 },
      { header: 'Payment Status',     key: 'paymentStatus',    width: 15 },
      { header: 'Loan Status',        key: 'loanStatus',       width: 12 },
      { header: 'Outstanding (₹)',    key: 'totalOutstanding', width: 16 },
    ]);
    customers.forEach(c => {
      const row = sheet1.addRow({
        customerId:      c.customerId || '',
        fullName:        c.fullName || '',
        mobileNumber:    c.mobileNumber || '',
        aadhaarNumber:   maskAadhaar(c.aadhaarNumber),
        panNumber:       c.panNumber || '',
        address:         c.address || '',
        solarCapacity:   c.solarCapacity || 0,
        solarBrand:      c.solarBrand || '',
        solarCost:       c.solarCost || 0,
        downPayment:     c.downPayment || 0,
        loanAmount:      c.loanAmount || 0,
        interestRate:    c.interestRate || 0,
        emiDuration:     c.emiDuration || 0,
        monthlyEmi:      c.monthlyEmi || 0,
        loanStartDate:   c.loanStartDate || '',
        loanEndDate:     c.loanEndDate || '',
        paymentStatus:   c.paymentStatus || 'Pending',
        loanStatus:      c.loanStatus || 'Active',
        totalOutstanding: c.totalOutstandingAmount || 0,
      });
      // Colour status cell
      const statusCell = row.getCell('paymentStatus');
      if (c.paymentStatus === 'Paid')    statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
      else if (c.paymentStatus === 'Overdue') statusCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
    });

    // ── Sheet 2: EMI Repayment Schedule ──────────────────────────────
    const sheet2 = workbook.addWorksheet('EMI Schedule');
    styleHeader(sheet2, [
      { header: 'Customer ID',   key: 'customerId',  width: 14 },
      { header: 'Customer Name', key: 'fullName',    width: 22 },
      { header: 'EMI #',        key: 'emiNumber',   width: 8  },
      { header: 'Due Date',      key: 'dueDate',     width: 13 },
      { header: 'EMI Amount (₹)',key: 'emiAmount',   width: 15 },
      { header: 'Principal (₹)', key: 'principal',   width: 15 },
      { header: 'Interest (₹)',  key: 'interest',    width: 14 },
      { header: 'Late Fee (₹)',  key: 'lateFee',     width: 13 },
      { header: 'Paid Amount (₹)',key:'paidAmount',  width: 15 },
      { header: 'Paid Date',     key: 'paidDate',    width: 13 },
      { header: 'Remaining (₹)', key: 'remaining',   width: 14 },
      { header: 'Status',        key: 'status',      width: 12 },
    ]);
    customers.forEach(c => {
      (c.emiSchedule || []).forEach(emi => {
        const row = sheet2.addRow({
          customerId: c.customerId,
          fullName:   c.fullName,
          emiNumber:  emi.emiNumber,
          dueDate:    emi.dueDate || '',
          emiAmount:  emi.emiAmount || 0,
          principal:  emi.principalPaid || 0,
          interest:   emi.interestPaid || 0,
          lateFee:    emi.lateFee || 0,
          paidAmount: emi.paidAmount || 0,
          paidDate:   emi.paidDate || '',
          remaining:  emi.remainingBalance || 0,
          status:     emi.status || 'Pending',
        });
        const sc = row.getCell('status');
        if (emi.status === 'Paid')   sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
        else if (emi.status === 'Overdue') sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
      });
    });

    // ── Sheet 3: Payment Receipts ─────────────────────────────────────
    const sheet3 = workbook.addWorksheet('Payment Receipts');
    styleHeader(sheet3, [
      { header: 'Receipt ID',    key: 'receiptId',    width: 20 },
      { header: 'Customer ID',   key: 'customerId',   width: 14 },
      { header: 'Customer Name', key: 'customerName', width: 22 },
      { header: 'EMI #',        key: 'emiNumber',    width: 8  },
      { header: 'Payment Date',  key: 'paymentDate',  width: 14 },
      { header: 'Paid Amount (₹)',key:'paidAmount',   width: 15 },
      { header: 'Base EMI (₹)', key: 'baseEmi',      width: 14 },
      { header: 'Interest (₹)', key: 'interest',     width: 13 },
      { header: 'Late Fee (₹)', key: 'lateFee',      width: 13 },
      { header: 'Days Late',    key: 'daysLate',     width: 11 },
      { header: 'Remarks',      key: 'remarks',      width: 25 },
    ]);
    payments.forEach(p => {
      sheet3.addRow({
        receiptId:    p.receiptId || '',
        customerId:   p.customerId || '',
        customerName: p.customerName || '',
        emiNumber:    p.emiNumber || '',
        paymentDate:  p.paymentDate || '',
        paidAmount:   p.paidAmount || 0,
        baseEmi:      p.baseEmiAmount || 0,
        interest:     p.interestPaid || 0,
        lateFee:      p.lateFeePaid || 0,
        daysLate:     p.daysLate || 0,
        remarks:      p.remarks || '',
      });
    });

    // ── Sheet 4: Notifications ────────────────────────────────────────
    const sheet4 = workbook.addWorksheet('Notifications');
    styleHeader(sheet4, [
      { header: 'Customer ID', key: 'customerId', width: 14 },
      { header: 'Role',        key: 'role',       width: 10 },
      { header: 'Title',       key: 'title',      width: 30 },
      { header: 'Message',     key: 'message',    width: 50 },
      { header: 'Type',        key: 'type',       width: 22 },
      { header: 'Read',        key: 'read',       width: 8  },
      { header: 'Created At',  key: 'createdAt',  width: 20 },
    ]);
    notifications.forEach(n => {
      sheet4.addRow({
        customerId: n.customerId || '',
        role:       n.role || '',
        title:      n.title || '',
        message:    n.message || '',
        type:       n.type || '',
        read:       n.read ? 'Yes' : 'No',
        createdAt:  n.createdAt || n.updatedAt || '',
      });
    });

    // Stream as .xlsx download
    const filename = `MRS_SOLAR_Database_${new Date().toISOString().slice(0,10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();

  } catch (error) {
    console.error('Excel export error:', error);
    res.status(500).json({ message: 'Failed to generate Excel database export: ' + error.message });
  }
});



// 11. List Backups
router.get('/backups', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const list = await db.listBackups();
    res.json(list);
  } catch (error) {
    console.error('List backups error:', error);
    res.status(500).json({ message: 'Error listing backups' });
  }
});

// 12. Restore DB from server recovery point
router.post('/backup/restore', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  const { backupName } = req.body;
  if (!backupName) {
    return res.status(400).json({ message: 'Backup file name is required' });
  }

  try {
    await db.restore(backupName);
    await logAdminAction(req.user.username, 'RESTORE_BACKUP', backupName);
    res.json({ message: `Database successfully restored to state of ${backupName}.` });
  } catch (error) {
    console.error('Restore error:', error);
    res.status(500).json({ message: `Restore failed: ${error.message}` });
  }
});

// 13. Import & Restore Database from local JSON File
router.post('/backup/import-json', authenticateToken, authorizeRole(['admin']), upload.single('backupFile'), validateUploadedFiles({ preset: 'jsonBackup', required: true, requiredMessage: 'No backup file uploaded' }), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No backup file uploaded' });
    }

    const fileContent = req.file.buffer ? req.file.buffer.toString('utf-8') : (req.file.path ? await fs.readFile(req.file.path, 'utf-8') : '');
    let parsedData;
    
    try {
      parsedData = JSON.parse(fileContent);
    } catch {
      if (req.file.path) await fs.unlink(req.file.path).catch(() => {});
      return res.status(400).json({ message: 'Invalid file format. Please upload a valid JSON backup file.' });
    }

    const collections = parsedData.collections || parsedData;
    const targetCollections = ['users', 'customers', 'payments', 'notifications', 'audit_logs'];

    let restoredStats = {};
    for (const col of targetCollections) {
      if (Array.isArray(collections[col])) {
        const items = collections[col];
        for (const item of items) {
          if (item._id) {
            const existing = await db.findOne(col, { _id: item._id });
            if (existing) {
              await db.updateOne(col, { _id: item._id }, item);
            } else {
              await db.create(col, item);
            }
          } else {
            await db.create(col, item);
          }
        }
        restoredStats[col] = items.length;
      }
    }

    // Clean up temporary file
    await fs.unlink(filePath).catch(() => {});

    await logAdminAction(req.user.username, 'IMPORT_BACKUP_FILE', req.file.originalname, restoredStats);

    res.json({
      message: 'Database backup imported successfully into MongoDB Atlas!',
      details: restoredStats
    });
  } catch (error) {
    console.error('Import JSON backup error:', error);
    res.status(500).json({ message: `Failed to import JSON backup: ${error.message}` });
  }
});

// ─── Free Feature Extensions: Leads, Service Tickets & Commissioning ───────

// Get all Solar Calculator Leads
router.get('/leads', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const leads = await db.find('leads');
    leads.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch leads' });
  }
});

// Update Solar Lead Status
router.put('/leads/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { status, notes } = req.body;
    const lead = await db.updateOne('leads', { _id: req.params.id }, {
      status,
      notes: notes || '',
      updatedAt: new Date().toISOString()
    });
    res.json({ success: true, message: 'Lead updated successfully', lead });
  } catch (err) {
    res.status(500).json({ message: 'Failed to update lead' });
  }
});

// Delete a Lead
router.delete('/leads/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    await db.deleteOne('leads', { _id: req.params.id });
    res.json({ success: true, message: 'Lead deleted successfully' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete lead' });
  }
});

// Get all Customer Service / Maintenance Tickets
router.get('/tickets', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const tickets = await db.find('tickets');
    tickets.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch service tickets' });
  }
});

// Update Service Ticket Status & Resolution
router.put('/tickets/:id', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { status, resolutionNotes, assignedTechnician } = req.body;
    const ticket = await db.updateOne('tickets', { _id: req.params.id }, {
      status,
      resolutionNotes: resolutionNotes || '',
      assignedTechnician: assignedTechnician || '',
      resolvedAt: status === 'Resolved' ? new Date().toISOString() : null,
      updatedAt: new Date().toISOString()
    });
    res.json({ success: true, message: 'Ticket updated successfully', ticket });
  } catch (err) {
    res.status(500).json({ message: 'Failed to update ticket' });
  }
});

// Technician / Owner Roof Commissioning Checklist Sign-off
router.post('/customers/:id/commissioning-checklist', authenticateToken, authorizeRole(['admin']), validateBody(commissioningChecklistSchema), async (req, res) => {
  try {
    const { checklist, signatureName, notes } = req.body;
    const customer = (await db.findOne('customers', { _id: req.params.id })) ||
                     (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const todayStr = new Date().toISOString().split('T')[0];
    const subsidyDetails = customer.subsidyDetails || {};
    const stageDates = { ...(subsidyDetails.stageDates || {}) };
    stageDates[3] = todayStr; // Stage 3: Plant Commissioned

    // Advance subsidy to at least stage 3
    const currentStage = Math.max(Number(subsidyDetails.currentStage) || 1, 3);

    const updatedSubsidy = {
      ...subsidyDetails,
      currentStage,
      stageDates,
      lastUpdated: todayStr
    };

    const commissioningRecord = {
      checklist: checklist || {},
      signatureName: signatureName || req.user.username || 'Technician',
      signedAt: new Date().toISOString(),
      notes: notes || '',
      verified: true
    };

    await db.updateOne('customers', { _id: customer._id }, {
      commissioningRecord,
      subsidyDetails: updatedSubsidy
    });

    await logAdminAction(req.user.username, 'COMMISSIONING_CHECKLIST_SIGNED', customer.customerId, commissioningRecord);

    if (customer.email && customer.email.includes('@')) {
      sendInstallationUpdateEmail({
        customer,
        project: {
          projectId: `COMM-${customer.customerId}`,
          customerId: customer.customerId,
          customerName: customer.fullName,
          capacityKw: customer.solarCapacity,
          siteAddress: customer.installationAddress || customer.address
        },
        stageTitle: 'Solar Plant Commissioning Sign-Off & Inspection',
        milestoneStatus: 'Completed',
        completionPct: 100,
        updateSummary: notes || 'Your rooftop solar installation commissioning checklist has been signed off and verified.',
        updatedBy: commissioningRecord.signatureName || req.user.username || 'Field Engineer'
      }).catch((e) => console.warn('[Email] Commissioning update note:', e?.message));
    }

    res.json({
      success: true,
      message: 'Commissioning checklist signed off successfully! Subsidy advanced to Stage 3.',
      commissioningRecord,
      subsidyDetails: updatedSubsidy
    });
  } catch (err) {
    console.error('Commissioning error:', err);
    res.status(500).json({ message: 'Failed to record commissioning checklist' });
  }
});

// ─── 14. Smart EMI & Solar Loan Management System (Owner Exclusive Controls) ──

// 14a. Owner Interest Rate & Policy Configuration (Strict 0% - 20% p.a. cap)
router.get('/emi/settings', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const settings = await getEmiSettings();
    res.json(settings);
  } catch (err) {
    console.error('Fetch EMI settings error:', err);
    res.status(500).json({ message: 'Failed to load EMI settings' });
  }
});

router.put('/emi/settings', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const parsed = ownerEmiSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstErr = parsed.error.issues?.[0]?.message || `Interest rate cannot exceed ${MAX_ANNUAL_INTEREST_RATE}% per annum`;
      return res.status(400).json({ message: firstErr, errors: parsed.error.issues });
    }
    const previous = await getEmiSettings();
    const updated = await saveEmiSettings(parsed.data, req.user.username || 'Owner');
    await logAdminAction(req.user.username, 'UPDATE_EMI_SETTINGS', 'SYSTEM', {
      previousDefaultRate: previous.defaultAnnualInterestRate,
      newDefaultRate: updated.defaultAnnualInterestRate,
      previousMaxRate: previous.maxAnnualInterestRate,
      newMaxRate: updated.maxAnnualInterestRate
    });
    invalidateDashboardCache();
    res.json({
      success: true,
      message: `EMI policy updated: Default ${updated.defaultAnnualInterestRate}% p.a., Maximum ${updated.maxAnnualInterestRate}% p.a.`,
      settings: updated
    });
  } catch (err) {
    res.status(400).json({ message: err.message || 'Failed to update EMI settings' });
  }
});

// 14b. Server-side EMI Calculator Verification Endpoint
router.post('/emi/calculate', authenticateToken, authorizeRole(['admin']), validateBody(emiCalculateSchema), async (req, res) => {
  try {
    const settings = await getEmiSettings();
    const requestedRate = Number(req.body.annualInterestRate);
    if (requestedRate > settings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Annual interest rate cannot exceed configured ceiling of ${settings.maxAnnualInterestRate}% per annum.`
      });
    }
    const summary = calculateAnnualLoanSummary({
      solarCost: req.body.solarCost,
      downPayment: req.body.downPayment || 0,
      loanAmount: req.body.loanAmount,
      annualInterestRate: requestedRate,
      durationMonths: Number(req.body.emiDuration),
      startDate: req.body.startDate
    });
    res.json({ success: true, summary, settings });
  } catch (err) {
    res.status(400).json({ message: err.message || 'Invalid EMI parameters' });
  }
});

// 14c. Owner Portfolio Report (Collection, Pending, Overdue, Interest Income, UTR Queue, Audit Logs)
router.get('/emi/portfolio-report', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const now = new Date();
    const [customers, payments, auditLogs, applications, settings] = await Promise.all([
      db.find('customers'),
      db.find('payments'),
      db.find('audit_logs'),
      db.find('loan_applications').catch(() => []),
      getEmiSettings()
    ]);

    let totalActiveLoans = 0;
    let totalExpectedEmiAmount = 0;
    let totalCollectedAmount = 0;
    let totalPendingEmiAmount = 0;
    let totalOverdueEmiAmount = 0;
    let totalInterestIncomeExpected = 0;
    let totalInterestIncomeRealized = 0;

    const pendingUtrSubmissions = [];
    const customerWiseDetails = customers.map((c) => {
      const snap = computeCustomerLoanSnapshot(c, now);
      if (snap.loanStatus !== 'Completed' && snap.loanStatus !== 'Closed' && snap.loanAmount > 0) {
        totalActiveLoans++;
      }
      totalExpectedEmiAmount += snap.totalExpectedRepayment;
      totalCollectedAmount += snap.totalAmountPaid;
      totalPendingEmiAmount += snap.totalPendingAmount;
      totalOverdueEmiAmount += snap.totalOverdueAmount;
      totalInterestIncomeExpected += snap.totalInterestExpected;
      totalInterestIncomeRealized += snap.realizedInterest;

      if (snap.hasPendingUtr) {
        const emiRow = (snap.liveCustomer.emiSchedule || []).find(
          (e) => Number(e.emiNumber) === Number(snap.requestingEmi)
        );
        pendingUtrSubmissions.push({
          customerId: snap.customerId,
          fullName: snap.fullName,
          mobileNumber: snap.mobileNumber,
          emiNumber: snap.requestingEmi,
          dueAmount: emiRow ? Number(emiRow.totalOutstanding ?? emiRow.emiAmount ?? 0) : snap.nextEmiAmount,
          submittedUtr: snap.submittedUtr,
          submittedUtrAt: snap.submittedUtrAt,
          paymentApp: snap.submittedPaymentApp || 'UPI',
          paymentReference: snap.submittedPaymentReference || `MRS-${snap.customerId}-E${snap.requestingEmi}`,
          utrStatus: snap.utrStatus || 'Pending Verification'
        });
      }

      return {
        customerId: snap.customerId,
        fullName: snap.fullName,
        mobileNumber: snap.mobileNumber,
        email: snap.email,
        district: snap.district,
        solarCost: snap.solarCost,
        downPayment: snap.downPayment,
        loanAmount: snap.loanAmount,
        monthlyEmi: snap.monthlyEmi,
        emiDuration: snap.emiDuration,
        rateDisplay: snap.rateInfo.displayLabel,
        annualInterestRate: snap.rateInfo.annualRate,
        loanStatus: snap.loanStatus,
        paymentStatus: snap.paymentStatus,
        paidCount: snap.paidCount,
        pendingCount: snap.pendingCount,
        overdueCount: snap.overdueCount,
        partiallyPaidCount: snap.partiallyPaidCount,
        totalAmountPaid: snap.totalAmountPaid,
        totalPendingAmount: snap.totalPendingAmount,
        totalOverdueAmount: snap.totalOverdueAmount,
        remainingBalance: snap.remainingBalance,
        totalInterestExpected: snap.totalInterestExpected,
        realizedInterest: snap.realizedInterest,
        nextDueDate: snap.nextDueDate,
        nextEmiNumber: snap.nextEmiNumber,
        nextEmiAmount: snap.nextEmiAmount,
        pendingTermRevision: snap.pendingTermRevision
      };
    });

    const monthlyMap = {};
    for (const p of payments.filter((row) => row.status === 'Paid' || row.status === 'Partially Paid')) {
      const m = String(p.paymentDate || p.createdAt || '').slice(0, 7);
      if (!m) continue;
      if (!monthlyMap[m]) {
        monthlyMap[m] = { month: m, paymentsCount: 0, totalCollected: 0, principalCollected: 0, interestEarned: 0, lateFeesEarned: 0 };
      }
      monthlyMap[m].paymentsCount += 1;
      monthlyMap[m].totalCollected += Number(p.paidAmount || 0);
      monthlyMap[m].principalCollected += Number(p.principalPaid || 0);
      monthlyMap[m].interestEarned += Number(p.interestPaid || 0);
      monthlyMap[m].lateFeesEarned += Number(p.lateFeePaid || 0);
    }

    const loanAuditActions = new Set([
      'UPDATE_EMI_SETTINGS', 'ADJUST_LOAN_TERMS', 'PROPOSE_LOAN_TERMS', 'CUSTOMER_AGREED_LOAN_TERMS',
      'APPROVE_LOAN_APPLICATION', 'REJECT_LOAN_APPLICATION', 'MARK_EMI_PAID', 'PARTIAL_EMI_PAYMENT',
      'REJECT_UTR', 'CREATE_CUSTOMER', 'EARLY_CLOSURE_SETTLEMENT', 'PART_PREPAYMENT_APPLIED'
    ]);
    const relevantAudits = auditLogs
      .filter((a) => loanAuditActions.has(a.action))
      .sort((a, b) => new Date(b.timestamp || b.createdAt || 0) - new Date(a.timestamp || a.createdAt || 0))
      .slice(0, 100);

    applications.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    res.json({
      settings,
      summary: {
        totalActiveLoans,
        totalExpectedEmiAmount: Math.round(totalExpectedEmiAmount * 100) / 100,
        totalCollectedAmount: Math.round(totalCollectedAmount * 100) / 100,
        totalPendingEmiAmount: Math.round(totalPendingEmiAmount * 100) / 100,
        totalOverdueEmiAmount: Math.round(totalOverdueEmiAmount * 100) / 100,
        totalInterestIncomeExpected: Math.round(totalInterestIncomeExpected * 100) / 100,
        totalInterestIncomeRealized: Math.round(totalInterestIncomeRealized * 100) / 100,
        pendingUtrCount: pendingUtrSubmissions.length,
        pendingApplicationsCount: applications.filter((a) => a.status === 'Pending Owner Approval').length
      },
      monthlyCollectionReport: Object.values(monthlyMap).sort((a, b) => b.month.localeCompare(a.month)),
      customerWiseDetails,
      pendingUtrSubmissions,
      loanApplications: applications,
      auditLogs: relevantAudits
    });
  } catch (err) {
    console.error('Owner EMI portfolio report error:', err);
    res.status(500).json({ message: 'Failed to generate Owner EMI portfolio report' });
  }
});

// 14d. Owner Rejects Submitted UTR (Keeps EMI Unpaid / Pending / Overdue)
router.post('/payments/reject-utr', authenticateToken, authorizeRole(['admin']), validateBody(ownerRejectUtrSchema), async (req, res) => {
  try {
    const { customerId, emiNumber, utrNumber, reason } = req.body;
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const rejectedUtr = String(utrNumber || customer.submittedUtr || '').trim().toUpperCase();
    const nowIso = new Date().toISOString();

    await db.updateOne('customers', { _id: customer._id }, {
      utrStatus: 'Rejected',
      utrRejectionReason: reason,
      rejectedUtr,
      rejectedUtrAt: nowIso
    });

    await logAdminAction(req.user.username, 'REJECT_UTR', customerId, {
      emiNumber: Number(emiNumber),
      utrNumber: rejectedUtr,
      reason
    });

    await db.create('notifications', {
      customerId,
      role: 'customer',
      type: 'UTR_REJECTED',
      title: 'UPI Payment Verification Failed',
      message: `Your submitted UTR ${rejectedUtr || ''} for EMI #${emiNumber} could not be verified: ${reason}. Please verify your bank statement and re-submit a valid UTR.`,
      read: false,
      createdAt: nowIso
    });

    invalidateDashboardCache();
    res.json({
      success: true,
      message: `UTR ${rejectedUtr || ''} rejected. EMI #${emiNumber} remains unpaid.`
    });
  } catch (err) {
    console.error('Reject UTR error:', err);
    res.status(500).json({ message: 'Failed to reject UTR submission' });
  }
});

// 14e. Owner Loan Applications Review Queue
router.get('/loan-applications', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const apps = await db.find('loan_applications').catch(() => []);
    apps.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json(apps);
  } catch (err) {
    res.status(500).json({ message: 'Failed to load loan applications' });
  }
});

router.post('/loan-applications/:id/review', authenticateToken, authorizeRole(['admin']), validateBody(ownerLoanApplicationDecisionSchema), async (req, res) => {
  try {
    const { id } = req.params;
    const app = (await db.findOne('loan_applications', { _id: id })) || (await db.findOne('loan_applications', { applicationId: id }));
    if (!app) return res.status(404).json({ message: 'Loan application not found' });
    if (app.status !== 'Pending Owner Approval') {
      return res.status(409).json({ message: `Loan application has already been processed (${app.status}).` });
    }

    const nowIso = new Date().toISOString();
    const { decision, reviewNotes } = req.body;

    if (decision === 'reject') {
      const updatedApp = await db.updateOne('loan_applications', { _id: app._id }, {
        status: 'Rejected',
        reviewedBy: req.user.username,
        reviewedAt: nowIso,
        reviewNotes: reviewNotes || 'Application declined by Owner'
      });
      await logAdminAction(req.user.username, 'REJECT_LOAN_APPLICATION', app.customerId, {
        applicationId: app.applicationId,
        reason: reviewNotes || 'Declined'
      });
      await db.create('notifications', {
        customerId: app.customerId,
        role: 'customer',
        type: 'LOAN_APPLICATION_REJECTED',
        title: 'Solar Loan Application Update',
        message: `Your solar loan application (${app.applicationId}) was not approved. Note: ${reviewNotes || 'Please contact MRS SOLAR office.'}`,
        read: false,
        createdAt: nowIso
      });
      invalidateDashboardCache();
      return res.json({ success: true, message: 'Loan application rejected.', application: updatedApp });
    }

    // Approve flow: validate strict 20% p.a. limit
    const settings = await getEmiSettings();
    const approvedRate = validateAnnualInterestRate(
      req.body.annualInterestRate !== undefined ? req.body.annualInterestRate : app.annualInterestRate
    );
    if (approvedRate > settings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Approved annual interest rate (${approvedRate}%) cannot exceed configured maximum of ${settings.maxAnnualInterestRate}% p.a.`
      });
    }

    const solarCost = Number(app.solarCost || 0);
    const downPayment = req.body.downPayment !== undefined ? Number(req.body.downPayment) : Number(app.downPayment || 0);
    const duration = Number(req.body.emiDuration || app.emiDuration);
    const startDate = req.body.startDate || app.preferredStartDate || new Date().toISOString().split('T')[0];

    const summary = calculateAnnualLoanSummary({
      solarCost,
      downPayment,
      loanAmount: Math.max(1, solarCost - downPayment),
      annualInterestRate: approvedRate,
      durationMonths: duration,
      startDate
    });

    const customer = await db.findOne('customers', { customerId: app.customerId });
    if (!customer) return res.status(404).json({ message: 'Customer record not found' });

    const customerNeedsConsent =
      approvedRate > Number(app.annualInterestRate) ||
      summary.monthlyEmi > Number(app.monthlyEmi) ||
      duration !== Number(app.emiDuration);

    let activationMode = 'Activated';
    if (customerNeedsConsent) {
      const revisionId = `REV-${Date.now().toString().slice(-6)}`;
      await db.updateOne('customers', { _id: customer._id }, {
        pendingTermRevision: {
          revisionId,
          applicationId: app.applicationId,
          status: 'Pending Customer Agreement',
          solarCost: summary.solarCost,
          downPayment: summary.downPayment,
          loanAmount: summary.principal,
          annualInterestRate: summary.annualInterestRate,
          emiDuration: summary.durationMonths,
          monthlyEmi: summary.monthlyEmi,
          totalInterest: summary.totalInterest,
          totalRepayment: summary.totalRepayment,
          startDate,
          proposedBy: req.user.username,
          proposedAt: nowIso,
          reason: reviewNotes || 'Owner adjusted approved loan application terms'
        }
      });
      activationMode = 'Pending Customer Agreement';
    } else {
      const updatedCustomer = recalculateCustomerEmiStatus({
        ...customer,
        solarCost: summary.solarCost,
        downPayment: summary.downPayment,
        loanAmount: summary.principal,
        interestRate: summary.annualInterestRate,
        annualInterestRate: summary.annualInterestRate,
        interestRateType: 'annual',
        emiDuration: summary.durationMonths,
        monthlyEmi: summary.monthlyEmi,
        loanStartDate: startDate,
        loanEndDate: summary.schedule[summary.schedule.length - 1]?.dueDate || '',
        loanStatus: 'Active',
        emiSchedule: summary.schedule,
        batteryFreeMode: true,
        lastAgreedTermsAt: nowIso
      }, new Date());
      await db.updateOne('customers', { _id: customer._id }, updatedCustomer);
    }

    const updatedApp = await db.updateOne('loan_applications', { _id: app._id }, {
      status: customerNeedsConsent ? 'Approved Pending Customer Agreement' : 'Approved',
      approvedAnnualInterestRate: summary.annualInterestRate,
      approvedDownPayment: summary.downPayment,
      approvedLoanAmount: summary.principal,
      approvedDuration: summary.durationMonths,
      approvedMonthlyEmi: summary.monthlyEmi,
      reviewedBy: req.user.username,
      reviewedAt: nowIso,
      reviewNotes: reviewNotes || 'Approved by Owner'
    });

    await logAdminAction(req.user.username, 'APPROVE_LOAN_APPLICATION', app.customerId, {
      applicationId: app.applicationId,
      activationMode,
      annualInterestRate: summary.annualInterestRate,
      loanAmount: summary.principal,
      emiDuration: summary.durationMonths,
      monthlyEmi: summary.monthlyEmi
    });

    await db.create('notifications', {
      customerId: app.customerId,
      role: 'customer',
      type: 'LOAN_APPLICATION_APPROVED',
      title: customerNeedsConsent ? 'Loan Approved — Confirm Revised Terms' : 'Solar Loan Approved!',
      message: customerNeedsConsent
        ? `Owner approved your loan with updated terms (${summary.annualInterestRate}% p.a., ${summary.durationMonths}m, EMI ₹${summary.monthlyEmi.toLocaleString('en-IN')}). Please review and confirm agreement in your portal.`
        : `Congratulations! Your solar loan of ₹${summary.principal.toLocaleString('en-IN')} at ${summary.annualInterestRate}% p.a. (${summary.durationMonths} months, EMI ₹${summary.monthlyEmi.toLocaleString('en-IN')}) has been approved and activated.`,
      read: false,
      createdAt: nowIso
    });

    invalidateDashboardCache();
    res.json({
      success: true,
      message: customerNeedsConsent
        ? 'Application approved with revised terms — sent to Customer for explicit agreement before activation.'
        : 'Loan application approved and active EMI schedule generated.',
      activationMode,
      application: updatedApp,
      summary
    });
  } catch (err) {
    console.error('Review loan application error:', err);
    res.status(400).json({ message: err.message || 'Failed to review loan application' });
  }
});

// 14f. Owner Authorized Loan Term Adjustment (Enforces <=20% p.a., Audit Log, & Customer Agreement)
router.put('/customers/:id/loan-terms', authenticateToken, authorizeRole(['admin']), validateBody(ownerAdjustLoanTermsSchema), async (req, res) => {
  try {
    const customer = (await db.findOne('customers', { _id: req.params.id })) || (await db.findOne('customers', { customerId: req.params.id }));
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const settings = await getEmiSettings();
    const rate = validateAnnualInterestRate(req.body.annualInterestRate);
    if (rate > settings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Annual interest rate (${rate}%) cannot exceed maximum limit of ${settings.maxAnnualInterestRate}% p.a.`
      });
    }

    const downPayment = req.body.downPayment !== undefined ? Number(req.body.downPayment) : Number(customer.downPayment || 0);
    const solarCost = Number(customer.solarCost || (Number(req.body.loanAmount) + downPayment));
    const startDate = req.body.startDate || customer.loanStartDate || new Date().toISOString().split('T')[0];

    const summary = calculateAnnualLoanSummary({
      solarCost,
      downPayment,
      loanAmount: Number(req.body.loanAmount),
      annualInterestRate: rate,
      durationMonths: Number(req.body.emiDuration),
      startDate
    });

    const nowIso = new Date().toISOString();
    const revisionId = `REV-${Date.now().toString().slice(-6)}`;
    const customerAgreed = req.body.customerAgreed === true;

    if (!customerAgreed) {
      const pendingTermRevision = {
        revisionId,
        status: 'Pending Customer Agreement',
        solarCost,
        downPayment: summary.downPayment,
        loanAmount: summary.principal,
        annualInterestRate: summary.annualInterestRate,
        emiDuration: summary.durationMonths,
        monthlyEmi: summary.monthlyEmi,
        totalInterest: summary.totalInterest,
        totalRepayment: summary.totalRepayment,
        startDate,
        proposedBy: req.user.username,
        proposedAt: nowIso,
        reason: req.body.reason
      };

      await db.updateOne('customers', { _id: customer._id }, { pendingTermRevision });
      await logAdminAction(req.user.username, 'PROPOSE_LOAN_TERMS', customer.customerId, {
        revisionId,
        reason: req.body.reason,
        proposedAnnualRate: summary.annualInterestRate,
        proposedDuration: summary.durationMonths,
        proposedLoanAmount: summary.principal,
        awaitingCustomerAgreement: true
      });
      await db.create('notifications', {
        customerId: customer.customerId,
        role: 'customer',
        type: 'LOAN_TERM_REVISION_PROPOSED',
        title: 'Loan Term Revision Requires Your Agreement',
        message: `Owner proposed updated loan terms (${summary.annualInterestRate}% p.a., ${summary.durationMonths} months, EMI ₹${summary.monthlyEmi.toLocaleString('en-IN')}). Review and confirm in your EMI Portal.`,
        read: false,
        createdAt: nowIso
      });
      invalidateDashboardCache();
      return res.json({
        success: true,
        applied: false,
        awaitingCustomerAgreement: true,
        message: 'Proposed loan terms saved and sent to Customer for explicit agreement. Existing loan remains unchanged until accepted.',
        pendingTermRevision
      });
    }

    const paidEmis = (customer.emiSchedule || []).filter((e) => e.status === 'Paid');
    const mergedSchedule = summary.schedule.map((row) => {
      const existingPaid = paidEmis.find((p) => Number(p.emiNumber) === Number(row.emiNumber));
      return existingPaid ? existingPaid : row;
    });

    const updatedCustomer = recalculateCustomerEmiStatus({
      ...customer,
      downPayment: summary.downPayment,
      loanAmount: summary.principal,
      interestRate: summary.annualInterestRate,
      annualInterestRate: summary.annualInterestRate,
      interestRateType: 'annual',
      emiDuration: summary.durationMonths,
      monthlyEmi: summary.monthlyEmi,
      emiSchedule: mergedSchedule,
      pendingTermRevision: null,
      lastAgreedTermsAt: nowIso,
      agreementHistory: [
        ...(Array.isArray(customer.agreementHistory) ? customer.agreementHistory : []),
        {
          revisionId,
          annualInterestRate: summary.annualInterestRate,
          loanAmount: summary.principal,
          emiDuration: summary.durationMonths,
          monthlyEmi: summary.monthlyEmi,
          proposedBy: req.user.username,
          reason: req.body.reason,
          agreementReference: req.body.agreementReference || 'Signed Customer Agreement Verified by Owner',
          customerAgreedAt: nowIso
        }
      ]
    }, new Date());

    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);
    await logAdminAction(req.user.username, 'ADJUST_LOAN_TERMS', customer.customerId, {
      revisionId,
      previousRate: customer.interestRate,
      newAnnualRate: summary.annualInterestRate,
      previousDuration: customer.emiDuration,
      newDuration: summary.durationMonths,
      newMonthlyEmi: summary.monthlyEmi,
      reason: req.body.reason,
      agreementReference: req.body.agreementReference || 'Verified'
    });
    invalidateDashboardCache();

    res.json({
      success: true,
      applied: true,
      message: 'Loan terms updated with customer agreement & audit log.',
      customer: updatedCustomer
    });
  } catch (err) {
    console.error('Adjust loan terms error:', err);
    res.status(400).json({ message: err.message || 'Failed to adjust loan terms' });
  }
});

// 14g. Downloadable Receipt Endpoint for Owner
router.get('/payments/:receiptId/receipt', authenticateToken, authorizeRole(['admin']), async (req, res) => {
  try {
    const { receiptId } = req.params;
    const allPayments = await db.find('payments');
    const payment = allPayments.find((p) => p.receiptId === receiptId || p._id === receiptId);
    if (!payment) return res.status(404).json({ message: 'Receipt not found' });

    const customer = await db.findOne('customers', { customerId: payment.customerId });
    const html = renderDownloadableReceiptHtml({ payment, customer });
    if (String(req.query.download || '') === '1' || String(req.query.format || '').toLowerCase() === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="MRS-SOLAR-Receipt-${payment.receiptId}.html"`);
      return res.send(html);
    }
    res.json({ receipt: payment, html });
  } catch (err) {
    res.status(500).json({ message: 'Failed to generate receipt' });
  }
});

export default router;
