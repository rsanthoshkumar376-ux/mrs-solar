import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import {
  calculateAnnualLoanSummary,
  recalculateCustomerEmiStatus
} from '../utils/calculations.js';
import { resolveCustomerDocumentUrls, maskAadhaar } from '../utils/storage.js';
import { getActiveUpiAccount } from '../utils/upiConfig.js';
import { calculateSolarStats, getFormattedDate } from '../utils/solarStats.js';
import { enrichCustomerWithSubsidy } from '../utils/subsidyHelper.js';
import {
  computeCustomerLoanSnapshot,
  getEmiSettings,
  isDuplicateUtr,
  renderDownloadableReceiptHtml
} from '../utils/emiSettings.js';
import { validateBody } from '../middleware/validate.js';
import {
  customerAutopaySchema,
  customerLoanAgreementSchema,
  customerSubmitUtrSchema,
  customerTicketSchema,
  emiCalculateSchema,
  loanApplicationCreateSchema,
  solarLogEntrySchema
} from '../schemas/mrsSolarSchemas.js';

const router = express.Router();

// 1. Customer Dashboard Details (Read-only access to customer's own loan)
router.get('/dashboard', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) {
      return res.status(400).json({ message: 'Customer ID not associated with this user profile' });
    }

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer details not found' });
    }

    // Recalculate late fees and status dynamically in real-time
    const updatedCustomer = recalculateCustomerEmiStatus(customer, new Date());
    
    // Resolve documents to signed, expiring URLs and mask Aadhaar
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const safeCustomer = await resolveCustomerDocumentUrls(updatedCustomer, baseUrl);
    const enrichedCustomer = enrichCustomerWithSubsidy(safeCustomer);

    // Attach active administrator-selected UPI account for payment routing
    const activeUpi = await getActiveUpiAccount();
    const solarStats = calculateSolarStats(updatedCustomer);

    // Calculate Referral Rewards & Approved EMI Deduction
    const allReferrals = (await db.find('referrals')) || [];
    const myReferrals = allReferrals.filter(r => r.referrerCustomerId === customerId);
    const approvedRefs = myReferrals.filter(r => r.status === 'approved');
    const pendingRefs = myReferrals.filter(r => r.status === 'pending_approval');
    const totalEarned = approvedRefs.reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);
    const pendingReward = pendingRefs.reduce((sum, r) => sum + (Number(r.rewardAmount) || 0), 0);
    const availableDiscount = Number(customer.referralDiscountAvailable) || 0;

    let appliedDiscountToNextEmi = 0;
    if (availableDiscount > 0 && enrichedCustomer.emiSchedule) {
      const nextPendingIdx = enrichedCustomer.emiSchedule.findIndex(e => e.status !== 'Paid');
      if (nextPendingIdx !== -1) {
        const nextEmi = enrichedCustomer.emiSchedule[nextPendingIdx];
        const baseEmi = Number(nextEmi.emiAmount) || 0;
        const lateFee = Number(nextEmi.lateFee) || 0;
        appliedDiscountToNextEmi = Math.min(availableDiscount, baseEmi + lateFee);
        const netPayable = Math.max(0, (baseEmi + lateFee) - appliedDiscountToNextEmi);

        enrichedCustomer.emiSchedule[nextPendingIdx] = {
          ...nextEmi,
          originalEmiAmount: baseEmi,
          referralDiscountApplied: appliedDiscountToNextEmi,
          netPayableAmount: netPayable
        };
        enrichedCustomer.totalOutstandingAmount = Math.max(0, (enrichedCustomer.totalOutstandingAmount || 0) - appliedDiscountToNextEmi);
      }
    }

    const [emiSettings, allApps] = await Promise.all([
      getEmiSettings(),
      db.find('loan_applications', { customerId })
    ]);
    const loanSnapshot = computeCustomerLoanSnapshot(enrichedCustomer, new Date());
    if (Array.isArray(enrichedCustomer.emiSchedule)) {
      enrichedCustomer.emiSchedule = enrichedCustomer.emiSchedule.map((emi) => ({
        ...emi,
        paymentReference: emi.paymentReference || `MRS-${customerId}-E${emi.emiNumber}`
      }));
    }
    const loanApplications = [...allApps].sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    res.json({
      ...enrichedCustomer,
      solarStats,
      activeUpi,
      emiSettings,
      loanSnapshot,
      loanApplications,
      totalAmountPaid: loanSnapshot.totalAmountPaid,
      remainingBalance: loanSnapshot.remainingBalance,
      nextDueDate: loanSnapshot.nextDueDate,
      rateInfo: loanSnapshot.rateInfo,
      referralDiscountAvailable: availableDiscount,
      activeReferralDiscount: appliedDiscountToNextEmi,
      referralStats: {
        totalEarned,
        pendingReward,
        successfulCount: approvedRefs.length,
        inProgressCount: pendingRefs.length,
        availableDiscount
      }
    });
  } catch (error) {
    console.error('Customer dashboard error:', error);
    res.status(500).json({ message: 'Error loading dashboard details' });
  }
});

