import express from 'express';
import { db } from '../database/db.js';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { recalculateCustomerEmiStatus } from '../utils/calculations.js';
import { resolveCustomerDocumentUrls, maskAadhaar } from '../utils/storage.js';
import { getActiveUpiAccount } from '../utils/upiConfig.js';
import { calculateSolarStats, getFormattedDate } from '../utils/solarStats.js';
import { enrichCustomerWithSubsidy } from '../utils/subsidyHelper.js';
import { validateBody } from '../middleware/validate.js';
import {
  customerAutopaySchema,
  customerSubmitUtrSchema,
  customerTicketSchema,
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

    res.json({
      ...enrichedCustomer,
      solarStats,
      activeUpi,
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

    const cleanUtr = utrNumber ? String(utrNumber).trim() : '';

    // Stamp requestingEmi and submittedUtr on customer record
    await db.updateOne('customers', { _id: customer._id }, {
      ...customer,
      requestingEmi: Number(emiNumber),
      submittedUtr: cleanUtr,
      submittedUtrAt: new Date().toISOString()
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

// 6. Direct UTR Submission endpoint
router.post('/submit-utr', authenticateToken, authorizeRole(['customer']), validateBody(customerSubmitUtrSchema), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    const { emiNumber, utrNumber, amount } = req.body;

    if (!emiNumber || !utrNumber) {
      return res.status(400).json({ message: 'EMI number and 12-digit UTR number are required' });
    }

    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    const cleanUtr = String(utrNumber).trim();

    await db.updateOne('customers', { _id: customer._id }, {
      ...customer,
      requestingEmi: Number(emiNumber),
      submittedUtr: cleanUtr,
      submittedUtrAt: new Date().toISOString()
    });

    await db.create('notifications', {
      role: 'admin',
      type: 'PAYMENT_SUBMITTED',
      title: 'UPI UTR Submitted for Verification',
      message: `Customer ${customer.fullName} (${customerId}) submitted UPI UTR ${cleanUtr} for EMI #${emiNumber} (₹${amount || 'Due'}).`,
      customerId,
      emiNumber: Number(emiNumber),
      utrNumber: cleanUtr,
      read: false,
      createdAt: new Date().toISOString()
    });

    res.json({
      success: true,
      message: `UPI UTR ${cleanUtr} submitted successfully. Owner/Staff will verify and approve your receipt.`,
      utrNumber: cleanUtr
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

export default router;
