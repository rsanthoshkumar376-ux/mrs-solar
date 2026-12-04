import { db } from '../database/db.js';
import { recalculateCustomerEmiStatus } from './calculations.js';
import { sendDueReminderEmail, sendOverdueReminderEmail } from './email.js';
import { evaluateScheduledPayrollCycle } from './salaryPerformanceEngine.js';

/**
 * Returns Indian Standard Time (IST, UTC+5:30) calendar date string in YYYY-MM-DD format.
 * This guarantees consistent calendar dates regardless of server host UTC offset.
 *
 * @param {Date} date - Input date
 * @returns {string} Date string (e.g. '2026-10-11')
 */
export function getISTDateString(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
  } catch (e) {
    const utc = date.getTime() + (date.getTimezoneOffset() * 60000);
    const ist = new Date(utc + (330 * 60000));
    return ist.toISOString().split('T')[0];
  }
}

/**
 * Checks all customers, updates overdue penalties, and triggers alerts.
 * Runs at midnight or when manual/external action is triggered.
 *
 * Idempotency guarantees:
 * 1. Checks `audit_runs` collection by calendar date in IST. If an audit has already completed for that date and `!force`, execution is safely skipped.
 * 2. Deduplicates all notifications (3-day reminders, due-today reminders, overdue alerts, completion alerts) before insertion.
 * 3. Never duplicates late fee charges or alert notifications when called multiple times on the same date.
 *
 * @param {Date} checkDate - Reference date for audit (default: current date/time)
 * @param {Object} options - { force: boolean, triggeredBy: string }
 * @returns {Promise<Object>} Summary of audit execution
 */
export async function runDailyInterestAndPenaltyCheck(checkDate = new Date(), options = {}) {
  const force = Boolean(options.force);
  const triggeredBy = options.triggeredBy || 'internal-scheduler';
  const onlyCustomerId = options.onlyCustomerId ? String(options.onlyCustomerId) : null;
  const auditDate = getISTDateString(checkDate);

  console.log(`[Scheduler] Initiating daily audit for date: ${auditDate} (Triggered by: ${triggeredBy}, Force: ${force})`);

  // Idempotency check: Skip duplicate execution if already successfully run today unless force=true
  if (!force) {
    const existingRun = await db.findOne('audit_runs', { auditDate, status: 'SUCCESS' });
    if (existingRun) {
      console.log(`[Scheduler] Audit for ${auditDate} has already completed successfully (Run ID: ${existingRun._id}). Skipping duplicate execution.`);
      return {
        success: true,
        alreadyRun: true,
        auditDate,
        message: `Midnight audit for ${auditDate} has already completed successfully. Duplicate execution skipped to preserve idempotency.`,
        lastRun: existingRun
      };
    }
  }

  const startTime = Date.now();
  const runRecord = await db.create('audit_runs', {
    auditDate,
    startedAt: new Date().toISOString(),
    status: 'IN_PROGRESS',
    triggeredBy,
    force
  });

  try {
    const [rawCustomers, existingNotifications] = await Promise.all([
      db.find('customers'),
      db.find('notifications')
    ]);
    const customers = onlyCustomerId
      ? rawCustomers.filter((c) => c.customerId === onlyCustomerId || c._id === onlyCustomerId)
      : rawCustomers;
    const seenNotifKeys = new Set(
      (existingNotifications || []).map((n) => `${n.customerId || ''}|${n.type || ''}|${n.emiNumber ?? ''}`)
    );
    let updatedCount = 0;
    let totalNotificationsCreated = 0;
    let totalPenaltiesCalculated = 0;

    for (const customer of customers) {
      if (customer.loanStatus === 'Completed') continue;

      const prevLateFee = Number(customer.latePaymentCharges) || 0;

      // On-Demand Calculation: compute penalties in-memory without daily DB writes
      const evaluatedCustomer = recalculateCustomerEmiStatus({ ...customer }, checkDate);
      const newLateFee = Number(evaluatedCustomer.latePaymentCharges) || 0;
      if (newLateFee > prevLateFee) {
        totalPenaltiesCalculated += (newLateFee - prevLateFee);
      }
      updatedCount++;

      // Generate strictly deduplicated notifications keyed by customer.customerId (e.g. SOL-1001)
      const targetCustomerId = customer.customerId || customer._id;
      const notifCount = await processCustomerNotifications(targetCustomerId, customer, evaluatedCustomer, checkDate, seenNotifKeys);
      totalNotificationsCreated += notifCount;
    }

    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startTime;

    await db.updateOne('audit_runs', { _id: runRecord._id }, {
      status: 'SUCCESS',
      completedAt,
      durationMs,
      checkedCount: updatedCount,
      notificationsCreated: totalNotificationsCreated,
      totalPenaltiesCalculated: Math.round(totalPenaltiesCalculated * 100) / 100
    });

    console.log(`[Scheduler] Completed daily audit for ${auditDate} in ${durationMs}ms: ${updatedCount} customers checked, ${totalNotificationsCreated} notifications created.`);

    // Trigger automated payroll cut-off reminders / draft preparation safely
    await evaluateScheduledPayrollCycle(checkDate).catch((pErr) =>
      console.warn('[Scheduler] Payroll schedule evaluation skipped:', pErr?.message)
    );

    return {
      success: true,
      alreadyRun: false,
      auditDate,
      runId: runRecord._id,
      checkedCount: updatedCount,
      notificationsCreated: totalNotificationsCreated,
      durationMs,
      triggeredBy
    };
  } catch (error) {
    console.error(`[Scheduler] Daily audit failed for ${auditDate}:`, error);
    await db.updateOne('audit_runs', { _id: runRecord._id }, {
      status: 'FAILED',
      failedAt: new Date().toISOString(),
      error: error.message
    }).catch(() => {});
    throw error;
  }
}