// 1.1 Direct Active UPI endpoint
router.get('/active-upi', async (req, res) => {
  try {
    const activeUpi = await getActiveUpiAccount();
    res.json(activeUpi);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching active payment UPI' });
  }
});

// 2. Customer Payments History
router.get('/payments', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) {
      return res.status(400).json({ message: 'Customer ID not associated with this user profile' });
    }

    const history = await db.find('payments', { customerId });
    // Sort in reverse chronological order
    history.sort((a, b) => new Date(b.paymentDate) - new Date(a.paymentDate));
    res.json(history);
  } catch (error) {
    console.error('Customer payments fetch error:', error);
    res.status(500).json({ message: 'Error loading payment history' });
  }
});

// 3. Notifications (Customer, Admin, Manager & Worker)
router.get('/notifications', authenticateToken, async (req, res) => {
  try {
    const { role, customerId, employeeId, username, id } = req.user;
    let notifications = [];

    if (role === 'admin') {
      notifications = await db.find('notifications', { role: 'admin' });
    } else if (role === 'customer' && customerId) {
      notifications = await db.find('notifications', { customerId, role: 'customer' });
    } else if (role === 'manager' || role === 'worker' || role === 'technician') {
      const targetEmpId = employeeId || username || id;
      const allNotifs = await db.find('notifications');
      notifications = (allNotifs || []).filter((n) => {
        const matchesRecipient =
          (targetEmpId && n.recipientId === targetEmpId) ||
          (employeeId && n.employeeId === employeeId) ||
          (username && n.recipientUsername === username);
        if (!matchesRecipient) return false;
        if (role === 'manager') return !n.role || n.role === 'manager';
        return !n.role || n.role === 'worker' || n.role === 'technician';
      });
    }

    // Sort in reverse chronological order
    notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(notifications);
  } catch (error) {
    console.error('Notifications fetch error:', error);
    res.status(500).json({ message: 'Error loading notifications' });
  }
});

// 4. Mark notifications read
router.post('/notifications/read', authenticateToken, async (req, res) => {
  const { id } = req.body;
  try {
    const { role, customerId, employeeId, username, id: userId } = req.user;
    if (id) {
      await db.updateOne('notifications', { _id: id }, { read: true });
    } else {
      // Mark all read for this user
      if (role === 'admin') {
        await db.updateMany('notifications', { role: 'admin' }, { read: true });
      } else if (role === 'customer' && customerId) {
        await db.updateMany('notifications', { customerId, role: 'customer' }, { read: true });
      } else if (role === 'manager' || role === 'worker' || role === 'technician') {
        const targetEmpId = employeeId || username || userId;
        if (targetEmpId) {
          await db.updateMany('notifications', { recipientId: targetEmpId }, { read: true });
        }
      }
    }
    res.json({ message: 'Notifications marked as read' });
  } catch (error) {
    console.error('Mark read notifications error:', error);
    res.status(500).json({ message: 'Error updating notifications' });
  }
});

