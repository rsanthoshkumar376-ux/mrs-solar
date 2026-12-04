/**
 * Branded MRS SOLAR HTML & Plain-Text Email Templates
 * Theme: Navy Blue (#0b1f3a), Crisp White (#ffffff), Solar Amber/Orange (#f59e0b / #ea580c)
 * Security: Escapes all dynamic inputs and NEVER embeds plain-text passwords.
 */

export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getDefaultBaseUrl(baseUrl) {
  return (baseUrl || process.env.APP_URL || process.env.FRONTEND_URL || 'https://mrs-solar-yj6e.vercel.app').replace(/\/$/, '');
}

function wrapBrandedLayout({
  preheader = 'MRS SOLAR Notification',
  badgeText = 'MRS SOLAR',
  badgeColor = '#f59e0b',
  headerAccent = '#0b1f3a',
  title,
  subtitle,
  bodyHtml,
  footerNote = ''
}) {
  const year = new Date().getFullYear();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:620px;background-color:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #cbd5e1;box-shadow:0 8px 24px rgba(11,31,58,0.10);">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#0b1f3a 0%,${headerAccent} 60%,#1e3a5f 100%);padding:30px 28px;text-align:center;border-bottom:4px solid #f59e0b;">
              <div style="display:inline-block;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.45);color:#fde047;padding:5px 14px;border-radius:999px;font-size:11px;font-weight:800;letter-spacing:1.2px;text-transform:uppercase;margin-bottom:12px;">
                ☀️ MRS SOLAR • ${escapeHtml(badgeText)}
              </div>
              <h1 style="margin:0 0 6px 0;font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-0.3px;">
                ${escapeHtml(title)}
              </h1>
              ${subtitle ? `<p style="margin:0;font-size:13px;color:#cbd5e1;font-weight:500;">${escapeHtml(subtitle)}</p>` : ''}
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:28px 28px 24px 28px;font-size:14px;line-height:1.6;color:#334155;">
              ${bodyHtml}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:#0b1f3a;padding:20px 24px;text-align:center;color:#cbd5e1;font-size:11px;line-height:1.6;">
              ${footerNote ? `<p style="margin:0 0 8px 0;color:#fbbf24;font-weight:600;">${escapeHtml(footerNote)}</p>` : ''}
              <p style="margin:0;font-weight:700;color:#ffffff;">MRS ASSOCIATES &amp; SOLAR SOLUTIONS</p>
              <p style="margin:3px 0 0 0;">Grid-Connected On-Grid Solar • TNEB Net-Metering • PM Surya Ghar Facilitator</p>
              <p style="margin:4px 0 0 0;color:#94a3b8;">Support: <a href="mailto:mrsassociates19@gmail.com" style="color:#fbbf24;text-decoration:none;">mrsassociates19@gmail.com</a> • Helpline: +91 98401 23456 • © ${year}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderKeyValueRows(rows = []) {
  const cleanRows = rows.filter((r) => r && r.value !== undefined && r.value !== null && String(r.value).trim() !== '');
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:6px 16px;margin:18px 0;">
      ${cleanRows
        .map(
          (row, idx) => `
        <tr>
          <td style="padding:10px 4px;font-size:12px;color:#64748b;font-weight:600;${idx < cleanRows.length - 1 ? 'border-bottom:1px dashed #e2e8f0;' : ''}">${escapeHtml(row.label)}</td>
          <td align="right" style="padding:10px 4px;font-size:13px;color:${row.color || '#0b1f3a'};font-weight:700;${row.mono ? 'font-family:Consolas,Monaco,monospace;' : ''}${idx < cleanRows.length - 1 ? 'border-bottom:1px dashed #e2e8f0;' : ''}">${escapeHtml(row.value)}</td>
        </tr>`
        )
        .join('')}
    </table>`;
}

function renderCtaButton(label, href, color = '#ea580c') {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:26px 0;">
      <tr>
        <td align="center">
          <a href="${escapeHtml(href)}" target="_blank" style="display:inline-block;background:linear-gradient(135deg,${color},#f59e0b);color:#ffffff !important;text-decoration:none;padding:13px 30px;border-radius:10px;font-size:14px;font-weight:800;letter-spacing:0.2px;box-shadow:0 4px 14px rgba(234,88,12,0.28);">
            ${escapeHtml(label)}
          </a>
        </td>
      </tr>
    </table>`;
}

export function renderCustomerInvitationTemplate({
  fullName,
  registrationId,
  recipientEmail,
  activationLink,
  invitedByName = 'Operations Team',
  invitedByRole = 'Manager',
  systemCapacity,
  district
}) {
  const subject = `Welcome to MRS SOLAR – Activate Your Customer Account (${registrationId})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:16px;font-weight:700;color:#0b1f3a;">Vanakkam &amp; Welcome, ${escapeHtml(fullName || 'Customer')}!</p>
    <p style="margin:0 0 16px 0;">
      Your rooftop solar customer account has been registered on <strong>MRS SOLAR</strong> by <strong>${escapeHtml(invitedByName)}</strong> (${escapeHtml(invitedByRole)}). Use the secure single-use invitation link below to choose your own User ID and set your private password.
    </p>
    ${renderKeyValueRows([
      { label: 'Portal Role', value: 'Rooftop Solar Consumer', color: '#0d9488' },
      { label: 'Customer ID', value: registrationId, mono: true },
      { label: 'Registered Email', value: recipientEmail },
      { label: 'System Capacity', value: systemCapacity ? `${systemCapacity} kW On-Grid Solar` : '' },
      { label: 'District / Region', value: district || '' },
      { label: 'Invitation Expires', value: '7 Days (Single-Use)', color: '#d97706' }
    ])}
    ${renderCtaButton('Activate My Customer Account →', activationLink)}
    <div style="background-color:#fffbeb;border-left:4px solid #f59e0b;border-radius:0 10px 10px 0;padding:14px 16px;margin:18px 0;font-size:12px;color:#78350f;">
      <strong>Zero Plain-Text Password Policy:</strong> MRS SOLAR never generates or emails passwords. You will create your own confidential password securely inside the activation portal.
    </div>
    <p style="margin:12px 0 0 0;font-size:11px;color:#64748b;word-break:break-all;">
      Direct activation link: <a href="${escapeHtml(activationLink)}" style="color:#0d9488;">${escapeHtml(activationLink)}</a>
    </p>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Activate your MRS SOLAR customer portal account (${registrationId}).`,
      badgeText: 'Customer Onboarding',
      title: 'Customer Portal Invitation',
      subtitle: 'Activate your Solar EMI, Subsidy & Solar Cloud access',
      bodyHtml,
      footerNote: 'Do not share this single-use activation link with anyone.'
    }),
    text: `Vanakkam ${fullName},\n\nYour MRS SOLAR Customer account (${registrationId}) is ready for activation.\nActivate your account and set your own password (no password is ever sent by email):\n${activationLink}\n\nThis link expires in 7 days.`
  };
}

