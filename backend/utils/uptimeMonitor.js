import crypto from 'crypto';
import { checkDatabaseHealth, db } from '../database/db.js';
import { sendEmail } from './email.js';

const UPTIMEROBOT_API_URL = 'https://api.uptimerobot.com/v2';
const DEFAULT_FRONTEND_URL = 'https://mrs-solar-yj6e.vercel.app';
const HISTORY_COLLECTION = 'availability_history';
const INCIDENT_COLLECTION = 'availability_incidents';
const STATE_KEY = 'availability_service_state';
const MAX_HISTORY_RECORDS = 400;
const MAX_INCIDENTS = 100;

export function getMonitoredUrls() {
  const frontendUrl = (process.env.UPTIMEROBOT_FRONTEND_URL || process.env.FRONTEND_URL || DEFAULT_FRONTEND_URL).trim();
  const backendHealthUrl = (process.env.UPTIMEROBOT_BACKEND_HEALTH_URL || '').trim();
  return { frontendUrl, backendHealthUrl };
}

export function mapUptimeRobotStatus(code) {
  const num = Number(code);
  if (num === 2) return 'up';
  if (num === 8) return 'degraded';
  if (num === 9) return 'down';
  if (num === 0) return 'paused';
  return 'unknown';
}

export function sanitizeServiceUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(rawUrl).split('?')[0];
  }
}

/**
 * Probes an HTTP(S) target cleanly and classifies its HTTP response status without leaking internals.
 */
export async function probeHttpTarget(targetUrl, { fetchFn = globalThis.fetch, timeoutMs = 7000 } = {}) {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();

  if (!targetUrl || typeof fetchFn !== 'function') {
    return {
      status: 'unknown',
      httpStatus: null,
      responseTimeMs: null,
      checkedAt
    };
  }

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response = await fetchFn(targetUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal
    });

    if (response.status === 405 || response.status === 501) {
      response = await fetchFn(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal
      });
    }

    const responseTimeMs = Date.now() - startedAt;
    const httpStatus = Number(response.status) || 0;
    let status = 'down';
    if (httpStatus >= 200 && httpStatus < 400) {
      status = 'up';
    } else if (httpStatus >= 400 && httpStatus < 500) {
      status = 'degraded';
    }

    return {
      status,
      httpStatus,
      responseTimeMs,
      checkedAt
    };
  } catch {
    return {
      status: 'down',
      httpStatus: 0,
      responseTimeMs: Date.now() - startedAt,
      checkedAt,
      errorCode: 'HTTP_UNREACHABLE'
    };
  } finally {
    clearTimeout(timerId);
  }
}

export async function dispatchAvailabilityNotification({
  type, // 'downtime' | 'recovery'
  serviceKey,
  serviceLabel,
  httpStatus = null,
  durationSeconds = null,
  source = 'availability_probe',
  isTest = false,
  details = '',
  emailFn = sendEmail
}) {
  const label = serviceLabel || serviceKey || 'MRS SOLAR Service';
  const prefix = isTest ? '[TEST] ' : '';
  const isDown = type === 'downtime';

  const notifTitle = isDown
    ? `${prefix}🚨 Service Downtime Alert: ${label}`
    : `${prefix}✅ Service Recovered: ${label}`;

  const statusText = httpStatus !== null && httpStatus !== undefined ? `HTTP ${httpStatus}` : 'Unreachable';
  const durationText =
    durationSeconds !== null && durationSeconds !== undefined
      ? ` (Downtime lasted ${durationSeconds}s)`
      : '';

  const notifMessage = isDown
    ? `${label} reported downtime (${statusText}) via ${source}.${details ? ` ${details}` : ''}`
    : `${label} has recovered and is operational (${statusText})${durationText} via ${source}.`;

  try {
    await db.create('notifications', {
      role: 'admin',
      type: isDown ? 'SYSTEM_DOWNTIME_ALERT' : 'SYSTEM_RECOVERY_ALERT',
      title: notifTitle,
      message: notifMessage,
      serviceKey,
      isTest: Boolean(isTest),
      read: false,
      createdAt: new Date().toISOString()
    });
  } catch (err) {
    console.warn('[Availability] Admin notification save warning:', err?.message);
  }

  const recipient = (process.env.AVAILABILITY_ALERT_EMAIL || process.env.EMAIL_USER || '').trim();
  if (recipient && typeof emailFn === 'function') {
    try {
      await emailFn(
        {
          to: recipient,
          subject: `${notifTitle} | MRS SOLAR Monitoring`,
          html: `
            <div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">
              <h2 style="margin:0 0 12px;color:${isDown ? '#dc2626' : '#059669'};">${notifTitle}</h2>
              <p style="font-size:14px;color:#334155;line-height:1.5;">${notifMessage}</p>
              <table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:13px;color:#475569;">
                <tr><td style="padding:6px 0;font-weight:bold;">Service Component</td><td>${label}</td></tr>
                <tr><td style="padding:6px 0;font-weight:bold;">HTTP Status</td><td>${statusText}</td></tr>
                <tr><td style="padding:6px 0;font-weight:bold;">Alert Source</td><td>${source}</td></tr>
                <tr><td style="padding:6px 0;font-weight:bold;">Timestamp (UTC)</td><td>${new Date().toISOString()}</td></tr>
              </table>
            </div>
          `
        },
        `Availability ${type} alert (${label})`
      );
    } catch (emailErr) {
      console.warn('[Availability] Alert email delivery note:', emailErr?.message);
    }
  }

  return { notified: true, title: notifTitle, message: notifMessage };
}