// 4b. Clear / Delete Notifications
router.delete('/notifications', authenticateToken, async (req, res) => {
  const id = req.body?.id || req.query?.id;
  try {
    const { role, customerId, employeeId, username, id: userId } = req.user;
    const targetEmpId = employeeId || username || userId;
    if (id) {
      if (role === 'admin') {
        await db.deleteOne('notifications', { _id: id });
      } else if (role === 'customer' && customerId) {
        await db.deleteOne('notifications', { _id: id, customerId });
      } else if (targetEmpId) {
        await db.deleteOne('notifications', { _id: id, recipientId: targetEmpId });
      }
      return res.json({ message: 'Notification removed successfully' });
    } else {
      // Clear all notifications for the active user session
      if (role === 'admin') {
        await db.deleteMany('notifications', { role: 'admin' });
      } else if (role === 'customer' && customerId) {
        await db.deleteMany('notifications', { customerId, role: 'customer' });
      } else if (targetEmpId) {
        await db.deleteMany('notifications', { recipientId: targetEmpId });
      }
      return res.json({ message: 'All notifications cleared successfully' });
    }
  } catch (error) {
    console.error('Clear notifications error:', error);
    res.status(500).json({ message: 'Error clearing notifications' });
  }
});

// 5. Notify Admin of Customer Payment & Submit UTR
router.post('/notify-payment', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { emiNumber, utrNumber } = req.body;

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    const targetEmi = (customer.emiSchedule || []).find((e) => Number(e.emiNumber) === Number(emiNumber));
    if (!targetEmi) {
      return res.status(404).json({ message: `EMI #${emiNumber} not found` });
    }
    if (targetEmi.status === 'Paid') {
      return res.status(409).json({ message: `EMI #${emiNumber} is already paid.` });
    }

    const cleanUtr = utrNumber ? String(utrNumber).trim().toUpperCase() : '';
    if (cleanUtr) {
      const dupCheck = await isDuplicateUtr(cleanUtr, customerId, null);
      if (dupCheck.duplicate) {
        return res.status(409).json({
          message: `Duplicate UTR blocked: UTR ${cleanUtr} has already been recorded or submitted.`
        });
      }
    }

    // Stamp requestingEmi and submittedUtr on customer record (Pending Owner verification)
    await db.updateOne('customers', { _id: customer._id }, {
      ...customer,
      requestingEmi: Number(emiNumber),
      submittedUtr: cleanUtr,
      submittedUtrAt: new Date().toISOString(),
      submittedPaymentReference: `MRS-${customerId}-E${Number(emiNumber)}`,
      utrStatus: 'Pending Verification',
      utrRejectionReason: null
    });

    // Create an admin notification
    await db.create('notifications', {
      role: 'admin',
      type: 'PAYMENT_SUBMITTED',
      title: 'Payment Submitted by Customer',
      message: `Customer ${customer.fullName} (${customerId}) submitted payment for EMI #${emiNumber}${cleanUtr ? ` with UPI UTR: ${cleanUtr}` : ''}. Please verify and mark as paid.`,
      customerId,
      emiNumber: Number(emiNumber),
      utrNumber: cleanUtr,
      read: false,
      createdAt: new Date().toISOString()
    });

    res.json({ 
      message: 'Payment notification and reference number successfully sent to administrator for verification.',
      utrNumber: cleanUtr
    });
  } catch (error) {
    console.error('Notify payment error:', error);
    res.status(500).json({ message: 'Error sending payment notification' });
  }
});