export function renderWorkerInvitationTemplate({
  fullName,
  registrationId,
  recipientEmail,
  activationLink,
  invitedByName = 'Operations Team',
  invitedByRole = 'Manager',
  department = 'Rooftop Solar Installation',
  designation = 'Field Solar Technician'
}) {
  const subject = `Welcome to MRS SOLAR Workforce – Activate Your Staff Account (${registrationId})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:16px;font-weight:700;color:#0b1f3a;">Vanakkam &amp; Welcome Aboard, ${escapeHtml(fullName || 'Team Member')}!</p>
    <p style="margin:0 0 16px 0;">
      <strong>${escapeHtml(invitedByName)}</strong> (${escapeHtml(invitedByRole)}) has onboarded you to the <strong>MRS SOLAR Workforce Portal</strong>. Complete your account activation below to choose your User ID and private password for field installation tasks and attendance.
    </p>
    ${renderKeyValueRows([
      { label: 'Workforce Role', value: designation || 'Field Solar Technician', color: '#0d9488' },
      { label: 'Employee ID', value: registrationId, mono: true },
      { label: 'Department', value: department },
      { label: 'Work Email', value: recipientEmail },
      { label: 'Invitation Expires', value: '7 Days (Single-Use)', color: '#d97706' }
    ])}
    ${renderCtaButton('Activate Workforce Account →', activationLink, '#0b1f3a')}
    <div style="background-color:#fffbeb;border-left:4px solid #f59e0b;border-radius:0 10px 10px 0;padding:14px 16px;margin:18px 0;font-size:12px;color:#78350f;">
      <strong>Account Security Guarantee:</strong> No plain-text password is ever emailed. Set your own strong password securely using the activation link above.
    </div>
    <p style="margin:12px 0 0 0;font-size:11px;color:#64748b;word-break:break-all;">
      Direct activation link: <a href="${escapeHtml(activationLink)}" style="color:#0d9488;">${escapeHtml(activationLink)}</a>
    </p>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Activate your MRS SOLAR workforce account (${registrationId}).`,
      badgeText: 'Workforce Onboarding',
      title: 'Workforce Portal Invitation',
      subtitle: 'Field Installation, Milestone Tracking & Attendance Access',
      bodyHtml,
      footerNote: 'Do not share this single-use onboarding link with anyone.'
    }),
    text: `Welcome ${fullName},\n\nYour MRS SOLAR Workforce account (${registrationId}) has been created by ${invitedByName}.\nActivate your account and choose your own password:\n${activationLink}\n\nThis link expires in 7 days.`
  };
}

