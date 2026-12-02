/**
 * MRS SOLAR - Grid-Connected Solar Cloud Engine & AI Analytics
 * Provides multi-period generation telemetry (Daily / Monthly / Yearly),
 * bi-directional TNEB grid export accounting (direct grid-connected on-grid),
 * cross-device Web & Android sync metadata, referral linkage resolution,
 * and AI predictions clearly separated from actual verified meter readings.
 */

import { calculateSolarStats, computeTnebSlabBill, getFormattedDate } from './solarStats.js';

const UNITS_PER_KW_DAY = 4.3;
const DEFAULT_TARIFF = 6.5;

// Tamil Nadu seasonal solar irradiance multipliers (Jan - Dec)
const TN_SEASONAL_FACTORS = [0.96, 1.04, 1.12, 1.15, 1.12, 1.02, 0.96, 0.98, 1.00, 0.88, 0.78, 0.86];

export function getIstDateKey(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(date));
  } catch {
    return getFormattedDate(date);
  }
}

export function normalizeMobile(mobile = '') {
  return String(mobile).replace(/\D/g, '').slice(-10);
}

/**
 * Deterministic daily variance for projected/demonstration baseline when actual meter logs are absent.
 */
function deterministicFactor(seedStr = '') {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = ((hash << 5) - hash + seedStr.charCodeAt(i)) | 0;
  }
  const offset = ((Math.abs(hash) % 18) - 9) / 100; // -9% to +9%
  return 1 + offset;
}

/**
 * Builds log lookup keyed by YYYY-MM-DD from customer.solarLogs
 */
function buildActualLogMap(customer) {
  const logs = Array.isArray(customer?.solarLogs) ? customer.solarLogs : [];
  const map = {};
  for (const log of logs) {
    if (!log || !log.date) continue;
    const unitsGen = Number(log.unitsGenerated) || 0;
    const consumed = log.unitsConsumed !== undefined && log.unitsConsumed !== ''
      ? Number(log.unitsConsumed)
      : Math.round(unitsGen * 0.70 * 10) / 10;
    const exported = log.gridExport !== undefined && log.gridExport !== ''
      ? Number(log.gridExport)
      : Math.max(0, Math.round((unitsGen - consumed) * 10) / 10);
    const imported = log.gridImport !== undefined && log.gridImport !== ''
      ? Number(log.gridImport)
      : Math.round(consumed * 0.42 * 10) / 10;

    map[log.date] = {
      date: log.date,
      unitsGenerated: Math.round(unitsGen * 10) / 10,
      runtimeHours: Number(log.runtimeHours) || 7.4,
      unitsConsumed: Math.round(consumed * 10) / 10,
      gridExport: Math.round(exported * 10) / 10,
      gridImport: Math.round(imported * 10) / 10,
      notes: log.notes || '',
      loggedAt: log.loggedAt || null,
      loggedBy: log.loggedBy || 'customer',
      devicePlatform: log.devicePlatform || (String(log.notes || '').includes('Android') ? 'Android App' : 'Web Browser'),
      syncStatus: log.syncedFromOffline ? 'Synced (Offline Queue)' : 'Synced to Cloud',
      isActual: true
    };
  }
  return map;
}

/**
 * Computes a single day's metric combining verified actuals or labeled projected demo yield.
 */
