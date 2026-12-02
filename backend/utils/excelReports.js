import ExcelJS from 'exceljs';
import { db } from '../database/db.js';
import { buildRbacLocationSets, normalizeDistrictName } from './locationEngine.js';
import { recalculateCustomerEmiStatus } from './calculations.js';
import { buildCustomerSolarCloudData } from './solarCloudEngine.js';
import { maskAadhaar } from './storage.js';

export const REPORT_TYPES = [
  'customers',
  'worker_performance',
  'installation_progress',
  'solar_generation',
  'emi_collections',
  'inventory',
  'referrals',
  'consolidated'
];

// Role-based report permissions (Owner has full access; Manager excluded from full financial EMI ledger; Worker/Customer blocked)
export const ROLE_REPORT_PERMISSIONS = {
  admin: new Set([
    'customers',
    'worker_performance',
    'installation_progress',
    'solar_generation',
    'emi_collections',
    'inventory',
    'referrals',
    'consolidated'
  ]),
  manager: new Set([
    'customers',
    'worker_performance',
    'installation_progress',
    'solar_generation',
    'inventory',
    'referrals'
  ]),
  worker: new Set([]),
  customer: new Set([])
};

export const DEFAULT_INVENTORY_SEED = [
  { skuId: 'INV-MOD-550', id: 'INV-MOD-550', name: '550W Mono PERC Half-Cut Solar Panels', category: 'panels', stock: 148, minStock: 40, unitPrice: 10450, unit: 'Panels', location: 'Rack A-1 (Main Bay)' },
  { skuId: 'INV-INV-3KW', id: 'INV-INV-3KW', name: '3kW Single Phase On-Grid String Inverter', category: 'inverters', stock: 12, minStock: 5, unitPrice: 28500, unit: 'Units', location: 'Sec B-2 (Inverter Bay)' },
  { skuId: 'INV-INV-5KW', id: 'INV-INV-5KW', name: '5kW Single Phase On-Grid Inverter', category: 'inverters', stock: 7, minStock: 4, unitPrice: 38900, unit: 'Units', location: 'Sec B-2 (Inverter Bay)' },
  { skuId: 'INV-INV-10KW', id: 'INV-INV-10KW', name: '10kW Three Phase Commercial Inverter', category: 'inverters', stock: 3, minStock: 3, unitPrice: 68000, unit: 'Units', location: 'Sec B-3' },
  { skuId: 'INV-ACDC-BOX', id: 'INV-ACDC-BOX', name: 'ACDB / DCDB Weatherproof Protection Enclosure', category: 'electricals', stock: 28, minStock: 10, unitPrice: 3200, unit: 'Boxes', location: 'Shelf C-1' },
  { skuId: 'INV-CBL-4MM', id: 'INV-CBL-4MM', name: '4 sq.mm UV-Resistant DC Solar Cable (100m Roll)', category: 'electricals', stock: 18, minStock: 6, unitPrice: 4200, unit: 'Rolls', location: 'Drum Bay D' },
  { skuId: 'INV-ERTH-KIT', id: 'INV-ERTH-KIT', name: 'Dual Chemical Copper Earthing Electrode Kit', category: 'electricals', stock: 22, minStock: 8, unitPrice: 2400, unit: 'Kits', location: 'Ground Bay E' },
  { skuId: 'INV-MMS-ALUM', id: 'INV-MMS-ALUM', name: 'Anodized Aluminum Module Mounting Structure (MMS)', category: 'structures', stock: 16, minStock: 6, unitPrice: 8500, unit: 'Sets', location: 'Yard MMS-1' },
  { skuId: 'INV-NET-MTR', id: 'INV-NET-MTR', name: 'Bi-Directional Net-Generation Smart Meter (TNEB Approved)', category: 'meters', stock: 9, minStock: 5, unitPrice: 6200, unit: 'Meters', location: 'Vault M-1' },
  { skuId: 'INV-IOT-DGL', id: 'INV-IOT-DGL', name: 'Wi-Fi Smart Cloud Monitoring IoT Dongle', category: 'meters', stock: 15, minStock: 5, unitPrice: 2100, unit: 'Dongles', location: 'Shelf C-2' }
];

export async function ensureInventorySeeded() {
  const existing = (await db.find('inventory').catch(() => [])) || [];
  if (existing.length > 0) return existing;

  const nowIso = new Date().toISOString();
  const created = [];
  for (const item of DEFAULT_INVENTORY_SEED) {
    const row = await db.create('inventory', {
      ...item,
      quantity: item.stock,
      minReorderLevel: item.minStock,
      updatedAt: nowIso
    });
    created.push(row);
  }
  return created;
}

/**
 * Validates optional YYYY-MM-DD date range bounds cleanly.
 */
export function parseAndValidateDateRange(fromDateRaw, toDateRaw) {
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  let fromDate = null;
  let toDate = null;

  if (fromDateRaw !== undefined && fromDateRaw !== null && String(fromDateRaw).trim() !== '') {
    const str = String(fromDateRaw).trim();
    if (!dateRegex.test(str) || Number.isNaN(Date.parse(`${str}T00:00:00.000Z`))) {
      return { valid: false, error: 'Invalid fromDate format. Expected YYYY-MM-DD.' };
    }
    fromDate = new Date(`${str}T00:00:00.000Z`);
    if (fromDate.toISOString().slice(0, 10) !== str) {
      return { valid: false, error: 'Invalid calendar fromDate.' };
    }
  }

  if (toDateRaw !== undefined && toDateRaw !== null && String(toDateRaw).trim() !== '') {
    const str = String(toDateRaw).trim();
    if (!dateRegex.test(str) || Number.isNaN(Date.parse(`${str}T23:59:59.999Z`))) {
      return { valid: false, error: 'Invalid toDate format. Expected YYYY-MM-DD.' };
    }
    const checkDate = new Date(`${str}T00:00:00.000Z`);
    if (checkDate.toISOString().slice(0, 10) !== str) {
      return { valid: false, error: 'Invalid calendar toDate.' };
    }
    toDate = new Date(`${str}T23:59:59.999Z`);
  }

  if (fromDate && toDate && fromDate > toDate) {
    return { valid: false, error: 'Invalid date range: fromDate cannot be after toDate.' };
  }

  const label =
    fromDate && toDate
      ? `${fromDate.toISOString().slice(0, 10)} to ${toDate.toISOString().slice(0, 10)}`
      : fromDate
        ? `From ${fromDate.toISOString().slice(0, 10)}`
        : toDate
          ? `Up to ${toDate.toISOString().slice(0, 10)}`
          : 'All Records (Unbounded)';

  return { valid: true, fromDate, toDate, label };
}