export function renderAccountActivatedTemplate({
  fullName,
  username,
  category = 'Customer',
  baseUrl = null
}) {
  const loginLink = `${getDefaultBaseUrl(baseUrl)}/login`;
  const subject = `Account Activated Successfully – MRS SOLAR (${username})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:16px;font-weight:700;color:#0b1f3a;">Account Ready, ${escapeHtml(fullName || username)}!</p>
    <p style="margin:0 0 16px 0;">
      Your MRS SOLAR <strong>${escapeHtml(category)}</strong> account has been verified and activated successfully. For your security, your chosen password is stored exclusively as an encrypted hash and is never shown here.
    </p>
    ${renderKeyValueRows([
      { label: 'Portal Category', value: `${category} Portal`, color: '#0d9488' },
      { label: 'Confirmed User ID', value: username, mono: true },
      { label: 'Account Status', value: 'Active & Verified', color: '#059669' }
    ])}
    ${renderCtaButton('Sign In to MRS SOLAR →', loginLink, '#0d9488')}
    <p style="margin:12px 0 0 0;font-size:12px;color:#64748b;">
      If you did not complete this activation, contact MRS SOLAR Support immediately at mrsassociates19@gmail.com.
    </p>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Your MRS SOLAR ${category} account (${username}) is now active.`,
      badgeText: 'Account Verified',
      title: 'Account Activated Successfully',
      subtitle: `MRS SOLAR ${category} Portal Access Ready`,
      bodyHtml
    }),
    text: `Hello ${fullName},\n\nYour MRS SOLAR ${category} account is now active.\nUser ID: ${username}\nSign in at: ${loginLink}`
  };
}