// 6. Direct UTR Submission endpoint (Never auto-marks Paid; strictly requires verification + duplicate prevention)
router.post('/submit-utr', authenticateToken, authorizeRole(['customer']), validateBody(customerSubmitUtrSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { emiNumber, utrNumber, amount, paymentApp, paymentReference, notes } = req.body;

    if (!emiNumber || !utrNumber) {
      return res.status(400).json({ message: 'EMI number and UTR / reference number are required' });
    }

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    const targetEmi = (customer.emiSchedule || []).find((e) => Number(e.emiNumber) === Number(emiNumber));
    if (!targetEmi) {
      return res.status(404).json({ message: `EMI #${emiNumber} not found in your repayment schedule` });
    }
    if (targetEmi.status === 'Paid') {
      return res.status(409).json({ message: `EMI #${emiNumber} is already paid and verified.` });
    }

    const cleanUtr = String(utrNumber).trim().toUpperCase();

    if (
      customer.requestingEmi === Number(emiNumber) &&
      String(customer.submittedUtr || '').trim().toUpperCase() === cleanUtr &&
      customer.utrStatus !== 'Rejected'
    ) {
      return res.status(409).json({
        message: `Duplicate submission blocked: UTR ${cleanUtr} is already pending Owner verification for EMI #${emiNumber}.`
      });
    }

    const dupCheck = await isDuplicateUtr(cleanUtr, customerId, null);
    if (dupCheck.duplicate) {
      return res.status(409).json({
        message: `Duplicate payment reference rejected: UTR ${cleanUtr} has already been recorded for another payment.`
      });
    }

    const refCode = paymentReference || `MRS-${customerId}-E${Number(emiNumber)}`;
    const submittedAt = new Date().toISOString();

    await db.updateOne('customers', { _id: customer._id }, {
      ...customer,
      requestingEmi: Number(emiNumber),
      submittedUtr: cleanUtr,
      submittedUtrAt: submittedAt,
      submittedPaymentApp: paymentApp || 'UPI',
      submittedPaymentReference: refCode,
      submittedAmount: amount ? Number(amount) : Number(targetEmi.totalOutstanding ?? targetEmi.emiAmount ?? 0),
      submittedPaymentNotes: notes || '',
      utrStatus: 'Pending Verification',
      utrRejectionReason: null
    });

    await db.create('notifications', {
      role: 'admin',
      type: 'PAYMENT_SUBMITTED',
      title: 'UPI / Bank UTR Submitted for Verification',
      message: `Customer ${customer.fullName} (${customerId}) submitted ${paymentApp || 'UPI'} UTR ${cleanUtr} for EMI #${emiNumber} (Ref: ${refCode}). Verification required before marking Paid.`,
      customerId,
      emiNumber: Number(emiNumber),
      utrNumber: cleanUtr,
      paymentReference: refCode,
      read: false,
      createdAt: submittedAt
    });

    res.json({
      success: true,
      message: `UTR ${cleanUtr} submitted and queued for Owner verification. Payment status remains Pending until verified.`,
      utrNumber: cleanUtr,
      paymentReference: refCode,
      utrStatus: 'Pending Verification',
      emiStatus: targetEmi.status
    });
  } catch (error) {
    console.error('Submit UTR error:', error);
    res.status(500).json({ message: 'Error submitting UTR number' });
  }
});

// 6. Get Solar Stats for Customer
router.get('/solar-stats', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) return res.status(400).json({ message: 'Customer ID required' });
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer record not found' });

    const stats = calculateSolarStats(customer);
    res.json(stats);
  } catch (error) {
    console.error('Solar stats error:', error);
    res.status(500).json({ message: 'Error retrieving solar stats' });
  }
});

// 7. Log Daily Solar Generation & Runtime (Customer self-service)
router.post('/solar-log', authenticateToken, authorizeRole(['customer']), validateBody(solarLogEntrySchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) return res.status(400).json({ message: 'Customer ID required' });
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer record not found' });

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
      loggedBy: 'customer'
    };

    if (existingIndex >= 0) {
      logs[existingIndex] = { ...logs[existingIndex], ...logEntry };
    } else {
      logs.push(logEntry);
    }

    // Sort newest first
    logs.sort((a, b) => new Date(b.date) - new Date(a.date));

    await db.updateOne('customers', { _id: customer._id }, { solarLogs: logs });

    const updatedCustomer = await db.findOne('customers', { _id: customer._id });
    const stats = calculateSolarStats(updatedCustomer);

    res.json({ success: true, message: 'Solar meter reading saved successfully.', stats });
  } catch (error) {
    console.error('Customer solar log error:', error);
    res.status(500).json({ message: 'Error saving solar reading' });
  }
});