/**
 * Generates notification logs and sends email alerts for customers.
 * Every notification type is strictly deduplicated against the database
 * to guarantee that multiple runs on the same day never produce duplicate alerts.
 *
 * @returns {Promise<number>} Number of newly created notifications
 */
async function processCustomerNotifications(customerId, oldCustomer, newCustomer, checkDate, seenNotifKeys = null) {
  let createdCount = 0;
  const todayStr = getISTDateString(checkDate);

  const hasNotif = async (type, emiNumber = undefined) => {
    const key = `${customerId}|${type}|${emiNumber ?? ''}`;
    if (seenNotifKeys) {
      return seenNotifKeys.has(key);
    }
    const q = emiNumber !== undefined ? { customerId, type, emiNumber } : { customerId, type };
    return Boolean(await db.findOne('notifications', q));
  };

  const markNotifSeen = (type, emiNumber = undefined) => {
    if (seenNotifKeys) {
      seenNotifKeys.add(`${customerId}|${type}|${emiNumber ?? ''}`);
    }
  };

  const shiftIstDays = (days) => {
    const shifted = new Date(checkDate.getTime() + days * 24 * 60 * 60 * 1000);
    return getISTDateString(shifted);
  };

  const tomorrowStr = shiftIstDays(1);
  const threeDaysLaterStr = shiftIstDays(3);
  const sevenDaysLaterStr = shiftIstDays(7);

  // Check EMIs in schedule
  for (const emi of Array.isArray(newCustomer?.emiSchedule) ? newCustomer.emiSchedule : []) {
    if (emi.status === 'Paid') continue;

    // 0. EMI due in 7 days → Customer Reminder (notification + email)
    if (emi.dueDate === sevenDaysLaterStr) {
      if (!(await hasNotif('EMI_Reminder_7d', emi.emiNumber))) {
        await db.create('notifications', {
          customerId,
          role: 'customer',
          title: 'Upcoming EMI Notice (7 Days)',
          message: `Advance reminder: Your EMI #${emi.emiNumber} of ₹${emi.emiAmount.toLocaleString('en-IN')} is due in 7 days on ${emi.dueDate}.`,
          type: 'EMI_Reminder_7d',
          emiNumber: emi.emiNumber,
          read: false
        });
        markNotifSeen('EMI_Reminder_7d', emi.emiNumber);
        createdCount++;

        if (newCustomer.email && process.env.NODE_ENV !== 'test') {
          sendDueReminderEmail(newCustomer, emi, {
            daysUntilDue: 7,
            idempotencyKey: `due7d:${customerId}:${emi.emiNumber}:${emi.dueDate}`
          }).catch(err =>
            console.warn(`[Email] 7-day reminder failed for ${newCustomer.customerId}:`, err.message)
          );
        }
      }
    }

    // 1. EMI due in 3 days → Customer Reminder (notification + email)
    if (emi.dueDate === threeDaysLaterStr) {
      if (!(await hasNotif('EMI_Reminder_3d', emi.emiNumber))) {
        await db.create('notifications', {
          customerId,
          role: 'customer',
          title: 'Upcoming EMI Reminder',
          message: `Your EMI #${emi.emiNumber} of ₹${emi.emiAmount.toLocaleString('en-IN')} is due in 3 days on ${emi.dueDate}. Please arrange payment in advance.`,
          type: 'EMI_Reminder_3d',
          emiNumber: emi.emiNumber,
          read: false
        });
        markNotifSeen('EMI_Reminder_3d', emi.emiNumber);
        createdCount++;

        // Send 3-day advance email reminder
        if (newCustomer.email && process.env.NODE_ENV !== 'test') {
          sendDueReminderEmail(newCustomer, emi, {
            daysUntilDue: 3,
            idempotencyKey: `due3d:${customerId}:${emi.emiNumber}:${emi.dueDate}`
          }).catch(err =>
            console.warn(`[Email] 3-day reminder failed for ${newCustomer.customerId}:`, err.message)
          );
        }
      }
    }

    // 2. EMI due today → Send "Due Today" email to customer + notify admin
    if (emi.dueDate === todayStr) {
      if (!(await hasNotif('EMI_Due_Today', emi.emiNumber))) {
        await db.create('notifications', {
          customerId,
          role: 'customer',
          title: '⚠️ EMI Due Today',
          message: `Your EMI #${emi.emiNumber} of ₹${emi.emiAmount.toLocaleString('en-IN')} is due TODAY (${emi.dueDate}). Please pay immediately to avoid late penalty.`,
          type: 'EMI_Due_Today',
          emiNumber: emi.emiNumber,
          read: false
        });
        markNotifSeen('EMI_Due_Today', emi.emiNumber);
        createdCount++;

        // Send "Due Today" email directly to customer's Gmail
        if (newCustomer.email && process.env.NODE_ENV !== 'test') {
          sendDueReminderEmail(newCustomer, emi, {
            daysUntilDue: 0,
            idempotencyKey: `due0d:${customerId}:${emi.emiNumber}:${emi.dueDate}`
          }).catch(err =>
            console.warn(`[Email] Due-today email failed for ${newCustomer.customerId}:`, err.message)
          );
        }
      }
    }

    // 3. EMI due tomorrow → Owner/admin notification
    if (emi.dueDate === tomorrowStr) {
      if (!(await hasNotif('Owner_Due_Tomorrow', emi.emiNumber))) {
        await db.create('notifications', {
          role: 'admin',
          customerId,
          title: 'EMI Due Tomorrow',
          message: `EMI #${emi.emiNumber} for ${newCustomer.fullName} (ID: ${newCustomer.customerId}) is due tomorrow on ${emi.dueDate}.`,
          type: 'Owner_Due_Tomorrow',
          emiNumber: emi.emiNumber,
          read: false
        });
        markNotifSeen('Owner_Due_Tomorrow', emi.emiNumber);
        createdCount++;
      }
    }

    // 4. Overdue → Customer & Admin notifications (strictly deduplicated)
    if (emi.status === 'Overdue') {
      const diffTime = checkDate.getTime() - new Date(emi.dueDate).getTime();
      const daysOverdue = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));

      if (daysOverdue > 0) {
        const custType = `Customer_Overdue_${daysOverdue}d`;
        if (!(await hasNotif(custType, emi.emiNumber))) {
          await db.create('notifications', {
            customerId,
            role: 'customer',
            title: 'Overdue EMI Alert',
            message: `Your EMI #${emi.emiNumber} of ₹${emi.emiAmount.toLocaleString('en-IN')} is late by ${daysOverdue} days. Late penalty: ₹${emi.lateFee.toLocaleString('en-IN')}.`,
            type: custType,
            emiNumber: emi.emiNumber,
            read: false
          });
          markNotifSeen(custType, emi.emiNumber);
          createdCount++;

          if (newCustomer.email && process.env.NODE_ENV !== 'test' && (daysOverdue === 1 || daysOverdue % 3 === 0)) {
            sendOverdueReminderEmail(newCustomer, emi, {
              daysOverdue,
              idempotencyKey: `overdue:${customerId}:${emi.emiNumber}:${daysOverdue}d`
            }).catch(err =>
              console.warn(`[Email] Overdue alert failed for ${newCustomer.customerId}:`, err.message)
            );
          }
        }

        const ownerType = `Owner_Overdue_${daysOverdue}d`;
        if (!(await hasNotif(ownerType, emi.emiNumber))) {
          await db.create('notifications', {
            role: 'admin',
            customerId,
            title: 'Customer Overdue Alert',
            message: `Customer ${newCustomer.fullName} (ID: ${newCustomer.customerId}) is overdue on EMI #${emi.emiNumber} by ${daysOverdue} days. Late fee: ₹${emi.lateFee.toLocaleString('en-IN')}.`,
            type: ownerType,
            emiNumber: emi.emiNumber,
            read: false
          });
          markNotifSeen(ownerType, emi.emiNumber);
          createdCount++;
        }
      }
    }
  }

  // 5. Loan completion notification (strictly deduplicated)
  if (oldCustomer.loanStatus !== 'Completed' && newCustomer.loanStatus === 'Completed') {
    const custCompExists = await db.findOne('notifications', {
      customerId,
      type: 'Loan_Completed_Cust'
    });
    if (!custCompExists) {
      await db.create('notifications', {
        customerId,
        role: 'customer',
        title: 'Congratulations! Loan Completed',
        message: `Your Solar Panel installation loan has been fully settled. Thank you for choosing MRS ASSOCIATES!`,
        type: 'Loan_Completed_Cust',
        read: false
      });
      createdCount++;
    }

    const adminCompExists = await db.findOne('notifications', {
      customerId,
      type: 'Loan_Completed_Admin'
    });
    if (!adminCompExists) {
      await db.create('notifications', {
        role: 'admin',
        customerId,
        title: 'Loan Completed',
        message: `Customer ${newCustomer.fullName} (ID: ${newCustomer.customerId}) has successfully paid off their solar installation loan.`,
        type: 'Loan_Completed_Admin',
        read: false
      });
      createdCount++;
    }
  }

  return createdCount;
}