export function renderPasswordResetTemplate({
  fullName,
  username,
  resetLink,
  expiresInLabel = '1 hour'
}) {
  const subject = `MRS SOLAR – Password Reset Request (${username})`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:16px;font-weight:700;color:#0b1f3a;">Hello ${escapeHtml(fullName || username)},</p>
    <p style="margin:0 0 16px 0;">
      We received a request to reset the password for your MRS SOLAR account. Click the button below to choose a new password securely. This link is single-use and valid for <strong>${escapeHtml(expiresInLabel)}</strong>.
    </p>
    ${renderKeyValueRows([
      { label: 'Account User ID', value: username, mono: true },
      { label: 'Link Validity', value: `${expiresInLabel} (Single-Use)`, color: '#d97706' }
    ])}
    ${renderCtaButton('Reset My Password →', resetLink)}
    <div style="background-color:#f8fafc;border-left:4px solid #0b1f3a;border-radius:0 10px 10px 0;padding:12px 16px;font-size:12px;color:#475569;">
      Did not request this reset? You can safely ignore this message — your existing password has not changed.
    </div>
    <p style="margin:12px 0 0 0;font-size:11px;color:#64748b;word-break:break-all;">
      Reset URL: <a href="${escapeHtml(resetLink)}" style="color:#0d9488;">${escapeHtml(resetLink)}</a>
    </p>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Password reset request for your MRS SOLAR account (${username}).`,
      badgeText: 'Security Verification',
      title: 'Password Reset Request',
      subtitle: 'Secure single-use link to set a new password',
      bodyHtml,
      footerNote: 'MRS SOLAR never sends temporary plain-text passwords.'
    }),
    text: `Hello ${fullName || username},\n\nUse this single-use link (valid ${expiresInLabel}) to reset your MRS SOLAR password:\n${resetLink}\n\nIf you did not request this, ignore this email.`
  };
}

export function renderPasswordChangedTemplate({ fullName, username, changedAtIst }) {
  const subject = `Security Alert: Your MRS SOLAR Password Was Updated`;
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:16px;font-weight:700;color:#0b1f3a;">Hello ${escapeHtml(fullName || username)},</p>
    <p style="margin:0 0 16px 0;">
      Your password for the MRS SOLAR portal was updated successfully.
    </p>
    ${renderKeyValueRows([
      { label: 'User ID', value: username, mono: true },
      { label: 'Changed At', value: `${changedAtIst} IST` },
      { label: 'Security Status', value: 'Completed', color: '#059669' }
    ])}
    <div style="background-color:#fef2f2;border-left:4px solid #dc2626;border-radius:0 10px 10px 0;padding:12px 16px;font-size:12px;color:#991b1b;">
      If you did not authorize this change, use <strong>Forgot Password</strong> immediately and notify MRS SOLAR Support at mrsassociates19@gmail.com.
    </div>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Security notice: Password changed for MRS SOLAR user ${username}.`,
      badgeText: 'Account Security',
      title: 'Password Updated',
      subtitle: 'Account credential confirmation notice',
      bodyHtml
    }),
    text: `Hello ${fullName || username},\n\nYour MRS SOLAR account (${username}) password was changed on ${changedAtIst} IST.\nIf unauthorized, reset your password immediately.`
  };
}

export function renderPaymentReceiptTemplate({
  customer,
  payment,
  paidAmount,
  emiAmount,
  lateFee = 0,
  interest = 0,
  principal = 0,
  referralDiscountApplied = 0,
  netPaidByCustomer = null
}) {
  const subject = `Official Payment Receipt: EMI #${payment.emiNumber} - ₹${paidAmount.toLocaleString('en-IN')} [${payment.receiptId}]`;
  const rows = [
    { label: 'Receipt ID', value: payment.receiptId, mono: true },
    { label: 'Customer ID', value: customer?.customerId || payment.customerId, mono: true },
    { label: 'Installment', value: `EMI #${payment.emiNumber}` },
    { label: 'Payment Date', value: payment.paymentDate },
    { label: 'Base Installment', value: `₹${emiAmount.toLocaleString('en-IN')}` },
    { label: 'Principal Component', value: `₹${principal.toLocaleString('en-IN')}` },
    { label: 'Interest Component', value: `₹${interest.toLocaleString('en-IN')}` }
  ];
  if (lateFee > 0) {
    rows.push({ label: 'Late Penalty Fee', value: `₹${lateFee.toLocaleString('en-IN')}`, color: '#dc2626' });
  }
  if (referralDiscountApplied > 0) {
    rows.push({ label: 'Referral EMI Discount', value: `-₹${referralDiscountApplied.toLocaleString('en-IN')}`, color: '#059669' });
    if (netPaidByCustomer !== null && netPaidByCustomer !== undefined) {
      rows.push({ label: 'Net Paid by Customer', value: `₹${Number(netPaidByCustomer).toLocaleString('en-IN')}` });
    }
  }
  if (payment.utrNumber) {
    rows.push({ label: 'UPI UTR Reference', value: payment.utrNumber, mono: true });
  }
  rows.push({ label: 'Payment Remarks', value: payment.remarks || 'Verified EMI Payment' });

  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:15px;">Dear <strong>${escapeHtml(customer?.fullName || 'Customer')}</strong>,</p>
    <p style="margin:0 0 18px 0;">Your solar installment payment has been verified and recorded on MRS SOLAR.</p>
    <div style="background:#f8fafc;border:2px dashed #0b1f3a;border-radius:14px;padding:18px;text-align:center;margin:16px 0;">
      <div style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase;letter-spacing:0.8px;">Total EMI Settled</div>
      <div style="font-size:30px;font-weight:900;color:#0b1f3a;margin:6px 0;">₹${paidAmount.toLocaleString('en-IN')}</div>
      <span style="display:inline-block;background:#dcfce7;color:#166534;padding:3px 12px;border-radius:999px;font-size:11px;font-weight:800;">PAID &amp; VERIFIED</span>
    </div>
    ${renderKeyValueRows(rows)}
    <p style="margin:12px 0 0 0;font-size:12px;color:#64748b;">Please retain this official electronic receipt for your records.</p>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Official MRS SOLAR Receipt ${payment.receiptId} for EMI #${payment.emiNumber}.`,
      badgeText: `Receipt • ${payment.receiptId}`,
      title: 'Official Payment Receipt',
      subtitle: 'Solar Panel Financing & Loan Management System',
      bodyHtml
    }),
    text: `MRS SOLAR Official Payment Receipt (${payment.receiptId})\nCustomer: ${customer?.fullName || 'Customer'} (${customer?.customerId || payment.customerId})\nEMI #${payment.emiNumber}\nAmount: Rs.${paidAmount}\nDate: ${payment.paymentDate}\nStatus: PAID & VERIFIED`
  };
}