// 4. Customer Submit Maintenance & Service Request Ticket
router.post('/tickets', authenticateToken, authorizeRole(['customer']), validateBody(customerTicketSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const customer = await db.findOne('customers', { customerId });
    const { category, description, priority } = req.body;
    if (!category || !description) {
      return res.status(400).json({ message: 'Category and description are required.' });
    }
    const ticket = await db.create('tickets', {
      customerId,
      customerName: customer?.fullName || req.user.username,
      customerMobile: customer?.mobileNumber || '',
      category,
      description: String(description).trim(),
      priority: priority || 'Normal',
      status: 'Open',
      createdAt: new Date().toISOString()
    });
    res.json({ success: true, message: 'Service ticket submitted successfully.', ticket });
  } catch (err) {
    res.status(500).json({ message: 'Failed to submit service ticket.' });
  }
});

// 4.1 Customer View Their Own Tickets
router.get('/tickets', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const tickets = await db.find('tickets', { customerId });
    tickets.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(tickets);
  } catch (err) {
    res.status(500).json({ message: 'Failed to load tickets.' });
  }
});

// 5. Customer Set Up / Manage AutoPay (UPI Mandate or Bank Standing Instruction)
router.post('/autopay', authenticateToken, authorizeRole(['customer']), validateBody(customerAutopaySchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { status, type, mandateRef, bankName, upiId } = req.body;

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found.' });
    }

    const autoPayConfig = {
      status: status || 'Active', // 'Active', 'Pending', 'Disabled'
      type: type || 'UPI_AUTOPAY', // 'UPI_AUTOPAY', 'BANK_MANDATE', 'ENACH'
      mandateRef: mandateRef ? String(mandateRef).trim() : (customer.autoPay?.mandateRef || `UMN-${Date.now()}`),
      bankName: bankName || customer.bankDetails?.bankName || 'State Bank of India',
      upiId: upiId || 'rsanthoshkumar376@oksbi',
      monthlyAmount: customer.monthlyEmi || 0,
      frequency: 'Monthly',
      activatedAt: new Date().toISOString()
    };

    await db.updateOne('customers', { customerId }, { autoPay: autoPayConfig });

    // Send owner notification about AutoPay activation
    try {
      await db.create('notifications', {
        type: 'AutoPay_Configured',
        title: `⚡ AutoPay ${autoPayConfig.status}: ${customer.fullName}`,
        message: `Customer ${customer.fullName} (${customer.customerId}) configured ${autoPayConfig.type} AutoPay for ₹${customer.monthlyEmi}/month. Mandate Ref: ${autoPayConfig.mandateRef}`,
        customerId,
        read: false,
        createdAt: new Date().toISOString()
      });
    } catch (notifErr) {}

    res.json({
      success: true,
      message: 'AutoPay configuration saved successfully.',
      autoPay: autoPayConfig
    });
  } catch (err) {
    console.error('Error saving AutoPay:', err);
    res.status(500).json({ message: 'Failed to update AutoPay settings.' });
  }
});

// 10. Customer Smart EMI Calculator, Loan Applications, Term Agreement & Receipt Download
router.get('/emi/settings', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const settings = await getEmiSettings();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ message: 'Failed to load EMI settings' });
  }
});