function isWithinDateRange(rawDate, range) {
  if (!range || (!range.fromDate && !range.toDate)) return true;
  if (!rawDate) return false;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return false;
  if (range.fromDate && parsed < range.fromDate) return false;
  if (range.toDate && parsed > range.toDate) return false;
  return true;
}

function toExcelDate(rawDate) {
  if (!rawDate) return '';
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) return '';
  return d;
}

function sanitizeTextCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  // Prevent CSV/Excel formula injection on untrusted user strings
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function colNumberToLetter(colNum) {
  let num = colNum;
  let letter = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    num = Math.floor((num - 1) / 26);
  }
  return letter;
}

const INR_FMT = '₹#,##0.00';
const INT_FMT = '#,##0';
const DEC_FMT = '#,##0.0';
const PCT_FMT = '0.0%';
const DATE_FMT = 'dd-mmm-yyyy';
const DATETIME_FMT = 'dd-mmm-yyyy hh:mm';

const BRAND_NAVY = 'FF0B1F3A';
const BRAND_SLATE_NAVY = 'FF1E3A5F';
const BRAND_AMBER = 'FFF59E0B';
const BRAND_AMBER_SOFT = 'FFFEF3C7';
const BRAND_SUBTITLE_BG = 'FFF1F5F9';
const BORDER_LIGHT = 'FFCBD5E1';

/**
 * Configures a branded MRS SOLAR worksheet with executive header, metadata bar,
 * optional KPI summary row, frozen styled table headers, typed data rows & totals formula row.
 */