export function renderEmiDueReminderTemplate({ customer, emi, emiAmount, daysUntilDue, isToday }) {
  const subject = isToday
    ? `⚠️ EMI #${emi.emiNumber} Due TODAY — ₹${emiAmount.toLocaleString('en-IN')} | MRS SOLAR`
    : `📅 EMI Reminder: ₹${emiAmount.toLocaleString('en-IN')} due in ${daysUntilDue} day${daysUntilDue !== 1 ? 's' : ''} (EMI #${emi.emiNumber}) | MRS SOLAR`;

  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:15px;">Dear <strong>${escapeHtml(customer.fullName)}</strong>,</p>
    <p style="margin:0 0 16px 0;">
      ${
        isToday
          ? `Your solar loan installment <strong>EMI #${escapeHtml(emi.emiNumber)}</strong> is due <strong>TODAY</strong>.`
          : `Friendly reminder: your solar installment <strong>EMI #${escapeHtml(emi.emiNumber)}</strong> is due in <strong>${escapeHtml(daysUntilDue)} day${daysUntilDue !== 1 ? 's' : ''}</strong> on <strong>${escapeHtml(emi.dueDate)}</strong>.`
      }
    </p>
    <div style="background:#fffbeb;border:2px dashed #f59e0b;border-radius:14px;padding:18px;text-align:center;margin:16px 0;">
      <div style="font-size:11px;font-weight:700;color:#92400e;text-transform:uppercase;">Amount Due (EMI #${escapeHtml(emi.emiNumber)})</div>
      <div style="font-size:30px;font-weight:900;color:#b45309;margin:6px 0;">₹${emiAmount.toLocaleString('en-IN')}</div>
    </div>
    ${renderKeyValueRows([
      { label: 'Customer ID', value: customer.customerId, mono: true },
      { label: 'Installment', value: `EMI #${emi.emiNumber}` },
      { label: 'Due Date', value: emi.dueDate, color: isToday ? '#dc2626' : '#d97706' }
    ])}
    <div style="background:#fefce8;border-left:4px solid #eab308;border-radius:0 10px 10px 0;padding:12px 16px;font-size:12px;color:#713f12;">
      Pay on time via your MRS SOLAR portal to avoid the 1%/day late penalty charge.
    </div>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `EMI #${emi.emiNumber} (Rs.${emiAmount}) due ${isToday ? 'today' : `on ${emi.dueDate}`}.`,
      badgeText: isToday ? 'EMI Due Today' : `Due in ${daysUntilDue}d`,
      headerAccent: isToday ? '#7f1d1d' : '#1e3a5f',
      title: 'EMI Installment Reminder',
      subtitle: 'On-Time Repayment Notice',
      bodyHtml
    }),
    text: `Dear ${customer.fullName},\n\nYour MRS SOLAR EMI #${emi.emiNumber} of Rs.${emiAmount} is due ${isToday ? 'TODAY' : `on ${emi.dueDate}`}.\nPlease pay via the customer portal.`
  };
}