function buildDayPoint(dateObj, customerId, capacity, tariff, logMap) {
  const dateKey = getIstDateKey(dateObj);
  const monthFactor = TN_SEASONAL_FACTORS[dateObj.getMonth()] || 1.0;
  const expectedKwh = Math.round(capacity * UNITS_PER_KW_DAY * monthFactor * 10) / 10;
  const actual = logMap[dateKey];

  if (actual) {
    const perfRatio = expectedKwh > 0
      ? Math.min(130, Math.round((actual.unitsGenerated / expectedKwh) * 100))
      : 100;
    const savingsInr = Math.round(actual.unitsGenerated * tariff);

    return {
      date: dateKey,
      label: dateObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
      shortDay: dateObj.toLocaleDateString('en-US', { weekday: 'short' }),
      actualKwh: actual.unitsGenerated,
      predictedKwh: expectedKwh,
      unitsGenerated: actual.unitsGenerated,
      homeConsumedKwh: actual.unitsConsumed,
      gridExportKwh: actual.gridExport,
      gridImportKwh: actual.gridImport,
      runtimeHours: actual.runtimeHours,
      savingsInr,
      performancePct: perfRatio,
      isActual: true,
      dataLabel: 'Actual Reading',
      sourceDevice: actual.devicePlatform,
      syncStatus: actual.syncStatus,
      loggedAt: actual.loggedAt,
      notes: actual.notes
    };
  }

  const variance = deterministicFactor(`${customerId}_${dateKey}`);
  const demoKwh = Math.round(expectedKwh * variance * 10) / 10;
  const demoHome = Math.round(demoKwh * 0.65 * 10) / 10;
  const demoExport = Math.max(0, Math.round((demoKwh - demoHome) * 10) / 10);
  const demoImport = Math.round(demoHome * 0.42 * 10) / 10;
  const savingsInr = Math.round(demoKwh * tariff);
  const perfRatio = expectedKwh > 0 ? Math.min(115, Math.round((demoKwh / expectedKwh) * 100)) : 96;

  return {
    date: dateKey,
    label: dateObj.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }),
    shortDay: dateObj.toLocaleDateString('en-US', { weekday: 'short' }),
    actualKwh: null,
    predictedKwh: demoKwh,
    unitsGenerated: demoKwh,
    homeConsumedKwh: demoHome,
    gridExportKwh: demoExport,
    gridImportKwh: demoImport,
    runtimeHours: Math.round(7.4 * monthFactor * variance * 10) / 10,
    savingsInr,
    performancePct: perfRatio,
    isActual: false,
    dataLabel: 'Estimated / Demo',
    sourceDevice: 'Solar Cloud Predictor',
    syncStatus: 'Projected Baseline',
    loggedAt: null,
    notes: 'Capacity-based on-grid demonstration estimate (no meter log on date)'
  };
}

/**
 * Generates Monthly (12-Month) series combining actual logs in each month with labeled projections.
 */
function buildMonthlySeries(nowDate, customerId, capacity, tariff, logMap) {
  const months = [];
  const allActualLogs = Object.values(logMap);

  for (let i = 11; i >= 0; i--) {
    const d = new Date(nowDate.getFullYear(), nowDate.getMonth() - i, 1);
    const year = d.getFullYear();
    const month = d.getMonth();
    const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const isCurrentMonth = (year === nowDate.getFullYear() && month === nowDate.getMonth());
    const elapsedDays = isCurrentMonth ? nowDate.getDate() : daysInMonth;

    const monthLogs = allActualLogs.filter(l => String(l.date).startsWith(monthKey));
    const loggedDaysCount = monthLogs.length;
    const actualKwh = Math.round(monthLogs.reduce((sum, l) => sum + l.unitsGenerated, 0) * 10) / 10;
    const actualExport = Math.round(monthLogs.reduce((sum, l) => sum + l.gridExport, 0) * 10) / 10;

    const factor = TN_SEASONAL_FACTORS[month] || 1.0;
    const dailyNominal = capacity * UNITS_PER_KW_DAY * factor;
    const unloggedDays = Math.max(0, elapsedDays - loggedDaysCount);
    const estVariance = deterministicFactor(`${customerId}_${monthKey}`);
    const estimatedKwh = Math.round(unloggedDays * dailyNominal * estVariance * 10) / 10;
    const estimatedExport = Math.round(estimatedKwh * 0.35 * 10) / 10;

    const totalKwh = Math.round((actualKwh + estimatedKwh) * 10) / 10;
    const totalExportKwh = Math.round((actualExport + estimatedExport) * 10) / 10;
    const predictedFullMonthKwh = Math.round(daysInMonth * dailyNominal);
    const savingsInr = Math.round(totalKwh * tariff);
    const expectedToDate = elapsedDays * dailyNominal;
    const performancePct = expectedToDate > 0 ? Math.min(125, Math.round((totalKwh / expectedToDate) * 100)) : 98;

    months.push({
      monthKey,
      label,
      actualKwh,
      estimatedKwh,
      unitsGenerated: totalKwh,
      predictedFullMonthKwh,
      gridExportKwh: totalExportKwh,
      savingsInr,
      loggedDaysCount,
      elapsedDays,
      daysInMonth,
      performancePct,
      hasActualData: loggedDaysCount > 0,
      dataLabel: loggedDaysCount === elapsedDays && elapsedDays > 0
        ? 'Actual Readings'
        : loggedDaysCount > 0
        ? `Mixed (${loggedDaysCount}d Actual + Est.)`
        : 'Estimated / Demo'
    });
  }
  return months;
}