async function processServiceTransition({
  serviceKey,
  serviceLabel,
  currentStatus,
  httpStatus,
  previousState,
  source = 'availability_probe',
  sendAlerts = true,
  isTest = false,
  emailFn = sendEmail
}) {
  const prevEntry = previousState?.[serviceKey] || { status: 'up', downSince: null };
  const nowIso = new Date().toISOString();
  let transition = null;

  if (currentStatus === 'down' && prevEntry.status !== 'down') {
    const incident = await db.create(INCIDENT_COLLECTION, {
      incidentId: `INC-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`,
      serviceKey,
      serviceLabel,
      status: 'open',
      httpStatus: httpStatus ?? 0,
      startedAt: nowIso,
      resolvedAt: null,
      durationSeconds: null,
      source,
      isTest: Boolean(isTest)
    });

    if (sendAlerts) {
      await dispatchAvailabilityNotification({
        type: 'downtime',
        serviceKey,
        serviceLabel,
        httpStatus,
        source,
        isTest,
        emailFn
      });
    }

    transition = { type: 'downtime', serviceKey, incidentId: incident.incidentId };
    return {
      nextEntry: { status: 'down', downSince: nowIso, activeIncidentId: incident._id },
      transition
    };
  }

  if (currentStatus === 'up' && prevEntry.status === 'down') {
    const downSinceMs = prevEntry.downSince ? new Date(prevEntry.downSince).getTime() : Date.now();
    const durationSeconds = Math.max(1, Math.round((Date.now() - downSinceMs) / 1000));

    if (prevEntry.activeIncidentId) {
      await db
        .updateOne(
          INCIDENT_COLLECTION,
          { _id: prevEntry.activeIncidentId },
          {
            status: 'resolved',
            resolvedAt: nowIso,
            durationSeconds,
            recoveryHttpStatus: httpStatus ?? 200
          }
        )
        .catch(() => {});
    } else {
      await db.create(INCIDENT_COLLECTION, {
        incidentId: `INC-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex')}`,
        serviceKey,
        serviceLabel,
        status: 'resolved',
        httpStatus: httpStatus ?? 200,
        startedAt: prevEntry.downSince || nowIso,
        resolvedAt: nowIso,
        durationSeconds,
        source,
        isTest: Boolean(isTest)
      });
    }

    if (sendAlerts) {
      await dispatchAvailabilityNotification({
        type: 'recovery',
        serviceKey,
        serviceLabel,
        httpStatus: httpStatus ?? 200,
        durationSeconds,
        source,
        isTest,
        emailFn
      });
    }

    transition = { type: 'recovery', serviceKey, durationSeconds };
    return {
      nextEntry: { status: 'up', downSince: null, activeIncidentId: null },
      transition
    };
  }

  return {
    nextEntry: {
      status: currentStatus,
      downSince: currentStatus === 'down' ? prevEntry.downSince || nowIso : null,
      activeIncidentId: currentStatus === 'down' ? prevEntry.activeIncidentId || null : null
    },
    transition
  };
}