router.post('/emi/calculate', authenticateToken, authorizeRole(['customer']), validateBody(emiCalculateSchema), async (req, res) => {
  try {
    const settings = await getEmiSettings();
    const { solarCost = 0, downPayment = 0, loanAmount, annualInterestRate, emiDuration, startDate } = req.body;
    const requestedRate = Number(annualInterestRate);
    if (requestedRate > settings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Annual interest rate (${requestedRate}%) cannot exceed the permitted maximum of ${settings.maxAnnualInterestRate}% per annum.`
      });
    }
    const summary = calculateAnnualLoanSummary({
      solarCost,
      downPayment,
      loanAmount,
      annualInterestRate: requestedRate,
      durationMonths: Number(emiDuration),
      startDate
    });
    res.json({ success: true, summary, maxAnnualInterestRate: settings.maxAnnualInterestRate });
  } catch (err) {
    res.status(400).json({ message: err.message || 'Invalid EMI calculation inputs' });
  }
});

router.get('/loan-applications', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const apps = await db.find('loan_applications', { customerId: req.user.customerId });
    apps.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json(apps);
  } catch (err) {
    res.status(500).json({ message: 'Failed to load loan applications' });
  }
});

router.post('/loan-applications', authenticateToken, authorizeRole(['customer']), validateBody(loanApplicationCreateSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer record not found' });

    const settings = await getEmiSettings();
    const requestedRate = Number(req.body.annualInterestRate);
    if (requestedRate > settings.maxAnnualInterestRate) {
      return res.status(400).json({
        message: `Requested rate ${requestedRate}% p.a. exceeds maximum allowed limit of ${settings.maxAnnualInterestRate}% p.a.`
      });
    }

    const summary = calculateAnnualLoanSummary({
      solarCost: req.body.solarCost,
      downPayment: req.body.downPayment || 0,
      loanAmount: req.body.loanAmount,
      annualInterestRate: requestedRate,
      durationMonths: Number(req.body.emiDuration),
      startDate: req.body.preferredStartDate || new Date().toISOString().split('T')[0]
    });

    const applicationId = `APP-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;
    const nowIso = new Date().toISOString();

    const record = await db.create('loan_applications', {
      applicationId,
      customerId,
      customerName: customer.fullName,
      mobileNumber: customer.mobileNumber,
      solarCost: summary.solarCost,
      downPayment: summary.downPayment,
      loanAmount: summary.principal,
      annualInterestRate: summary.annualInterestRate,
      emiDuration: summary.durationMonths,
      monthlyEmi: summary.monthlyEmi,
      totalInterest: summary.totalInterest,
      totalRepayment: summary.totalRepayment,
      preferredStartDate: req.body.preferredStartDate || new Date().toISOString().split('T')[0],
      customerAgreed: true,
      customerAgreedAt: nowIso,
      batteryFreeSolar: true,
      remarks: req.body.remarks || '',
      status: 'Pending Owner Approval',
      createdAt: nowIso,
      updatedAt: nowIso
    });

    await db.create('notifications', {
      role: 'admin',
      customerId,
      type: 'LOAN_APPLICATION_SUBMITTED',
      title: 'New Solar Loan Application',
      message: `${customer.fullName} (${customerId}) applied for ₹${summary.principal.toLocaleString('en-IN')} at ${summary.annualInterestRate}% p.a. (${summary.durationMonths} months). Monthly EMI: ₹${summary.monthlyEmi.toLocaleString('en-IN')}.`,
      read: false,
      createdAt: nowIso
    });

    res.status(201).json({
      success: true,
      message: 'Solar loan application submitted with your confirmed rate agreement. Awaiting Owner review.',
      application: record,
      summary
    });
  } catch (err) {
    console.error('Customer loan application error:', err);
    res.status(400).json({ message: err.message || 'Failed to submit loan application' });
  }
});

router.post('/loan-agreement', authenticateToken, authorizeRole(['customer']), validateBody(customerLoanAgreementSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const pending = customer.pendingTermRevision;
    if (!pending || pending.status !== 'Pending Customer Agreement') {
      return res.status(400).json({ message: 'No pending loan term revision found for your agreement.' });
    }
    if (req.body.revisionId && pending.revisionId !== req.body.revisionId) {
      return res.status(400).json({ message: 'Revision ID mismatch. Please refresh and review the latest proposed terms.' });
    }

    const summary = calculateAnnualLoanSummary({
      solarCost: pending.solarCost ?? customer.solarCost ?? 0,
      downPayment: pending.downPayment ?? customer.downPayment ?? 0,
      loanAmount: pending.loanAmount,
      annualInterestRate: pending.annualInterestRate,
      durationMonths: pending.emiDuration,
      startDate: pending.startDate || customer.loanStartDate || new Date().toISOString().split('T')[0]
    });

    const paidEmis = (customer.emiSchedule || []).filter((e) => e.status === 'Paid');
    const updatedSchedule = summary.schedule.map((row) => {
      const existingPaid = paidEmis.find((p) => Number(p.emiNumber) === Number(row.emiNumber));
      return existingPaid ? existingPaid : row;
    });

    const nowIso = new Date().toISOString();
    const updatedCustomer = recalculateCustomerEmiStatus({
      ...customer,
      downPayment: summary.downPayment,
      loanAmount: summary.principal,
      interestRate: summary.annualInterestRate,
      annualInterestRate: summary.annualInterestRate,
      interestRateType: 'annual',
      emiDuration: summary.durationMonths,
      monthlyEmi: summary.monthlyEmi,
      emiSchedule: updatedSchedule,
      pendingTermRevision: null,
      lastAgreedTermsAt: nowIso,
      agreementHistory: [
        ...(Array.isArray(customer.agreementHistory) ? customer.agreementHistory : []),
        {
          revisionId: pending.revisionId,
          annualInterestRate: summary.annualInterestRate,
          loanAmount: summary.principal,
          emiDuration: summary.durationMonths,
          monthlyEmi: summary.monthlyEmi,
          proposedBy: pending.proposedBy,
          reason: pending.reason,
          customerAgreedAt: nowIso,
          customerRemarks: req.body.remarks || 'Agreed via Customer Portal'
        }
      ]
    }, new Date());

    await db.updateOne('customers', { _id: customer._id }, updatedCustomer);
    await db.create('audit_logs', {
      action: 'CUSTOMER_AGREED_LOAN_TERMS',
      adminUser: customerId,
      targetCustomerId: customerId,
      details: { revisionId: pending.revisionId, annualInterestRate: summary.annualInterestRate, monthlyEmi: summary.monthlyEmi },
      timestamp: nowIso
    });
    await db.create('notifications', {
      role: 'admin',
      customerId,
      type: 'LOAN_TERMS_AGREED',
      title: 'Customer Confirmed Loan Terms',
      message: `${customer.fullName} (${customerId}) explicitly agreed to updated terms: ${summary.annualInterestRate}% p.a., ${summary.durationMonths} months (EMI ₹${summary.monthlyEmi.toLocaleString('en-IN')}).`,
      read: false,
      createdAt: nowIso
    });

    res.json({
      success: true,
      message: 'New solar loan terms confirmed and activated.',
      customer: updatedCustomer
    });
  } catch (err) {
    console.error('Customer loan agreement error:', err);
    res.status(400).json({ message: err.message || 'Failed to confirm loan terms' });
  }
});