/**
 * Generates Yearly series across installation years + current year + projected benchmark.
 */
function buildYearlySeries(nowDate, customer, capacity, tariff, logMap) {
  const currentYear = nowDate.getFullYear();
  const installDateStr = customer?.installationDate || customer?.loanStartDate || `${currentYear - 1}-01-01`;
  const parsedInstallYear = new Date(installDateStr).getFullYear();
  const startYear = (!isNaN(parsedInstallYear) && parsedInstallYear >= 2020 && parsedInstallYear <= currentYear)
    ? parsedInstallYear
    : currentYear - 2;

  const displayStartYear = Math.min(startYear, currentYear - 2);
  const allActualLogs = Object.values(logMap);
  const years = [];

  for (let y = displayStartYear; y <= currentYear + 1; y++) {
    const isFuture = y > currentYear;
    const yearPrefix = String(y);
    const yearLogs = allActualLogs.filter(l => String(l.date).startsWith(yearPrefix));
    const actualKwh = Math.round(yearLogs.reduce((sum, l) => sum + l.unitsGenerated, 0) * 10) / 10;
    const actualExport = Math.round(yearLogs.reduce((sum, l) => sum + l.gridExport, 0) * 10) / 10;

    let elapsedDays = 365;
    if (y === currentYear) {
      const startOfYear = new Date(currentYear, 0, 1);
      elapsedDays = Math.max(1, Math.floor((nowDate - startOfYear) / (1000 * 60 * 60 * 24)) + 1);
    }

    const unloggedDays = isFuture ? 365 : Math.max(0, elapsedDays - yearLogs.length);
    const yearVariance = deterministicFactor(`${customer?.customerId}_${y}`);
    const annualNominalDay = capacity * UNITS_PER_KW_DAY;
    const estimatedKwh = Math.round(unloggedDays * annualNominalDay * (isFuture ? 1.0 : yearVariance) * 10) / 10;
    const estimatedExport = Math.round(estimatedKwh * 0.35 * 10) / 10;

    const totalKwh = Math.round((actualKwh + estimatedKwh) * 10) / 10;
    const gridExportKwh = Math.round((actualExport + estimatedExport) * 10) / 10;
    const savingsInr = Math.round(totalKwh * tariff);
    const performancePct = isFuture ? 100 : Math.min(120, Math.round((totalKwh / Math.max(1, elapsedDays * annualNominalDay)) * 100));

    years.push({
      year: yearPrefix,
      label: isFuture ? `${yearPrefix} (Proj.)` : yearPrefix,
      actualKwh,
      estimatedKwh,
      unitsGenerated: totalKwh,
      gridExportKwh,
      savingsInr,
      performancePct,
      loggedDaysCount: yearLogs.length,
      isFuturePrediction: isFuture,
      dataLabel: isFuture
        ? 'AI Year Forecast'
        : yearLogs.length > 0
        ? `Actual (${yearLogs.length}d) + Est.`
        : 'Estimated / Demo'
    });
  }

  return years;
}