export function renderInstallationUpdateTemplate({
  customer,
  project = {},
  stageTitle,
  milestoneStatus = 'Updated',
  completionPct = 0,
  updateSummary = '',
  updatedBy = 'MRS SOLAR Field Team',
  baseUrl = null
}) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(completionPct) || 0)));
  const portalLink = `${getDefaultBaseUrl(baseUrl)}/dashboard`;
  const customerId = customer?.customerId || project?.customerId || '';
  const projectId = project?.projectId || customerId || 'SOLAR-PRJ';
  const capacityKw = project?.capacityKWp || project?.capacityKw || customer?.solarCapacity || '';
  const siteAddress = project?.siteAddress || project?.address || customer?.installationAddress || customer?.address || '';
  const isComplete = String(milestoneStatus).toLowerCase() === 'completed' || pct >= 100;

  const subject = `MRS SOLAR Installation Update: ${stageTitle} (${pct}% Complete) [${projectId}]`;

  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:15px;">Vanakkam <strong>${escapeHtml(customer?.fullName || project?.customerName || 'Customer')}</strong>,</p>
    <p style="margin:0 0 16px 0;">
      Your rooftop grid-connected solar installation has a new milestone update${updateSummary ? `: <strong>${escapeHtml(updateSummary)}</strong>` : '.'}
    </p>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:16px 18px;margin:16px 0;">
      <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;color:#0b1f3a;margin-bottom:8px;">
        <span>Overall Installation Progress</span>
        <span style="color:${isComplete ? '#059669' : '#d97706'};">${pct}%</span>
      </div>
      <div style="width:100%;height:10px;background:#e2e8f0;border-radius:999px;overflow:hidden;">
        <div style="width:${pct}%;height:100%;background:${isComplete ? '#10b981' : 'linear-gradient(90deg,#0b1f3a,#f59e0b)'};"></div>
      </div>
      <div style="margin-top:10px;font-size:12px;color:#475569;">
        <strong>Latest Stage:</strong> ${escapeHtml(stageTitle)} —
        <span style="color:${isComplete ? '#059669' : '#0b1f3a'};font-weight:700;">${escapeHtml(milestoneStatus)}</span>
      </div>
    </div>
    ${renderKeyValueRows([
      { label: 'Project Reference', value: projectId, mono: true },
      { label: 'Customer ID', value: customerId, mono: true },
      { label: 'Solar Capacity', value: capacityKw ? `${capacityKw} kW Grid-Connected` : '' },
      { label: 'Installation Site', value: siteAddress },
      { label: 'Updated By', value: updatedBy }
    ])}
    ${renderCtaButton('View Live Progress in Portal →', portalLink, '#0b1f3a')}
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `Your solar installation reached ${pct}%: ${stageTitle} (${milestoneStatus}).`,
      badgeText: isComplete ? 'Installation Completed' : 'Installation Milestone',
      title: 'Solar Installation Progress Update',
      subtitle: 'Rooftop On-Grid Commissioning & Net-Meter Status',
      bodyHtml
    }),
    text: `Vanakkam ${customer?.fullName || 'Customer'},\n\nInstallation Update (${projectId}): ${stageTitle} [${milestoneStatus}]\nOverall Progress: ${pct}%\n${updateSummary ? `Notes: ${updateSummary}\n` : ''}View portal: ${portalLink}`
  };
}