/**
 * Probes Frontend, Backend API (/api/health), and Database connectivity separately,
 * persists availability history, and triggers downtime/recovery notifications on state changes.
 */
export async function runAvailabilityProbe({
  triggeredBy = 'manual',
  frontendUrl: frontendOverride,
  backendHealthUrl: backendOverride,
  fetchFn = globalThis.fetch,
  dbCheckFn = checkDatabaseHealth,
  sendAlerts = true,
  emailFn = sendEmail
} = {}) {
  const { frontendUrl: envFrontendUrl, backendHealthUrl: envBackendHealthUrl } = getMonitoredUrls();
  const targetFrontendUrl = frontendOverride || envFrontendUrl;
  const selfPort = process.env.PORT || 5000;
  const targetBackendUrl = backendOverride || envBackendHealthUrl || `http://127.0.0.1:${selfPort}/api/health`;

  const [frontendCheck, backendCheck, databaseCheck] = await Promise.all([
    probeHttpTarget(targetFrontendUrl, { fetchFn }),
    backendOverride || envBackendHealthUrl
      ? probeHttpTarget(targetBackendUrl, { fetchFn })
      : Promise.resolve({
          status: 'up',
          httpStatus: 200,
          responseTimeMs: 1,
          checkedAt: new Date().toISOString()
        }),
    dbCheckFn()
  ]);

  const backendEffectiveStatus =
    backendCheck.status === 'down'
      ? 'down'
      : databaseCheck.status === 'down' && !backendOverride && !envBackendHealthUrl
        ? 'degraded'
        : backendCheck.status;

  const backendEffectiveHttp =
    !backendOverride && !envBackendHealthUrl && databaseCheck.status === 'down'
      ? 503
      : backendCheck.httpStatus;

  const overallStatus =
    frontendCheck.status === 'down' || backendEffectiveStatus === 'down' || databaseCheck.status === 'down'
      ? 'degraded'
      : frontendCheck.status === 'degraded' || backendEffectiveStatus === 'degraded' || databaseCheck.status === 'degraded'
        ? 'degraded'
        : 'up';

  const checkedAt = new Date().toISOString();

  // State transition detection & alerts
  const stateDoc = await db.findOne('settings', { key: STATE_KEY }).catch(() => null);
  const previousState = stateDoc?.services || {};

  const fTrans = await processServiceTransition({
    serviceKey: 'frontend',
    serviceLabel: 'Frontend Website',
    currentStatus: frontendCheck.status,
    httpStatus: frontendCheck.httpStatus,
    previousState,
    source: triggeredBy,
    sendAlerts,
    emailFn
  });
  const bTrans = await processServiceTransition({
    serviceKey: 'backend',
    serviceLabel: 'Backend API (/api/health)',
    currentStatus: backendEffectiveStatus,
    httpStatus: backendEffectiveHttp,
    previousState,
    source: triggeredBy,
    sendAlerts,
    emailFn
  });
  const dTrans = await processServiceTransition({
    serviceKey: 'database',
    serviceLabel: 'Database Connectivity',
    currentStatus: databaseCheck.status,
    httpStatus: databaseCheck.status === 'up' ? 200 : 503,
    previousState,
    source: triggeredBy,
    sendAlerts,
    emailFn
  });

  const nextState = {
    frontend: fTrans.nextEntry,
    backend: bTrans.nextEntry,
    database: dTrans.nextEntry
  };

  if (stateDoc) {
    await db.updateOne('settings', { _id: stateDoc._id }, { services: nextState, updatedAt: checkedAt }).catch(() => {});
  } else {
    await db.create('settings', { key: STATE_KEY, services: nextState, updatedAt: checkedAt }).catch(() => {});
  }

  // Record history bounded safely
  try {
    const existing = (await db.find(HISTORY_COLLECTION)) || [];
    if (existing.length > MAX_HISTORY_RECORDS) {
      const oldest = [...existing]
        .sort((a, b) => new Date(a.checkedAt) - new Date(b.checkedAt))
        .slice(0, existing.length - (MAX_HISTORY_RECORDS - 25));
      await Promise.all(oldest.map((row) => db.deleteOne(HISTORY_COLLECTION, { _id: row._id }).catch(() => {})));
    }
  } catch {}

  const historyEntry = await db.create(HISTORY_COLLECTION, {
    checkedAt,
    triggeredBy,
    overallStatus,
    frontend: {
      status: frontendCheck.status,
      httpStatus: frontendCheck.httpStatus,
      responseTimeMs: frontendCheck.responseTimeMs,
      targetUrl: sanitizeServiceUrl(targetFrontendUrl)
    },
    backend: {
      status: backendEffectiveStatus,
      httpStatus: backendEffectiveHttp,
      responseTimeMs: backendCheck.responseTimeMs,
      targetUrl: sanitizeServiceUrl(targetBackendUrl)
    },
    database: {
      status: databaseCheck.status,
      latencyMs: databaseCheck.latencyMs
    }
  });

  // Bound incident log cleanly too
  try {
    const allInc = (await db.find(INCIDENT_COLLECTION)) || [];
    if (allInc.length > MAX_INCIDENTS) {
      const oldInc = [...allInc]
        .sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt))
        .slice(0, allInc.length - MAX_INCIDENTS);
      await Promise.all(oldInc.map((row) => db.deleteOne(INCIDENT_COLLECTION, { _id: row._id }).catch(() => {})));
    }
  } catch {}

  return {
    snapshot: historyEntry,
    transitions: [fTrans.transition, bTrans.transition, dTrans.transition].filter(Boolean)
  };
}