/**
 * Computes AI Solar Analytics:
 * - Next 7-day & 30-day predictions
 * - Monthly savings predictions (using TANGEDCO LT-1A slab rules)
 * - Unusual generation drop alerts (from actual readings)
 * - Grid-connected maintenance recommendations
 * - Automated monthly report
 */
function buildAiSolarAnalytics({ customer, capacity, tariff, dailySeries, monthlySeries, performanceRatioPct, isActualToday }) {
  const now = new Date();
  const currentMonthFactor = TN_SEASONAL_FACTORS[now.getMonth()] || 1.0;
  const nextMonthFactor = TN_SEASONAL_FACTORS[(now.getMonth() + 1) % 12] || 1.0;

  // Calibration ratio from actual readings if available
  const actualDays = dailySeries.filter(d => d.isActual);
  let calibrationRatio = 1.0;
  if (actualDays.length > 0) {
    const avgPerf = actualDays.reduce((s, d) => s + d.performancePct, 0) / actualDays.length;
    calibrationRatio = Math.max(0.7, Math.min(1.15, avgPerf / 100));
  }

  const predictedNext7DaysKwh = Math.round(capacity * UNITS_PER_KW_DAY * 7 * currentMonthFactor * calibrationRatio * 10) / 10;
  const predictedNext30DaysKwh = Math.round(capacity * UNITS_PER_KW_DAY * 30 * nextMonthFactor * calibrationRatio);

  // TNEB bi-monthly net-metering savings prediction
  const predictedMonthlyExportKwh = Math.round(predictedNext30DaysKwh * 0.36);
  const predictedMonthlySelfConsumedKwh = predictedNext30DaysKwh - predictedMonthlyExportKwh;
  const assumedBiMonthlyGrossImport = Math.max(300, Math.round(capacity * 180));
  const netBiMonthlyUnits = Math.max(0, assumedBiMonthlyGrossImport - (predictedMonthlyExportKwh * 2));
  const billWithoutSolar = computeTnebSlabBill(assumedBiMonthlyGrossImport);
  const billWithSolar = computeTnebSlabBill(netBiMonthlyUnits);
  const predictedBiMonthlySavingsInr = Math.max(Math.round(predictedNext30DaysKwh * 2 * tariff), billWithoutSolar - billWithSolar);
  const predictedMonthlySavingsInr = Math.round(predictedBiMonthlySavingsInr / 2);

  // Detect Unusual Generation Drop Alerts strictly from ACTUAL recorded logs
  const dropAlerts = [];
  const allLogs = Array.isArray(customer?.solarLogs) ? customer.solarLogs : [];
  for (const log of allLogs.slice(0, 30)) {
    const u = Number(log.unitsGenerated) || 0;
    const logDate = new Date(log.date);
    const mFactor = !isNaN(logDate.getTime()) ? (TN_SEASONAL_FACTORS[logDate.getMonth()] || 1.0) : 1.0;
    const expectedDay = capacity * UNITS_PER_KW_DAY * mFactor;

    if (expectedDay > 0 && u < expectedDay * 0.65) {
      const dropPct = Math.round(((expectedDay - u) / expectedDay) * 100);
      dropAlerts.push({
        id: `DROP-${log.date}`,
        date: log.date,
        actualKwh: u,
        expectedKwh: Math.round(expectedDay * 10) / 10,
        dropPercentage: dropPct,
        severity: dropPct >= 50 ? 'high' : 'warning',
        title: dropPct >= 50
          ? `Critical Solar Drop (-${dropPct}%) on ${log.date}`
          : `Unusual Output Dip (-${dropPct}%) on ${log.date}`,
        causeAnalysis: 'Likely heavy cloud/monsoon cover, panel surface dust accumulation, or daytime TNEB grid outage (anti-islanding grid-tie pause).',
        actionItem: 'Inspect string inverter LED status & clean panels with clean water before 8:00 AM.'
      });
    }
  }

  // Solar Performance Recommendations (direct grid-connected on-grid)
  const recommendations = [
    {
      id: 'REC-LOAD-SHIFT',
      category: 'Grid Export & Self-Consumption',
      priority: 'High',
      title: 'Run Heavy Home Loads Between 10:00 AM – 3:00 PM',
      detail: `Running washing machines, water pumps, and daytime ACs while your ${capacity} kW grid-tied array peaks uses solar power directly without drawing paid TNEB units.`
    },
    {
      id: 'REC-CLEAN',
      category: 'Panel Hygiene',
      priority: dropAlerts.length > 0 ? 'Urgent' : 'Medium',
      title: 'Bi-Weekly Early Morning Panel Water Rinse',
      detail: 'Coastal & road dust in Tamil Nadu reduces output by 8%–15%. Rinse panels before 8:00 AM with soft water (never scrub hot glass at noon).'
    },
    {
      id: 'REC-NETMETER',
      category: 'TNEB Net-Meter Optimization',
      priority: 'Normal',
      title: 'Monitor Bi-Directional EB Export Balance',
      detail: `Your array exports surplus daytime energy directly to TANGEDCO, keeping Net Units low so you retain Tamil Nadu's 100 Free Units domestic benefit.`
    }
  ];

  if (!isActualToday) {
    recommendations.unshift({
      id: 'REC-SYNC-ACTUAL',
      category: 'Cloud Telemetry Sync',
      priority: 'Recommended',
      title: 'Log Today’s String Inverter Reading for Actual Tracking',
      detail: 'Today’s card currently shows capacity-based demonstration yield. Tap "Sync / Log Reading" on Web or Android App to store your actual inverter kWh in Solar Cloud.'
    });
  }

  // Current Month Automated Report
  const currentMonthStats = monthlySeries[monthlySeries.length - 1] || {};
  const reportMonthLabel = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthlyReport = {
    reportId: `RPT-${customer?.customerId || 'DEMO'}-${currentMonthStats.monthKey || getIstDateKey(now).slice(0, 7)}`,
    reportMonth: reportMonthLabel,
    monthKey: currentMonthStats.monthKey || getIstDateKey(now).slice(0, 7),
    customerId: customer?.customerId || 'SOL-DEMO',
    customerName: customer?.fullName || 'Authorized Customer',
    systemCapacityKw: capacity,
    systemArchitecture: 'Grid-Connected On-Grid Solar',
    totalGeneratedKwh: currentMonthStats.unitsGenerated || 0,
    actualKwhShare: currentMonthStats.actualKwh || 0,
    estimatedKwhShare: currentMonthStats.estimatedKwh || 0,
    actualLoggedDays: currentMonthStats.loggedDaysCount || 0,
    totalElapsedDays: currentMonthStats.elapsedDays || now.getDate(),
    gridExportKwh: currentMonthStats.gridExportKwh || 0,
    estimatedSavingsInr: currentMonthStats.savingsInr || 0,
    co2AvoidedKg: Math.round((currentMonthStats.unitsGenerated || 0) * 0.82),
    performanceScorePct: performanceRatioPct,
    dropAlertsCount: dropAlerts.length,
    generatedAt: new Date().toISOString(),
    executiveSummary: `${capacity} kW grid-connected solar plant produced ${currentMonthStats.unitsGenerated || 0} kWh in ${reportMonthLabel} (${currentMonthStats.actualKwh || 0} kWh verified actual + ${currentMonthStats.estimatedKwh || 0} kWh projected baseline), exporting ${currentMonthStats.gridExportKwh || 0} kWh directly to the TANGEDCO EB grid and saving an estimated ₹${(currentMonthStats.savingsInr || 0).toLocaleString('en-IN')}.`
  };

  return {
    methodologyBadge: 'AI Projections & Weather-Calibrated Estimates vs Verified Meter Actuals',
    predictions: {
      isPrediction: true,
      label: 'Estimated AI Prediction',
      next7DaysKwh: predictedNext7DaysKwh,
      next30DaysKwh: predictedNext30DaysKwh,
      predictedMonthlyExportKwh,
      predictedMonthlySelfConsumedKwh,
      predictedMonthlySavingsInr,
      predictedBiMonthlySavingsInr,
      confidenceNote: actualDays.length >= 3
        ? `Calibrated using ${actualDays.length} actual meter log(s) + Tamil Nadu solar irradiance curve`
        : 'Projected using installed kW capacity + Tamil Nadu seasonal solar irradiance curve'
    },
    dropAlerts,
    recommendations,
    monthlyReport
  };
}