router.get('/payments/:receiptId/receipt', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { receiptId } = req.params;
    const customer = await db.findOne('customers', { customerId });
    if (!customer) return res.status(404).json({ message: 'Customer not found' });

    const customerPayments = await db.find('payments', { customerId });
    let payment = customerPayments.find(
      (p) => p.receiptId === receiptId || p._id === receiptId
    );

    if (!payment && String(receiptId).startsWith('EMI-')) {
      const emiNum = Number(String(receiptId).replace('EMI-', ''));
      const paidEmi = (customer.emiSchedule || []).find(
        (e) => Number(e.emiNumber) === emiNum && e.status === 'Paid'
      );
      if (paidEmi) {
        payment = {
          receiptId: `REC-${customerId}-E${emiNum}`,
          customerId,
          customerName: customer.fullName,
          emiNumber: emiNum,
          paymentDate: paidEmi.paidDate || paidEmi.dueDate,
          paidAmount: Number(paidEmi.paidAmount || paidEmi.emiAmount || 0),
          baseEmiAmount: Number(paidEmi.emiAmount || 0),
          principalPaid: Number(paidEmi.principalPaid || 0),
          interestPaid: Number(paidEmi.interestPaid || 0),
          lateFeePaid: Number(paidEmi.lateFee || 0),
          utrNumber: paidEmi.utrNumber || '',
          paymentReference: paidEmi.paymentReference || `MRS-${customerId}-E${emiNum}`,
          status: 'Paid & Verified',
          remarks: paidEmi.remarks || 'Verified EMI payment'
        };
      }
    }

    if (!payment) {
      return res.status(404).json({ message: 'Verified receipt not found for your account' });
    }

    const html = renderDownloadableReceiptHtml({ payment, customer });
    if (String(req.query.download || '') === '1' || String(req.query.format || '').toLowerCase() === 'html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="MRS-SOLAR-Receipt-${payment.receiptId}.html"`);
      return res.send(html);
    }

    res.json({ receipt: payment, html });
  } catch (err) {
    console.error('Customer receipt download error:', err);
    res.status(500).json({ message: 'Failed to load payment receipt' });
  }
});

export default router;