export function renderAvailabilityAlertTemplate({
  isDown,
  title,
  message,
  label,
  statusText,
  source,
  timestampIso
}) {
  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:15px;font-weight:700;color:${isDown ? '#dc2626' : '#059669'};">
      ${escapeHtml(title)}
    </p>
    <p style="margin:0 0 16px 0;">${escapeHtml(message)}</p>
    ${renderKeyValueRows([
      { label: 'Service Component', value: label },
      { label: 'HTTP Status', value: statusText, mono: true },
      { label: 'Alert Source', value: source },
      { label: 'Timestamp (UTC)', value: timestampIso, mono: true }
    ])}
  `;

  return {
    subject: `${title} | MRS SOLAR Monitoring`,
    html: wrapBrandedLayout({
      preheader: message,
      badgeText: isDown ? 'Downtime Alert' : 'Service Recovered',
      headerAccent: isDown ? '#7f1d1d' : '#065f46',
      title: isDown ? 'Service Downtime Detected' : 'Service Recovered',
      subtitle: 'UptimeRobot & Internal Health Telemetry',
      bodyHtml
    }),
    text: `${title}\n${message}\nComponent: ${label}\nStatus: ${statusText}\nSource: ${source}\nTime: ${timestampIso}`
  };
}

export function renderEmiOverdueTemplate({ customer, emi, emiAmount, lateFee = 0, daysOverdue = 1 }) {
  const totalDue = Math.round((Number(emiAmount || 0) + Number(lateFee || 0)) * 100) / 100;
  const subject = `⚠️ OVERDUE EMI Alert: EMI #${emi.emiNumber} (${daysOverdue}d overdue) — ₹${totalDue.toLocaleString('en-IN')} | MRS SOLAR`;

  const bodyHtml = `
    <p style="margin:0 0 12px 0;font-size:15px;">Dear <strong>${escapeHtml(customer.fullName)}</strong>,</p>
    <p style="margin:0 0 16px 0;">
      Your solar loan installment <strong>EMI #${escapeHtml(emi.emiNumber)}</strong> due on <strong>${escapeHtml(emi.dueDate)}</strong> is currently <strong>${escapeHtml(daysOverdue)} day${daysOverdue !== 1 ? 's' : ''} overdue</strong>.
    </p>
    <div style="background:#fef2f2;border:2px solid #ef4444;border-radius:14px;padding:18px;text-align:center;margin:16px 0;">
      <div style="font-size:11px;font-weight:700;color:#991b1b;text-transform:uppercase;">Total Amount Due Now (EMI + Late Fee)</div>
      <div style="font-size:30px;font-weight:900;color:#dc2626;margin:6px 0;">₹${totalDue.toLocaleString('en-IN')}</div>
      <div style="font-size:12px;color:#7f1d1d;">Base EMI: ₹${Number(emiAmount).toLocaleString('en-IN')} • Late Fee: ₹${Number(lateFee).toLocaleString('en-IN')}</div>
    </div>
    ${renderKeyValueRows([
      { label: 'Customer ID', value: customer.customerId, mono: true },
      { label: 'Installment', value: `EMI #${emi.emiNumber}` },
      { label: 'Due Date', value: emi.dueDate, color: '#dc2626' },
      { label: 'Overdue Duration', value: `${daysOverdue} day(s)`, color: '#dc2626' }
    ])}
    <div style="background:#fff7ed;border-left:4px solid #ea580c;border-radius:0 10px 10px 0;padding:12px 16px;font-size:12px;color:#9a3412;">
      Please pay immediately via UPI (Google Pay, PhonePe, Paytm) or Bank Transfer in your MRS SOLAR portal and submit your UTR reference for verification to stop daily late charges.
    </div>
  `;

  return {
    subject,
    html: wrapBrandedLayout({
      preheader: `URGENT: EMI #${emi.emiNumber} (Rs.${totalDue}) is ${daysOverdue} day(s) overdue.`,
      badgeText: `Overdue • ${daysOverdue}d`,
      headerAccent: '#991b1b',
      title: 'Overdue EMI Notice',
      subtitle: 'Immediate Repayment Required',
      bodyHtml
    }),
    text: `Dear ${customer.fullName},\n\nYour MRS SOLAR EMI #${emi.emiNumber} (due ${emi.dueDate}) is ${daysOverdue} day(s) overdue.\nTotal due including late fee: Rs.${totalDue} (EMI Rs.${emiAmount} + Late Fee Rs.${lateFee}).\nPlease pay immediately in the Customer Portal and submit your UTR for verification.`
  };
}