/**
 * Fetches live monitor telemetry from UptimeRobot v2 API (Backend ONLY; never returns API key).
 */
export async function fetchUptimeRobotMonitors({
  apiKey = process.env.UPTIMEROBOT_API_KEY,
  fetchFn = globalThis.fetch
} = {}) {
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!cleanKey) {
    return { configured: false, monitors: [] };
  }

  const form = new URLSearchParams();
  form.append('api_key', cleanKey);
  form.append('format', 'json');
  form.append('logs', '1');
  form.append('response_times', '1');
  form.append('custom_uptime_ratios', '1-7-30');

  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetchFn(`${UPTIMEROBOT_API_URL}/getMonitors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal
    });
    const json = await res.json();
    if (json.stat !== 'ok') {
      return { configured: true, ok: false, monitors: [], error: 'UptimeRobot API returned error status' };
    }

    const monitors = (json.monitors || []).map((m) => ({
      id: m.id,
      friendlyName: m.friendly_name,
      url: sanitizeServiceUrl(m.url),
      type: Number(m.type) === 4 ? 'keyword' : 'https',
      status: mapUptimeRobotStatus(m.status),
      intervalSeconds: Number(m.interval) || 300,
      uptimeRatios: m.custom_uptime_ratio ? String(m.custom_uptime_ratio).split('-') : [],
      averageResponseTimeMs: Number(m.average_response_time) || null,
      recentLogs: (m.logs || []).slice(0, 6).map((l) => ({
        type: Number(l.type) === 1 ? 'down' : Number(l.type) === 2 ? 'up' : 'info',
        datetime: l.datetime ? new Date(Number(l.datetime) * 1000).toISOString() : null,
        durationSeconds: Number(l.duration) || 0,
        reason: l.reason?.detail || l.reason?.code || ''
      }))
    }));

    return { configured: true, ok: true, monitors };
  } catch {
    return { configured: true, ok: false, monitors: [], error: 'UptimeRobot API unreachable' };
  } finally {
    clearTimeout(timerId);
  }
}

/**
 * Ensures MRS SOLAR Frontend and Backend /api/health monitors exist on UptimeRobot with alert contacts attached.
 */
export async function ensureUptimeRobotMonitors({
  apiKey = process.env.UPTIMEROBOT_API_KEY,
  frontendUrl,
  backendHealthUrl,
  fetchFn = globalThis.fetch
} = {}) {
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!cleanKey) {
    return { success: false, configured: false, message: 'UPTIMEROBOT_API_KEY is not configured in backend environment.' };
  }

  const urls = getMonitoredUrls();
  const targetFrontend = frontendUrl || urls.frontendUrl;
  const targetBackend = backendHealthUrl || urls.backendHealthUrl;

  const existing = await fetchUptimeRobotMonitors({ apiKey: cleanKey, fetchFn });

  // Fetch alert contacts so downtime & recovery emails are automatically enabled
  let alertContactIds = '';
  try {
    const contactForm = new URLSearchParams();
    contactForm.append('api_key', cleanKey);
    contactForm.append('format', 'json');
    const cRes = await fetchFn(`${UPTIMEROBOT_API_URL}/getAlertContacts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: contactForm.toString()
    });
    const cJson = await cRes.json();
    if (cJson.stat === 'ok' && Array.isArray(cJson.alert_contacts)) {
      alertContactIds = cJson.alert_contacts
        .filter((c) => Number(c.status) === 2)
        .map((c) => `${c.id}_0_0`)
        .join('-');
    }
  } catch {}

  const desiredMonitors = [];
  if (targetFrontend) {
    desiredMonitors.push({
      friendly_name: 'MRS SOLAR - Production Frontend',
      url: targetFrontend,
      type: '1', // HTTP(s)
      interval: '300'
    });
  }
  if (targetBackend) {
    desiredMonitors.push({
      friendly_name: 'MRS SOLAR - Backend API Health',
      url: targetBackend,
      type: '4', // Keyword monitor
      keyword_type: '2', // Exists
      keyword_value: '"ok"',
      interval: '300'
    });
  }

  const created = [];
  const skipped = [];

  for (const spec of desiredMonitors) {
    const alreadyExists = (existing.monitors || []).some(
      (m) => m.url === sanitizeServiceUrl(spec.url) || m.friendlyName === spec.friendly_name
    );
    if (alreadyExists) {
      skipped.push(spec.friendly_name);
      continue;
    }

    const createForm = new URLSearchParams();
    createForm.append('api_key', cleanKey);
    createForm.append('format', 'json');
    for (const [k, v] of Object.entries(spec)) {
      createForm.append(k, v);
    }
    if (alertContactIds) {
      createForm.append('alert_contacts', alertContactIds);
    }

    const res = await fetchFn(`${UPTIMEROBOT_API_URL}/newMonitor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createForm.toString()
    });
    const json = await res.json();
    if (json.stat === 'ok') {
      created.push({ id: json.monitor?.id, friendlyName: spec.friendly_name, url: sanitizeServiceUrl(spec.url) });
    }
  }

  return {
    success: true,
    configured: true,
    created,
    skipped
  };
}

export async function handleUptimeRobotWebhook({ payload = {}, emailFn = sendEmail } = {}) {
  const monitorName = String(payload.monitorFriendlyName || payload.monitor_name || 'MRS SOLAR Monitor').trim();
  const monitorUrl = sanitizeServiceUrl(String(payload.monitorURL || payload.monitor_url || ''));
  const alertType = String(payload.alertType || payload.alert_type || '1'); // 1 = Down, 2 = Up
  const alertDetails = String(payload.alertDetails || payload.alert_details || '').slice(0, 160);
  const isRecovery = alertType === '2' || alertType.toLowerCase() === 'up';
  const durationSeconds = payload.alertDuration ? Number(payload.alertDuration) : null;

  const serviceKey = monitorUrl.includes('/api/health')
    ? 'backend'
    : monitorName.toLowerCase().includes('database')
      ? 'database'
      : 'frontend';

  const incident = await db.create(INCIDENT_COLLECTION, {
    incidentId: `WHK-${Date.now().toString().slice(-6)}`,
    serviceKey,
    serviceLabel: monitorName,
    status: isRecovery ? 'resolved' : 'open',
    httpStatus: isRecovery ? 200 : 503,
    startedAt: new Date().toISOString(),
    resolvedAt: isRecovery ? new Date().toISOString() : null,
    durationSeconds,
    source: 'uptimerobot_webhook',
    details: alertDetails
  });

  await dispatchAvailabilityNotification({
    type: isRecovery ? 'recovery' : 'downtime',
    serviceKey,
    serviceLabel: monitorName,
    httpStatus: isRecovery ? 200 : 503,
    durationSeconds,
    source: 'uptimerobot_webhook',
    details: alertDetails,
    emailFn
  });

  return { processed: true, eventType: isRecovery ? 'recovery' : 'downtime', incidentId: incident.incidentId };
}

export async function getOwnerAvailabilityDashboard() {
  const [historyRaw, incidentsRaw, uptimeRobot, liveDb] = await Promise.all([
    db.find(HISTORY_COLLECTION).catch(() => []),
    db.find(INCIDENT_COLLECTION).catch(() => []),
    fetchUptimeRobotMonitors().catch(() => ({ configured: false, monitors: [] })),
    checkDatabaseHealth()
  ]);

  const history = [...(historyRaw || [])].sort((a, b) => new Date(b.checkedAt) - new Date(a.checkedAt));
  const incidents = [...(incidentsRaw || [])].sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  let latest = history[0] || null;

  // Ensure dashboard always has a live check on first open
  if (!latest) {
    const probed = await runAvailabilityProbe({ triggeredBy: 'initial_dashboard_load', sendAlerts: false });
    latest = probed.snapshot;
    history.unshift(latest);
  }

  const totalChecks = history.length || 1;
  const calcServiceUptime = (key) => {
    const valid = history.filter((h) => h[key]?.status && h[key].status !== 'unknown');
    if (valid.length === 0) return 100;
    const upCount = valid.filter((h) => h[key].status === 'up').length;
    return Math.round((upCount / valid.length) * 1000) / 10;
  };

  const { frontendUrl, backendHealthUrl } = getMonitoredUrls();

  return {
    checkedAt: latest?.checkedAt || new Date().toISOString(),
    overallStatus:
      liveDb.status === 'down'
        ? 'degraded'
        : latest?.overallStatus || 'up',
    services: {
      frontend: {
        name: 'Production Frontend Website',
        status: latest?.frontend?.status || 'unknown',
        httpStatus: latest?.frontend?.httpStatus ?? null,
        responseTimeMs: latest?.frontend?.responseTimeMs ?? null,
        uptimePct: calcServiceUptime('frontend'),
        monitoredUrl: sanitizeServiceUrl(frontendUrl),
        checkedAt: latest?.checkedAt || null
      },
      backend: {
        name: 'Backend Express API (/api/health)',
        status: latest?.backend?.status || 'up',
        httpStatus: latest?.backend?.httpStatus ?? 200,
        responseTimeMs: latest?.backend?.responseTimeMs ?? null,
        uptimePct: calcServiceUptime('backend'),
        monitoredUrl: sanitizeServiceUrl(backendHealthUrl) || '/api/health',
        checkedAt: latest?.checkedAt || null
      },
      database: {
        name: 'Primary Database Connectivity',
        status: liveDb.status,
        httpStatus: liveDb.status === 'up' ? 200 : 503,
        latencyMs: liveDb.latencyMs,
        uptimePct: calcServiceUptime('database'),
        checkedAt: liveDb.checkedAt
      }
    },
    summary: {
      checksRecorded: totalChecks,
      openIncidents: incidents.filter((i) => i.status === 'open').length,
      totalIncidents: incidents.length,
      overallUptimePct:
        Math.round(((history.filter((h) => h.overallStatus === 'up').length) / totalChecks) * 1000) / 10
    },
    history: history.slice(0, 48).reverse(),
    incidents: incidents.slice(0, 15),
    uptimerobot: {
      apiKeyConfigured: Boolean((process.env.UPTIMEROBOT_API_KEY || '').trim()),
      webhookSecretConfigured: Boolean((process.env.UPTIMEROBOT_WEBHOOK_SECRET || '').trim()),
      alertEmailConfigured: Boolean((process.env.AVAILABILITY_ALERT_EMAIL || process.env.EMAIL_USER || '').trim()),
      monitors: uptimeRobot.monitors || []
    }
  };
}