/**
 * Generates the complete authenticated Solar Cloud payload for a single authorized customer.
 */
export function buildCustomerSolarCloudData({
  customer,
  cloudRecord = null,
  referralContext = null
}) {
  const now = new Date();
  const capacity = Number(customer?.solarCapacity) || 3;
  const tariff = Number(customer?.tariffPerUnit) || DEFAULT_TARIFF;
  const logMap = buildActualLogMap(customer);
  const baseStats = calculateSolarStats(customer);

  // Daily chart series (Last 14 days ending today IST)
  const dailySeries = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    dailySeries.push(buildDayPoint(d, customer?.customerId || 'SOL', capacity, tariff, logMap));
  }

  // Monthly chart series (Last 12 months)
  const monthlySeries = buildMonthlySeries(now, customer?.customerId || 'SOL', capacity, tariff, logMap);

  // Yearly chart series
  const yearlySeries = buildYearlySeries(now, customer, capacity, tariff, logMap);

  const todayPoint = dailySeries[dailySeries.length - 1];
  const currentMonthPoint = monthlySeries[monthlySeries.length - 1];

  // Aggregate lifetime totals
  const actualLogsList = Object.values(logMap).sort((a, b) => new Date(b.date) - new Date(a.date));
  const totalActualUnits = Math.round(actualLogsList.reduce((s, l) => s + l.unitsGenerated, 0) * 10) / 10;
  const totalEnergyGeneratedKwh = Math.round(Math.max(baseStats.lifetimeUnits, totalActualUnits));
  const totalEstimatedBaselineKwh = Math.max(0, Math.round((totalEnergyGeneratedKwh - totalActualUnits) * 10) / 10);

  // Lifetime grid export (combine actual exported sum + baseline export for remaining lifetime units)
  const totalActualExport = actualLogsList.reduce((s, l) => s + l.gridExport, 0);
  const totalEbGridExportKwh = Math.round((totalActualExport + (totalEstimatedBaselineKwh * 0.35)) * 10) / 10;
  const estimatedElectricitySavingsInr = Math.round(totalEnergyGeneratedKwh * tariff);

  // Performance ratio across logged actuals or nominal capacity expectation
  let performanceRatioPct = 96;
  if (actualLogsList.length > 0) {
    const recentLogs = actualLogsList.slice(0, 14);
    const ratios = recentLogs.map(l => {
      const dt = new Date(l.date);
      const mf = !isNaN(dt.getTime()) ? (TN_SEASONAL_FACTORS[dt.getMonth()] || 1.0) : 1.0;
      const nominal = capacity * UNITS_PER_KW_DAY * mf;
      return nominal > 0 ? Math.min(125, (l.unitsGenerated / nominal) * 100) : 100;
    });
    performanceRatioPct = Math.round(ratios.reduce((a, b) => a + b, 0) / ratios.length);
  }

  const aiAnalytics = buildAiSolarAnalytics({
    customer,
    capacity,
    tariff,
    dailySeries,
    monthlySeries,
    performanceRatioPct,
    isActualToday: todayPoint.isActual
  });

  // Generation history: show all actual recorded readings first + last 7 days benchmark clearly marked
  const actualHistoryRows = actualLogsList.map(l => {
    const dt = new Date(l.date);
    const mf = !isNaN(dt.getTime()) ? (TN_SEASONAL_FACTORS[dt.getMonth()] || 1.0) : 1.0;
    const exp = capacity * UNITS_PER_KW_DAY * mf;
    const perf = exp > 0 ? Math.min(130, Math.round((l.unitsGenerated / exp) * 100)) : 100;
    return {
      id: `ACT-${l.date}`,
      date: l.date,
      unitsGenerated: l.unitsGenerated,
      homeConsumedKwh: l.unitsConsumed,
      gridExportKwh: l.gridExport,
      gridImportKwh: l.gridImport,
      runtimeHours: l.runtimeHours,
      savingsInr: Math.round(l.unitsGenerated * tariff),
      performancePct: perf,
      isActual: true,
      dataLabel: 'Actual Reading',
      sourceDevice: l.devicePlatform,
      syncStatus: l.syncStatus,
      loggedAt: l.loggedAt,
      notes: l.notes
    };
  });

  const existingActualDates = new Set(actualHistoryRows.map(r => r.date));
  const demoFallbackRows = dailySeries
    .filter(d => !d.isActual && !existingActualDates.has(d.date))
    .reverse()
    .map(d => ({
      id: `DEMO-${d.date}`,
      date: d.date,
      unitsGenerated: d.unitsGenerated,
      homeConsumedKwh: d.homeConsumedKwh,
      gridExportKwh: d.gridExportKwh,
      gridImportKwh: d.gridImportKwh,
      runtimeHours: d.runtimeHours,
      savingsInr: d.savingsInr,
      performancePct: d.performancePct,
      isActual: false,
      dataLabel: 'Estimated / Demo',
      sourceDevice: d.sourceDevice,
      syncStatus: d.syncStatus,
      loggedAt: null,
      notes: d.notes
    }));

  const generationHistory = [...actualHistoryRows, ...demoFallbackRows].sort(
    (a, b) => new Date(b.date) - new Date(a.date)
  );

  const lastSyncedAt = cloudRecord?.lastSyncedAt || actualLogsList[0]?.loggedAt || now.toISOString();

  return {
    account: {
      customerId: customer?.customerId,
      fullName: customer?.fullName,
      district: customer?.district || 'Thiruvallur',
      solarCapacityKw: capacity,
      solarBrand: customer?.solarBrand || 'Tier-1 Mono PERC Grid-Tied',
      tnebConsumerNumber: customer?.tnebConsumerNumber || '',
      installationDate: customer?.installationDate || customer?.loanStartDate || '',
      systemArchitecture: 'Grid-Connected On-Grid Solar',
      hasLiveHardwareMeter: actualLogsList.length > 0,
      referralContext: referralContext || null
    },
    kpis: {
      totalEnergyGeneratedKwh,
      actualLoggedTotalKwh: totalActualUnits,
      estimatedBaselineTotalKwh: totalEstimatedBaselineKwh,
      todayGenerationKwh: todayPoint.unitsGenerated,
      todayIsActual: todayPoint.isActual,
      todayDataLabel: todayPoint.dataLabel,
      monthlyGenerationKwh: currentMonthPoint.unitsGenerated,
      monthlyActualKwh: currentMonthPoint.actualKwh,
      monthlyEstimatedKwh: currentMonthPoint.estimatedKwh,
      totalEbGridExportKwh,
      estimatedElectricitySavingsInr,
      solarSystemPerformancePct: performanceRatioPct,
      performanceStatus: aiAnalytics.dropAlerts.length > 0
        ? 'Attention Needed'
        : performanceRatioPct >= 90
        ? 'Optimal Output'
        : 'Moderate Output',
      co2OffsetKg: Math.round(totalEnergyGeneratedKwh * 0.82),
      treesEquivalent: Math.round((totalEnergyGeneratedKwh * 0.82) / 22),
      actualLoggedDaysCount: actualLogsList.length
    },
    cloudSync: {
      lastSyncedAt,
      lastSyncDevice: cloudRecord?.lastSyncDevice || actualLogsList[0]?.devicePlatform || 'Web Browser',
      syncedPlatforms: cloudRecord?.syncedPlatforms || ['Web Browser', 'Android App'],
      autoSyncEnabled: cloudRecord?.autoSyncEnabled !== undefined ? Boolean(cloudRecord.autoSyncEnabled) : true,
      syncIntervalSeconds: 30,
      cloudRecordId: cloudRecord?._id || null,
      recentSyncEvents: (cloudRecord?.syncHistory || []).slice(0, 8)
    },
    charts: {
      daily: dailySeries,
      monthly: monthlySeries,
      yearly: yearlySeries
    },
    history: generationHistory,
    aiAnalytics,
    netMeterTally: baseStats.netMeterTally ? {
      ...baseStats.netMeterTally,
      systemType: 'grid-connected-on-grid',
      systemDescription: 'Grid-Connected On-Grid Rooftop Solar with Bi-Directional Net Metering'
    } : null
  };
}