function buildBrandedWorksheet(workbook, {
  sheetName,
  reportTitle,
  actorLabel,
  dateRangeLabel,
  columns, // [{ header, key, width, type: 'text'|'currency'|'int'|'decimal'|'percent'|'date'|'datetime', sum?: 'sum'|'avg'|'count' }]
  rows = [],
  summaryMetrics = [] // [{ label, value, numFmt }]
}) {
  const ws = workbook.addWorksheet(sheetName.slice(0, 31));
  const colCount = columns.length;
  const lastCol = colNumberToLetter(colCount);

  // Set column widths & keys cleanly (without letting ExcelJS overwrite Row 1 with raw headers!)
  ws.columns = columns.map((c) => ({ key: c.key, width: c.width || 16 }));

  // Row 1: Brand Title Banner
  ws.mergeCells(`A1:${lastCol}1`);
  const titleCell = ws.getCell('A1');
  titleCell.value = `MRS SOLAR • ${reportTitle}`;
  titleCell.font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_NAVY } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 30;
  for (let i = 1; i <= colCount; i++) {
    ws.getRow(1).getCell(i).border = { bottom: { style: 'thick', color: { argb: BRAND_AMBER } } };
  }

  // Row 2: Organization & Filter Audit Bar
  ws.mergeCells(`A2:${lastCol}2`);
  const metaCell = ws.getCell('A2');
  metaCell.value = `MRS Associates & Solar Solutions • Generated By: ${actorLabel} • Period: ${dateRangeLabel} • Exported: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`;
  metaCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF334155' } };
  metaCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_SUBTITLE_BG } };
  metaCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  let currentRowIdx = 3;

  // Optional Row 3-4: Top Executive Summary KPI Strip
  if (summaryMetrics.length > 0) {
    const kpiRow = ws.getRow(3);
    kpiRow.height = 22;
    let cIdx = 1;
    for (const metric of summaryMetrics) {
      if (cIdx + 1 <= colCount) {
        const lblCell = kpiRow.getCell(cIdx);
        lblCell.value = metric.label;
        lblCell.font = { size: 9, bold: true, color: { argb: 'FF475569' } };
        lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        lblCell.alignment = { vertical: 'middle', horizontal: 'right' };

        const valCell = kpiRow.getCell(cIdx + 1);
        valCell.value = metric.value;
        valCell.font = { size: 10, bold: true, color: { argb: BRAND_NAVY } };
        valCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_AMBER_SOFT } };
        valCell.alignment = { vertical: 'middle', horizontal: 'left' };
        if (metric.numFmt) valCell.numFmt = metric.numFmt;
        cIdx += 2;
      }
    }
    currentRowIdx = 5;
  } else {
    currentRowIdx = 4;
  }

  // Header Row
  const headerRowNumber = currentRowIdx;
  const headerRow = ws.getRow(headerRowNumber);
  headerRow.height = 26;
  columns.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = col.header;
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_SLATE_NAVY } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: BRAND_NAVY } },
      bottom: { style: 'medium', color: { argb: BRAND_AMBER } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } }
    };
  });

  // Freeze header & enable autoFilter cleanly
  ws.views = [{ state: 'frozen', ySplit: headerRowNumber }];
  ws.autoFilter = {
    from: { row: headerRowNumber, column: 1 },
    to: { row: headerRowNumber + Math.max(1, rows.length), column: colCount }
  };

  const firstDataRow = headerRowNumber + 1;
  let lastDataRow = headerRowNumber;

  rows.forEach((rowObj, rIdx) => {
    const excelRow = ws.getRow(firstDataRow + rIdx);
    excelRow.height = 20;
    lastDataRow = firstDataRow + rIdx;
    const isEven = rIdx % 2 === 1;

    columns.forEach((col, cIdx) => {
      const cell = excelRow.getCell(cIdx + 1);
      const rawVal = rowObj[col.key];

      if (col.type === 'currency') {
        cell.value = Number(rawVal) || 0;
        cell.numFmt = INR_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.type === 'int') {
        cell.value = Math.round(Number(rawVal) || 0);
        cell.numFmt = INT_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.type === 'decimal') {
        cell.value = Number(rawVal) || 0;
        cell.numFmt = DEC_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.type === 'percent') {
        const n = Number(rawVal);
        cell.value = Number.isFinite(n) ? n : 0;
        cell.numFmt = PCT_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.type === 'date' || col.type === 'datetime') {
        const dt = toExcelDate(rawVal);
        cell.value = dt || '—';
        if (dt instanceof Date) {
          cell.numFmt = col.type === 'datetime' ? DATETIME_FMT : DATE_FMT;
        }
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.value = sanitizeTextCell(rawVal);
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }

      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isEven ? 'FFF8FAFC' : 'FFFFFFFF' }
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      };

      // Status pill tinting
      if (col.key === 'status' || col.key === 'paymentStatus' || col.key === 'stockHealth') {
        const s = String(rawVal || '').toLowerCase();
        if (['paid', 'approved', 'completed', 'healthy', 'active', 'optimal'].includes(s)) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1FAE5' } };
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF065F46' } };
        } else if (['overdue', 'rejected', 'critical', 'disabled'].includes(s)) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF991B1B' } };
        } else if (s.includes('low') || s.includes('pending') || s.includes('progress') || s.includes('partial')) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF92400E' } };
        }
      }
    });
  });

  // Totals / Summary Footer Row with native Excel formulas
  const totalsRowNum = (rows.length > 0 ? lastDataRow : firstDataRow) + 1;
  if (rows.length === 0) {
    ws.mergeCells(`A${firstDataRow}:${lastCol}${firstDataRow}`);
    const emptyCell = ws.getCell(`A${firstDataRow}`);
    emptyCell.value = `No matching records found for selected filters (${dateRangeLabel}).`;
    emptyCell.font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    emptyCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(firstDataRow).height = 24;
  }

  const totRow = ws.getRow(totalsRowNum);
  totRow.height = 24;
  columns.forEach((col, cIdx) => {
    const cell = totRow.getCell(cIdx + 1);
    const colLetter = colNumberToLetter(cIdx + 1);

    if (cIdx === 0) {
      cell.value = `TOTALS (${rows.length} rows)`;
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    } else if (col.sum && rows.length > 0) {
      if (col.sum === 'sum') {
        const jsSum = rows.reduce((s, r) => s + (Number(r[col.key]) || 0), 0);
        cell.value = { formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result: jsSum };
        cell.numFmt = col.type === 'currency' ? INR_FMT : col.type === 'decimal' ? DEC_FMT : INT_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (col.sum === 'avg') {
        const jsAvg = rows.reduce((s, r) => s + (Number(r[col.key]) || 0), 0) / rows.length;
        cell.value = { formula: `AVERAGE(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result: jsAvg };
        cell.numFmt = col.type === 'percent' ? PCT_FMT : DEC_FMT;
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      }
    }

    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND_NAVY } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_AMBER_SOFT } };
    cell.border = {
      top: { style: 'medium', color: { argb: BRAND_NAVY } },
      bottom: { style: 'double', color: { argb: BRAND_NAVY } },
      left: { style: 'thin', color: { argb: BORDER_LIGHT } },
      right: { style: 'thin', color: { argb: BORDER_LIGHT } }
    };
  });

  return ws;
}

/**
 * Generates an RBAC-validated ExcelJS Workbook (`Buffer` + safe filename) for any of the 7 report types.
 */
export async function generateBrandedExcelReport({
  user,
  reportType,
  fromDate = '',
  toDate = '',
  district = 'all',
  customerId = '',
  managerIdFilter = ''
}) {
  const role = String(user?.role || '').toLowerCase();
  const cleanType = String(reportType || '').trim().toLowerCase();

  if (!REPORT_TYPES.includes(cleanType)) {
    const err = new Error(`Unsupported reportType: ${reportType}`);
    err.statusCode = 400;
    err.code = 'INVALID_REPORT_TYPE';
    throw err;
  }

  const allowedSet = ROLE_REPORT_PERMISSIONS[role];
  if (!allowedSet || !allowedSet.has(cleanType)) {
    const err = new Error(`Access denied: Role "${role || 'guest'}" is not permitted to export "${cleanType}" reports.`);
    err.statusCode = 403;
    err.code = 'FORBIDDEN_REPORT_EXPORT';
    throw err;
  }

  const dateRange = parseAndValidateDateRange(fromDate, toDate);
  if (!dateRange.valid) {
    const err = new Error(dateRange.error);
    err.statusCode = 400;
    err.code = 'INVALID_DATE_RANGE';
    throw err;
  }

  const [
    allCustomers,
    allEmployees,
    allTasks,
    allTargets,
    allAttendance,
    allProjects,
    allAssignments,
    allPayments,
    allReferrals,
    allCloudRecords
  ] = await Promise.all([
    db.find('customers').catch(() => []),
    db.find('employees').catch(() => []),
    db.find('tasks').catch(() => []),
    db.find('targets').catch(() => []),
    db.find('attendance').catch(() => []),
    db.find('solar_projects').catch(() => []),
    db.find('customer_assignments').catch(() => []),
    db.find('payments').catch(() => []),
    db.find('referrals').catch(() => []),
    db.find('solar_cloud_records').catch(() => [])
  ]);

  const inventoryItems = await ensureInventorySeeded();

  const scope = buildRbacLocationSets({
    user,
    customers: allCustomers || [],
    employees: allEmployees || [],
    tasks: allTasks || [],
    projects: allProjects || [],
    assignments: allAssignments || []
  });

  // Strict RBAC guard when caller explicitly requests another manager's or unauthorized customer's records
  if (role === 'manager') {
    const empId = String(user?.employeeId || '').trim();
    if (managerIdFilter && managerIdFilter !== empId) {
      const err = new Error('Access denied: Managers cannot export another manager\'s records.');
      err.statusCode = 403;
      err.code = 'FORBIDDEN_MANAGER_SCOPE';
      throw err;
    }
    if (customerId && !scope.allowedCustomerIds.has(customerId)) {
      const err = new Error('Access denied: Customer belongs outside your assigned scope.');
      err.statusCode = 403;
      err.code = 'FORBIDDEN_CUSTOMER_SCOPE';
      throw err;
    }
  }

  const normDistrictFilter = String(district || 'all').trim().toLowerCase();
  const cleanCustFilter = String(customerId || '').trim();

  const authorizedCustomers = (allCustomers || []).filter((c) => {
    if (!scope.fullAccess && !scope.allowedCustomerIds.has(c.customerId)) return false;
    if (cleanCustFilter && c.customerId !== cleanCustFilter) return false;
    if (normDistrictFilter !== 'all' && normalizeDistrictName(c.district, 'Thiruvallur').toLowerCase() !== normDistrictFilter) return false;
    return true;
  });

  const authorizedCustIds = new Set(authorizedCustomers.map((c) => c.customerId));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'MRS SOLAR Portal';
  workbook.company = 'MRS Associates & Solar Solutions';
  workbook.created = new Date();
  workbook.modified = new Date();

  const actorLabel = `${user?.fullName || user?.username || 'Authorized User'} (${role.toUpperCase()})`;

  const includeType = (t) => cleanType === 'consolidated' || cleanType === t;

  // ── 1. Customer Records Report ────────────────────────────────────────────
  if (includeType('customers')) {
    const rows = authorizedCustomers
      .filter((c) => isWithinDateRange(c.loanStartDate || c.installationDate || c.createdAt, dateRange))
      .map((c) => {
        const calc = recalculateCustomerEmiStatus(c, new Date());
        const sched = Array.isArray(calc.emiSchedule) ? calc.emiSchedule : [];
        const totalExpected = sched.reduce((s, e) => s + (Number(e.emiAmount) || 0) + (Number(e.lateFee) || 0), 0);
        const totalPaid = sched.reduce((s, e) => s + (e.status === 'Paid' ? (Number(e.paidAmount) || Number(e.emiAmount) || 0) : (Number(e.partialPaidAmount) || 0)), 0);
        const outstanding = Number(calc.totalOutstandingAmount) || Math.max(0, totalExpected - totalPaid);
        const paidPct = totalExpected > 0 ? totalPaid / totalExpected : (Number(calc.loanAmount) > 0 ? 0 : 1);

        return {
          customerId: c.customerId || '',
          fullName: c.fullName || '',
          mobileNumber: c.mobileNumber || '',
          email: c.email || '—',
          aadhaar: maskAadhaar(c.aadhaarNumber),
          district: normalizeDistrictName(c.district, 'Thiruvallur'),
          installationAddress: c.installationAddress || c.address || '',
          startDate: c.loanStartDate || c.installationDate || c.createdAt,
          solarCapacity: Number(c.solarCapacity) || 0,
          solarCost: Number(c.solarCost) || 0,
          loanAmount: Number(c.loanAmount) || 0,
          monthlyEmi: Number(c.monthlyEmi) || 0,
          totalPaid,
          outstanding,
          paidRatio: Math.min(1, Math.max(0, paidPct)),
          paymentStatus: calc.paymentStatus || c.paymentStatus || 'Pending',
          assignedWorker: c.assignedWorkerName || c.assignedWorkerId || '—'
        };
      });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Customer Records',
      reportTitle: 'Customer Records & Loan Portfolio Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Authorized Customers:', value: rows.length, numFmt: INT_FMT },
        { label: 'Total Solar kW:', value: rows.reduce((s, r) => s + r.solarCapacity, 0), numFmt: DEC_FMT },
        { label: 'Total Loan Value:', value: rows.reduce((s, r) => s + r.loanAmount, 0), numFmt: INR_FMT }
      ],
      columns: [
        { header: 'Customer ID', key: 'customerId', width: 14, type: 'text' },
        { header: 'Customer Name', key: 'fullName', width: 22, type: 'text' },
        { header: 'Mobile', key: 'mobileNumber', width: 14, type: 'text' },
        { header: 'Email', key: 'email', width: 24, type: 'text' },
        { header: 'Aadhaar (Masked)', key: 'aadhaar', width: 16, type: 'text' },
        { header: 'District', key: 'district', width: 15, type: 'text' },
        { header: 'Installation Address', key: 'installationAddress', width: 28, type: 'text' },
        { header: 'Start / Install Date', key: 'startDate', width: 15, type: 'date' },
        { header: 'Solar (kW)', key: 'solarCapacity', width: 12, type: 'decimal', sum: 'sum' },
        { header: 'Solar Cost', key: 'solarCost', width: 15, type: 'currency', sum: 'sum' },
        { header: 'Loan Principal', key: 'loanAmount', width: 16, type: 'currency', sum: 'sum' },
        { header: 'Monthly EMI', key: 'monthlyEmi', width: 14, type: 'currency', sum: 'sum' },
        { header: 'Collected', key: 'totalPaid', width: 15, type: 'currency', sum: 'sum' },
        { header: 'Outstanding', key: 'outstanding', width: 15, type: 'currency', sum: 'sum' },
        { header: 'Paid %', key: 'paidRatio', width: 11, type: 'percent', sum: 'avg' },
        { header: 'Payment Status', key: 'paymentStatus', width: 14, type: 'text' },
        { header: 'Assigned Worker', key: 'assignedWorker', width: 20, type: 'text' }
      ]
    });
  }

  // ── 2. Worker Performance Report ──────────────────────────────────────────
  if (includeType('worker_performance')) {
    const scopedEmployees = (allEmployees || []).filter((e) => {
      if (role === 'manager' && !scope.allowedWorkerIds.has(e.employeeId)) return false;
      return e.role === 'worker' || e.role === 'manager';
    });

    const rows = scopedEmployees.map((emp) => {
      const empTasks = (allTasks || []).filter(
        (t) =>
          (t.assignedToId === emp.employeeId || t.assigneeId === emp.employeeId) &&
          isWithinDateRange(t.submittedAt || t.approvedAt || t.createdAt || t.deadline, dateRange)
      );
      const approvedTasks = empTasks.filter((t) => ['approved', 'completed'].includes(String(t.status || '').toLowerCase())).length;
      const pendingTasks = empTasks.filter((t) => !['approved', 'completed', 'rejected'].includes(String(t.status || '').toLowerCase())).length;
      const taskCompletionRate = empTasks.length > 0 ? approvedTasks / empTasks.length : 1;

      const empTargets = (allTargets || []).filter(
        (t) => t.assignedToId === emp.employeeId && isWithinDateRange(t.startDate || t.createdAt, dateRange)
      );
      const targetQuota = empTargets.reduce((s, t) => s + (Number(t.targetValue) || 0), 0);
      const targetApproved = empTargets.reduce((s, t) => s + (Number(t.approvedCount) || 0), 0);
      const targetRate = targetQuota > 0 ? Math.min(1, targetApproved / targetQuota) : 0;

      const attDays = (allAttendance || []).filter(
        (a) => a.employeeId === emp.employeeId && isWithinDateRange(a.date || a.checkInTimestamp, dateRange)
      ).length;

      return {
        employeeId: emp.employeeId || '',
        fullName: emp.fullName || '',
        role: emp.role || 'worker',
        department: emp.department || 'Operations',
        designation: emp.designation || 'Solar Technician',
        joiningDate: emp.joiningDate || emp.createdAt,
        totalTasks: empTasks.length,
        approvedTasks,
        pendingTasks,
        taskCompletionRate,
        targetQuota,
        targetApproved,
        targetRate,
        attDays,
        status: emp.status || 'active'
      };
    });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Worker Performance',
      reportTitle: 'Workforce Performance & Target Achievement Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Evaluated Staff:', value: rows.length, numFmt: INT_FMT },
        { label: 'Total Tasks:', value: rows.reduce((s, r) => s + r.totalTasks, 0), numFmt: INT_FMT },
        { label: 'Approved Tasks:', value: rows.reduce((s, r) => s + r.approvedTasks, 0), numFmt: INT_FMT }
      ],
      columns: [
        { header: 'Employee ID', key: 'employeeId', width: 14, type: 'text' },
        { header: 'Employee Name', key: 'fullName', width: 22, type: 'text' },
        { header: 'Role', key: 'role', width: 11, type: 'text' },
        { header: 'Department', key: 'department', width: 24, type: 'text' },
        { header: 'Designation', key: 'designation', width: 22, type: 'text' },
        { header: 'Joining Date', key: 'joiningDate', width: 14, type: 'date' },
        { header: 'Total Tasks', key: 'totalTasks', width: 12, type: 'int', sum: 'sum' },
        { header: 'Approved Work', key: 'approvedTasks', width: 14, type: 'int', sum: 'sum' },
        { header: 'Pending Tasks', key: 'pendingTasks', width: 13, type: 'int', sum: 'sum' },
        { header: 'Task Completion %', key: 'taskCompletionRate', width: 16, type: 'percent', sum: 'avg' },
        { header: 'Target Quota', key: 'targetQuota', width: 13, type: 'int', sum: 'sum' },
        { header: 'Target Achieved', key: 'targetApproved', width: 15, type: 'int', sum: 'sum' },
        { header: 'Target %', key: 'targetRate', width: 12, type: 'percent', sum: 'avg' },
        { header: 'Days Present', key: 'attDays', width: 13, type: 'int', sum: 'sum' },
        { header: 'Status', key: 'status', width: 12, type: 'text' }
      ]
    });
  }

  // ── 3. Installation Progress Report ───────────────────────────────────────
  if (includeType('installation_progress')) {
    const rows = (allProjects || [])
      .filter((p) => {
        if (role === 'manager') {
          const empId = String(user?.employeeId || '').trim();
          const projWorkers = Array.isArray(p.assignedWorkers) ? p.assignedWorkers : [];
          const hasAccess =
            p.managerId === empId ||
            projWorkers.some((w) => scope.allowedWorkerIds.has(w)) ||
            (p.customerId && scope.allowedCustomerIds.has(p.customerId));
          if (!hasAccess) return false;
        }
        if (cleanCustFilter && p.customerId !== cleanCustFilter) return false;
        if (normDistrictFilter !== 'all' && normalizeDistrictName(p.district, 'Thiruvallur').toLowerCase() !== normDistrictFilter) return false;
        return isWithinDateRange(p.startDate || p.createdAt || p.actualCompletionDate, dateRange);
      })
      .map((p) => {
        const ms = Array.isArray(p.milestones) ? p.milestones : [];
        const doneMs = ms.filter((m) => m.status === 'Completed').length;
        const activeMs = ms.find((m) => m.status === 'In Progress') || ms[doneMs] || ms[ms.length - 1];
        const rawPct = p.completionPct !== undefined ? Number(p.completionPct) : (ms.length > 0 ? Math.round((doneMs / ms.length) * 100) : 0);
        const pctRatio = Math.min(1, Math.max(0, rawPct / 100));

        return {
          projectId: p.projectId || '',
          customerId: p.customerId || '',
          customerName: p.customerName || '',
          district: normalizeDistrictName(p.district, 'Thiruvallur'),
          siteAddress: p.siteAddress || p.address || '',
          capacityKw: Number(p.capacityKWp || p.capacityKw || 0),
          panelCount: Number(p.panelCount) || 0,
          startDate: p.startDate || p.createdAt,
          expectedCompletionDate: p.expectedCompletionDate || '',
          milestonesProgress: `${doneMs}/${ms.length || 6}`,
          currentStage: activeMs?.title || activeMs?.name || 'Initialized',
          completionRatio: pctRatio,
          teamName: p.teamName || p.managerId || 'Operations',
          status: p.status || 'Ongoing'
        };
      });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Installation Progress',
      reportTitle: 'Rooftop Solar Installation Progress & Commissioning Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Total Projects:', value: rows.length, numFmt: INT_FMT },
        { label: 'Total Capacity (kW):', value: rows.reduce((s, r) => s + r.capacityKw, 0), numFmt: DEC_FMT },
        { label: 'Avg Completion:', value: rows.length ? rows.reduce((s, r) => s + r.completionRatio, 0) / rows.length : 0, numFmt: PCT_FMT }
      ],
      columns: [
        { header: 'Project ID', key: 'projectId', width: 13, type: 'text' },
        { header: 'Customer ID', key: 'customerId', width: 14, type: 'text' },
        { header: 'Customer Name', key: 'customerName', width: 22, type: 'text' },
        { header: 'District', key: 'district', width: 14, type: 'text' },
        { header: 'Site Address', key: 'siteAddress', width: 26, type: 'text' },
        { header: 'Capacity (kW)', key: 'capacityKw', width: 13, type: 'decimal', sum: 'sum' },
        { header: 'Panels', key: 'panelCount', width: 10, type: 'int', sum: 'sum' },
        { header: 'Start Date', key: 'startDate', width: 14, type: 'date' },
        { header: 'Target Date', key: 'expectedCompletionDate', width: 14, type: 'date' },
        { header: 'Milestones', key: 'milestonesProgress', width: 12, type: 'text' },
        { header: 'Active Stage', key: 'currentStage', width: 30, type: 'text' },
        { header: 'Completion %', key: 'completionRatio', width: 14, type: 'percent', sum: 'avg' },
        { header: 'Assigned Team', key: 'teamName', width: 20, type: 'text' },
        { header: 'Status', key: 'status', width: 13, type: 'text' }
      ]
    });
  }

  // ── 4. Solar Generation Report ────────────────────────────────────────────
  if (includeType('solar_generation')) {
    const cloudMap = new Map((allCloudRecords || []).map((r) => [r.customerId, r]));
    const rows = authorizedCustomers
      .filter((c) => isWithinDateRange(c.installationDate || c.loanStartDate || c.createdAt, dateRange))
      .map((c) => {
        const cloud = buildCustomerSolarCloudData({
          customer: c,
          cloudRecord: cloudMap.get(c.customerId) || null
        });
        return {
          customerId: c.customerId || '',
          fullName: c.fullName || '',
          district: normalizeDistrictName(c.district, 'Thiruvallur'),
          solarCapacityKw: Number(cloud.account.solarCapacityKw || c.solarCapacity || 0),
          installDate: c.installationDate || c.loanStartDate || c.createdAt,
          todayGenKwh: Number(cloud.kpis.todayGenerationKwh) || 0,
          monthlyGenKwh: Number(cloud.kpis.monthlyGenerationKwh) || 0,
          totalGenKwh: Number(cloud.kpis.totalSolarGeneratedKwh) || 0,
          ebExportKwh: Number(cloud.kpis.totalEbGridExportKwh) || 0,
          savingsInr: Number(cloud.kpis.estimatedElectricitySavingsInr) || 0,
          efficiencyRatio: Math.min(1, Math.max(0, (Number(cloud.kpis.solarSystemPerformancePct) || 0) / 100)),
          dataSource: cloud.account.hasLiveHardwareMeter ? 'Actual Meter' : 'Estimated Model',
          lastSyncedAt: cloud.cloudSync.lastSyncedAt || ''
        };
      });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Solar Generation',
      reportTitle: 'Solar Cloud Energy Generation & EB Grid Export Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Monitored Plants:', value: rows.length, numFmt: INT_FMT },
        { label: 'Total Solar Gen (kWh):', value: rows.reduce((s, r) => s + r.totalGenKwh, 0), numFmt: DEC_FMT },
        { label: 'Total Est. Savings:', value: rows.reduce((s, r) => s + r.savingsInr, 0), numFmt: INR_FMT }
      ],
      columns: [
        { header: 'Customer ID', key: 'customerId', width: 14, type: 'text' },
        { header: 'Customer Name', key: 'fullName', width: 22, type: 'text' },
        { header: 'District', key: 'district', width: 14, type: 'text' },
        { header: 'Capacity (kW)', key: 'solarCapacityKw', width: 13, type: 'decimal', sum: 'sum' },
        { header: 'Commissioned Date', key: 'installDate', width: 15, type: 'date' },
        { header: 'Today Gen (kWh)', key: 'todayGenKwh', width: 15, type: 'decimal', sum: 'sum' },
        { header: 'Monthly Gen (kWh)', key: 'monthlyGenKwh', width: 17, type: 'decimal', sum: 'sum' },
        { header: 'Cumulative Gen (kWh)', key: 'totalGenKwh', width: 19, type: 'decimal', sum: 'sum' },
        { header: 'EB Grid Export (kWh)', key: 'ebExportKwh', width: 18, type: 'decimal', sum: 'sum' },
        { header: 'Est. Savings', key: 'savingsInr', width: 16, type: 'currency', sum: 'sum' },
        { header: 'Performance %', key: 'efficiencyRatio', width: 14, type: 'percent', sum: 'avg' },
        { header: 'Reading Source', key: 'dataSource', width: 16, type: 'text' },
        { header: 'Last Cloud Sync', key: 'lastSyncedAt', width: 18, type: 'datetime' }
      ]
    });
  }

  // ── 5. EMI Collection & Outstanding Report (Owner Financial Ledger) ───────
  if (includeType('emi_collections')) {
    const emiRows = [];
    for (const c of authorizedCustomers) {
      const calc = recalculateCustomerEmiStatus(c, new Date());
      for (const e of calc.emiSchedule || []) {
        const refDate = e.paidDate || e.dueDate;
        if (!isWithinDateRange(refDate, dateRange)) continue;
        const emiAmt = Number(e.emiAmount) || 0;
        const lateFee = Number(e.lateFee) || 0;
        const paidAmt = e.status === 'Paid' ? (Number(e.paidAmount) || emiAmt + lateFee) : (Number(e.partialPaidAmount) || 0);
        const outstandingAmt = e.status === 'Paid' ? 0 : Math.max(0, emiAmt + lateFee - paidAmt);

        emiRows.push({
          customerId: c.customerId,
          customerName: c.fullName || '',
          district: normalizeDistrictName(c.district, 'Thiruvallur'),
          emiNumber: Number(e.emiNumber) || 0,
          dueDate: e.dueDate || '',
          paidDate: e.paidDate || '',
          baseEmi: emiAmt,
          principal: Number(e.principalPaid) || 0,
          interest: Number(e.interestPaid) || 0,
          lateFee,
          referralDiscount: Number(e.referralDiscountApplied) || 0,
          paidAmount: paidAmt,
          outstandingAmount: outstandingAmt,
          collectionRatio: emiAmt + lateFee > 0 ? Math.min(1, paidAmt / (emiAmt + lateFee)) : 0,
          status: e.status || 'Pending',
          utrNumber: e.utrNumber || '—'
        });
      }
    }

    buildBrandedWorksheet(workbook, {
      sheetName: 'EMI Collections',
      reportTitle: 'EMI Collection, Principal & Outstanding Schedule Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows: emiRows,
      summaryMetrics: [
        { label: 'Installments:', value: emiRows.length, numFmt: INT_FMT },
        { label: 'Total Collected:', value: emiRows.reduce((s, r) => s + r.paidAmount, 0), numFmt: INR_FMT },
        { label: 'Total Outstanding:', value: emiRows.reduce((s, r) => s + r.outstandingAmount, 0), numFmt: INR_FMT }
      ],
      columns: [
        { header: 'Customer ID', key: 'customerId', width: 14, type: 'text' },
        { header: 'Customer Name', key: 'customerName', width: 22, type: 'text' },
        { header: 'District', key: 'district', width: 14, type: 'text' },
        { header: 'EMI #', key: 'emiNumber', width: 8, type: 'int' },
        { header: 'Due Date', key: 'dueDate', width: 14, type: 'date' },
        { header: 'Paid Date', key: 'paidDate', width: 14, type: 'date' },
        { header: 'Base EMI', key: 'baseEmi', width: 14, type: 'currency', sum: 'sum' },
        { header: 'Principal', key: 'principal', width: 14, type: 'currency', sum: 'sum' },
        { header: 'Interest', key: 'interest', width: 14, type: 'currency', sum: 'sum' },
        { header: 'Late Fee', key: 'lateFee', width: 13, type: 'currency', sum: 'sum' },
        { header: 'Referral Discount', key: 'referralDiscount', width: 16, type: 'currency', sum: 'sum' },
        { header: 'Collected', key: 'paidAmount', width: 15, type: 'currency', sum: 'sum' },
        { header: 'Outstanding', key: 'outstandingAmount', width: 15, type: 'currency', sum: 'sum' },
        { header: 'Recovery %', key: 'collectionRatio', width: 12, type: 'percent', sum: 'avg' },
        { header: 'Status', key: 'status', width: 13, type: 'text' },
        { header: 'UTR Ref', key: 'utrNumber', width: 18, type: 'text' }
      ]
    });

    const receiptRows = (allPayments || [])
      .filter((p) => authorizedCustIds.has(p.customerId) && isWithinDateRange(p.paymentDate || p.createdAt, dateRange))
      .map((p) => ({
        receiptId: p.receiptId || '',
        customerId: p.customerId || '',
        customerName: p.customerName || '',
        emiNumber: Number(p.emiNumber) || 0,
        paymentDate: p.paymentDate || p.createdAt,
        paidAmount: Number(p.paidAmount) || 0,
        utrNumber: p.utrNumber || '—',
        remarks: p.remarks || '',
        status: p.status || 'Paid'
      }));

    buildBrandedWorksheet(workbook, {
      sheetName: 'Payment Receipts',
      reportTitle: 'Verified Payment Receipts Register',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows: receiptRows,
      columns: [
        { header: 'Receipt ID', key: 'receiptId', width: 20, type: 'text' },
        { header: 'Customer ID', key: 'customerId', width: 14, type: 'text' },
        { header: 'Customer Name', key: 'customerName', width: 22, type: 'text' },
        { header: 'EMI #', key: 'emiNumber', width: 9, type: 'int' },
        { header: 'Payment Date', key: 'paymentDate', width: 14, type: 'date' },
        { header: 'Paid Amount', key: 'paidAmount', width: 16, type: 'currency', sum: 'sum' },
        { header: 'UTR Reference', key: 'utrNumber', width: 18, type: 'text' },
        { header: 'Remarks', key: 'remarks', width: 28, type: 'text' },
        { header: 'Status', key: 'status', width: 12, type: 'text' }
      ]
    });
  }

  // ── 6. Inventory & Stock Report ───────────────────────────────────────────
  if (includeType('inventory')) {
    const rows = (inventoryItems || [])
      .filter((i) => isWithinDateRange(i.updatedAt || i.createdAt, dateRange))
      .map((item) => {
        const qty = Number(item.stock ?? item.quantity ?? 0);
        const minReorder = Number(item.minStock ?? item.minReorderLevel ?? 5);
        const price = Number(item.unitPrice) || 0;
        const stockHealth = qty === 0 ? 'Critical' : qty <= minReorder ? 'Low Stock' : 'Healthy';
        const reorderPct = minReorder > 0 ? Math.min(2, qty / minReorder) : 1;

        return {
          skuId: item.skuId || item.id || '',
          name: item.name || '',
          category: item.category || 'solar',
          location: item.location || 'Main Warehouse',
          unit: item.unit || 'Units',
          stock: qty,
          minStock: minReorder,
          stockCoverageRatio: reorderPct,
          unitPrice: price,
          totalValue: qty * price,
          stockHealth,
          updatedAt: item.updatedAt || item.createdAt
        };
      });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Inventory & Stock',
      reportTitle: 'Solar Hardware Warehouse Inventory & Valuation Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Total SKUs:', value: rows.length, numFmt: INT_FMT },
        { label: 'Total Units:', value: rows.reduce((s, r) => s + r.stock, 0), numFmt: INT_FMT },
        { label: 'Total Valuation:', value: rows.reduce((s, r) => s + r.totalValue, 0), numFmt: INR_FMT }
      ],
      columns: [
        { header: 'SKU ID', key: 'skuId', width: 15, type: 'text' },
        { header: 'Item Description', key: 'name', width: 38, type: 'text' },
        { header: 'Category', key: 'category', width: 14, type: 'text' },
        { header: 'Warehouse Bin', key: 'location', width: 22, type: 'text' },
        { header: 'Unit', key: 'unit', width: 11, type: 'text' },
        { header: 'In Stock', key: 'stock', width: 11, type: 'int', sum: 'sum' },
        { header: 'Min Reorder', key: 'minStock', width: 13, type: 'int', sum: 'sum' },
        { header: 'Reserve Ratio', key: 'stockCoverageRatio', width: 14, type: 'percent', sum: 'avg' },
        { header: 'Unit Price', key: 'unitPrice', width: 15, type: 'currency' },
        { header: 'Total Valuation', key: 'totalValue', width: 18, type: 'currency', sum: 'sum' },
        { header: 'Stock Health', key: 'stockHealth', width: 14, type: 'text' },
        { header: 'Last Updated', key: 'updatedAt', width: 16, type: 'date' }
      ]
    });
  }

  // ── 7. Referral & Commission Report ───────────────────────────────────────
  if (includeType('referrals')) {
    const rows = (allReferrals || [])
      .filter((r) => {
        if (!scope.fullAccess) {
          const hasCustomerAccess =
            scope.allowedCustomerIds.has(r.referrerCustomerId) ||
            (r.referredCustomerId && scope.allowedCustomerIds.has(r.referredCustomerId));
          if (!hasCustomerAccess) return false;
        }
        if (cleanCustFilter && r.referrerCustomerId !== cleanCustFilter && r.referredCustomerId !== cleanCustFilter) {
          return false;
        }
        if (normDistrictFilter !== 'all' && normalizeDistrictName(r.district, 'Thiruvallur').toLowerCase() !== normDistrictFilter) {
          return false;
        }
        return isWithinDateRange(r.createdAt || r.approvedAt, dateRange);
      })
      .map((r) => {
        const reward = Number(r.rewardAmount) || 0;
        const isApproved = String(r.status || '').toLowerCase() === 'approved';
        return {
          referralId: r.referralId || '',
          createdAt: r.createdAt || '',
          referrerCustomerId: r.referrerCustomerId || '',
          referrerName: r.referrerName || '',
          referredName: r.referredName || '',
          referredMobile: r.referredMobile || '',
          district: normalizeDistrictName(r.district, 'Thiruvallur'),
          systemCapacityKw: Number(r.systemCapacityKw) || 0,
          tier: Number(r.referralTier) || 1,
          rewardAmount: reward,
          approvedPayout: isApproved ? reward : 0,
          status: r.status || 'pending_approval',
          approvedAt: r.approvedAt || '',
          appliedToEmi: r.appliedToEmi ? `EMI #${r.appliedEmiNumber || '—'}` : 'Wallet Credit'
        };
      });

    buildBrandedWorksheet(workbook, {
      sheetName: 'Referrals & Commissions',
      reportTitle: 'Referral Conversions & Progressive Commission Payout Report',
      actorLabel,
      dateRangeLabel: dateRange.label,
      rows,
      summaryMetrics: [
        { label: 'Total Referrals:', value: rows.length, numFmt: INT_FMT },
        { label: 'Approved Payouts:', value: rows.reduce((s, r) => s + r.approvedPayout, 0), numFmt: INR_FMT },
        { label: 'Approval Rate:', value: rows.length ? rows.filter((r) => r.status === 'approved').length / rows.length : 0, numFmt: PCT_FMT }
      ],
      columns: [
        { header: 'Referral ID', key: 'referralId', width: 15, type: 'text' },
        { header: 'Submitted Date', key: 'createdAt', width: 14, type: 'date' },
        { header: 'Referrer ID', key: 'referrerCustomerId', width: 15, type: 'text' },
        { header: 'Referrer Name', key: 'referrerName', width: 22, type: 'text' },
        { header: 'Referred Prospect', key: 'referredName', width: 22, type: 'text' },
        { header: 'Prospect Mobile', key: 'referredMobile', width: 15, type: 'text' },
        { header: 'District', key: 'district', width: 14, type: 'text' },
        { header: 'Capacity (kW)', key: 'systemCapacityKw', width: 13, type: 'decimal', sum: 'sum' },
        { header: 'Tier', key: 'tier', width: 8, type: 'int' },
        { header: 'Commission Reward', key: 'rewardAmount', width: 18, type: 'currency', sum: 'sum' },
        { header: 'Approved Payout', key: 'approvedPayout', width: 17, type: 'currency', sum: 'sum' },
        { header: 'Status', key: 'status', width: 16, type: 'text' },
        { header: 'Approved Date', key: 'approvedAt', width: 14, type: 'date' },
        { header: 'EMI Application', key: 'appliedToEmi', width: 16, type: 'text' }
      ]
    });
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const dateStamp = new Date().toISOString().split('T')[0];
  const fileName = `MRS_SOLAR_${cleanType.toUpperCase()}_Report_${dateStamp}.xlsx`;

  return {
    buffer: Buffer.from(buffer),
    fileName,
    reportType: cleanType,
    dateRange: dateRange.label
  };
}