/**
 * Resolves referral-linked installations cleanly across existing customers, referrals, and leads collections
 * WITHOUT creating duplicate customer records.
 */
export function resolveReferralAssociations(customers = [], referrals = [], leads = []) {
  const customerById = new Map();
  const customerByMobile = new Map();

  for (const c of customers) {
    if (c.customerId) customerById.set(c.customerId, c);
    const mob = normalizeMobile(c.mobileNumber);
    if (mob.length === 10) customerByMobile.set(mob, c);
  }

  const associationsByCustomerId = new Map();

  // 1. Check referrals collection
  for (const ref of referrals) {
    const refMob = normalizeMobile(ref.referredMobile);
    const linkedCustomer = (ref.referredCustomerId && customerById.get(ref.referredCustomerId))
      || (refMob.length === 10 ? customerByMobile.get(refMob) : null);

    if (linkedCustomer) {
      associationsByCustomerId.set(linkedCustomer.customerId, {
        isReferralLinked: true,
        referralId: ref.referralId || ref._id,
        referralCode: `MRS-${String(ref.referrerCustomerId || '').replace(/[^a-zA-Z0-9]/g, '')}`,
        referrerCustomerId: ref.referrerCustomerId,
        referrerName: ref.referrerName,
        referralStatus: ref.status,
        rewardAmount: Number(ref.rewardAmount) || 1000,
        linkedVia: ref.referredCustomerId ? 'Customer ID' : 'Mobile Match'
      });
    }
  }

  // 2. Check customer direct referredBy fields or leads collection
  for (const c of customers) {
    if (associationsByCustomerId.has(c.customerId)) continue;

    let refCode = c.referralCode || '';
    let refByCustId = c.referredByCustomerId || '';

    if (!refCode && !refByCustId) {
      const cMob = normalizeMobile(c.mobileNumber);
      const matchedLead = leads.find(l =>
        l.referralCode &&
        l.referralCode !== 'DIRECT_PORTAL' &&
        cMob.length === 10 &&
        normalizeMobile(l.mobileNumber) === cMob
      );
      if (matchedLead) {
        refCode = matchedLead.referralCode;
      }
    }

    if (refCode || refByCustId) {
      const cleanCode = String(refCode).replace(/^MRS-/i, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      const referrerCust = refByCustId
        ? customerById.get(refByCustId)
        : customers.find(x => String(x.customerId || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === cleanCode);

      associationsByCustomerId.set(c.customerId, {
        isReferralLinked: true,
        referralId: null,
        referralCode: refCode || (referrerCust ? `MRS-${referrerCust.customerId.replace(/[^a-zA-Z0-9]/g, '')}` : ''),
        referrerCustomerId: referrerCust?.customerId || refByCustId || null,
        referrerName: referrerCust?.fullName || 'Registered Referrer',
        referralStatus: 'registered',
        rewardAmount: null,
        linkedVia: 'Customer Profile'
      });
    }
  }

  return associationsByCustomerId;
}
