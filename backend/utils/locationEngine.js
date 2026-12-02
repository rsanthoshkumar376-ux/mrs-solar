import crypto from 'crypto';
import { db } from '../database/db.js';

const GEOCODE_CACHE_COLLECTION = 'geocoded_addresses';
const VISIT_COLLECTION = 'visit_locations';
const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';

let lastNominatimRequestAt = 0;

/**
 * Strictly validates real geographic coordinates without ever substituting fake defaults.
 */
export function parseValidCoords(rawLat, rawLng) {
  if (rawLat === null || rawLat === undefined || rawLat === '' || rawLng === null || rawLng === undefined || rawLng === '') {
    return null;
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null;
  return {
    lat: Math.round(lat * 1000000) / 1000000,
    lng: Math.round(lng * 1000000) / 1000000
  };
}

/**
 * Normalizes noisy district strings (e.g. "Chennai ", "chennai") for consistent filtering.
 */
export function normalizeDistrictName(rawDistrict, fallback = 'Unspecified') {
  const cleaned = String(rawDistrict || '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return fallback;
  const low = cleaned.toLowerCase();
  if (low === 'che' || low === 'chennai' || low === 'madras') return 'Chennai';
  if (low === 'thiruvallur' || low === 'tiruvallur') return 'Thiruvallur';
  return cleaned
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

function normalizeAddressCacheKey(addressStr) {
  return String(addressStr || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * OpenStreetMap Nominatim Geocoding (strictly adheres to OSM Nominatim Usage Policy):
 * - Identifying User-Agent header
 * - >= 1.1s request spacing
 * - Persistent database caching
 * - NEVER fabricates fallback coordinates on miss
 */
export async function geocodeAddressViaNominatim(addressText, { fetchFn = globalThis.fetch, minDelayMs = 1100 } = {}) {
  const cleanedQuery = String(addressText || '').trim();
  if (cleanedQuery.length < 4) {
    return { found: false, latitude: null, longitude: null, reason: 'Address text is too short to geocode reliably' };
  }

  const cacheKey = normalizeAddressCacheKey(cleanedQuery);
  const cachedDoc = await db.findOne(GEOCODE_CACHE_COLLECTION, { queryKey: cacheKey }).catch(() => null);
  if (cachedDoc) {
    const valid = parseValidCoords(cachedDoc.latitude, cachedDoc.longitude);
    if (cachedDoc.found && valid) {
      return {
        found: true,
        latitude: valid.lat,
        longitude: valid.lng,
        displayName: cachedDoc.displayName || cleanedQuery,
        source: 'osm_nominatim',
        cached: true
      };
    }
    return { found: false, latitude: null, longitude: null, cached: true, reason: 'No OpenStreetMap Nominatim match found for this address' };
  }

  // Respect Nominatim 1 req/sec usage policy cleanly
  const now = Date.now();
  const waitMs = Math.max(0, lastNominatimRequestAt + minDelayMs - now);
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  lastNominatimRequestAt = Date.now();

  const url = `${NOMINATIM_SEARCH_URL}?q=${encodeURIComponent(cleanedQuery)}&format=jsonv2&limit=1&countrycodes=in`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MRS-SOLAR-Portal/1.0 (https://mrs-solar-yj6e.vercel.app; contact: mrsassociates19@gmail.com)'
      },
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { found: false, latitude: null, longitude: null, reason: `Nominatim returned HTTP ${res.status}` };
    }

    const items = await res.json().catch(() => []);
    const first = Array.isArray(items) && items.length > 0 ? items[0] : null;
    const valid = first ? parseValidCoords(first.lat, first.lon) : null;

    if (valid) {
      await db.create(GEOCODE_CACHE_COLLECTION, {
        queryKey: cacheKey,
        queryText: cleanedQuery,
        found: true,
        latitude: valid.lat,
        longitude: valid.lng,
        displayName: String(first.display_name || cleanedQuery).slice(0, 240),
        cachedAt: new Date().toISOString()
      }).catch(() => {});

      return {
        found: true,
        latitude: valid.lat,
        longitude: valid.lng,
        displayName: String(first.display_name || cleanedQuery).slice(0, 240),
        source: 'osm_nominatim',
        cached: false
      };
    }

    // Store negative miss briefly or return found: false cleanly (never fabricates coords)
    return { found: false, latitude: null, longitude: null, reason: 'No matching OpenStreetMap coordinate found; please capture exact GPS on-site' };
  } catch (err) {
    clearTimeout(timer);
    return { found: false, latitude: null, longitude: null, reason: 'OpenStreetMap Nominatim temporarily unreachable' };
  }
}

/**
 * Resolves strict RBAC sets of authorized customerIds and workerIds for a given user.
 */
export function buildRbacLocationSets({ user, customers = [], employees = [], tasks = [], projects = [], assignments = [] }) {
  const role = String(user?.role || '').toLowerCase();
  const empId = String(user?.employeeId || '').trim();
  const userName = String(user?.username || '').trim();

  if (role === 'admin') {
    return {
      role,
      fullAccess: true,
      allowedCustomerIds: new Set(customers.map((c) => c.customerId).filter(Boolean)),
      allowedWorkerIds: new Set(employees.filter((e) => e.role === 'worker' || e.role === 'manager').map((e) => e.employeeId).filter(Boolean))
    };
  }

  if (role === 'manager') {
    const teamWorkers = employees
      .filter((e) => e.managerId === empId || e.employeeId === empId)
      .map((e) => e.employeeId)
      .filter(Boolean);
    const allowedWorkerIds = new Set(teamWorkers);

    const allowedCustomerIds = new Set();
    for (const c of customers) {
      if (
        (c.assignedManagerId && c.assignedManagerId === empId) ||
        (c.assignedWorkerId && allowedWorkerIds.has(c.assignedWorkerId)) ||
        (c.createdById && c.createdById === empId)
      ) {
        allowedCustomerIds.add(c.customerId);
      }
    }
    for (const p of projects) {
      const projWorkers = Array.isArray(p.assignedWorkers) ? p.assignedWorkers : [];
      if (
        p.customerId &&
        (p.managerId === empId || projWorkers.some((w) => allowedWorkerIds.has(w)))
      ) {
        allowedCustomerIds.add(p.customerId);
      }
    }
    for (const t of tasks) {
      if (
        t.customerId &&
        (t.assignedById === empId || t.managerId === empId || allowedWorkerIds.has(t.assignedToId) || allowedWorkerIds.has(t.assigneeId))
      ) {
        allowedCustomerIds.add(t.customerId);
      }
    }
    for (const a of assignments) {
      if (a.customerId && (a.managerId === empId || allowedWorkerIds.has(a.workerId))) {
        allowedCustomerIds.add(a.customerId);
      }
    }

    return { role, fullAccess: false, allowedCustomerIds, allowedWorkerIds };
  }

  if (role === 'worker') {
    const selfIds = new Set([empId, userName].filter(Boolean));
    const allowedCustomerIds = new Set();

    for (const c of customers) {
      if (c.assignedWorkerId && selfIds.has(c.assignedWorkerId)) {
        allowedCustomerIds.add(c.customerId);
      }
    }
    for (const p of projects) {
      const projWorkers = Array.isArray(p.assignedWorkers) ? p.assignedWorkers : [];
      if (p.customerId && projWorkers.some((w) => selfIds.has(w))) {
        allowedCustomerIds.add(p.customerId);
      }
    }
    for (const t of tasks) {
      const assignee = t.assignedToId || t.assigneeId;
      if (t.customerId && assignee && selfIds.has(assignee)) {
        allowedCustomerIds.add(t.customerId);
      }
    }
    for (const a of assignments) {
      if (a.customerId && a.workerId && selfIds.has(a.workerId)) {
        allowedCustomerIds.add(a.customerId);
      }
    }

    return { role, fullAccess: false, allowedCustomerIds, allowedWorkerIds: selfIds };
  }

  return {
    role,
    fullAccess: false,
    allowedCustomerIds: new Set(user?.customerId ? [user.customerId] : []),
    allowedWorkerIds: new Set()
  };
}

/**
 * Builds RBAC-filtered interactive map overview combining:
 * - Customer installation locations (strictly real or OSM Nominatim coords; never fabricated)
 * - Technician-assigned work locations
 * - Permitted point-in-time technician visit check-in records
 */
export async function buildLocationsOverview({ user, customerFilter = '', districtFilter = 'all' } = {}) {
  const [allCustomers, allEmployees, allTasks, allProjects, allAssignments, allVisits] = await Promise.all([
    db.find('customers').catch(() => []),
    db.find('employees').catch(() => []),
    db.find('tasks').catch(() => []),
    db.find('solar_projects').catch(() => []),
    db.find('customer_assignments').catch(() => []),
    db.find(VISIT_COLLECTION).catch(() => [])
  ]);

  const scope = buildRbacLocationSets({
    user,
    customers: allCustomers || [],
    employees: allEmployees || [],
    tasks: allTasks || [],
    projects: allProjects || [],
    assignments: allAssignments || []
  });

  const empMap = new Map((allEmployees || []).map((e) => [e.employeeId, e]));
  const customerMap = new Map((allCustomers || []).map((c) => [c.customerId, c]));

  const authorizedCustomers = (allCustomers || []).filter((c) =>
    scope.fullAccess || scope.allowedCustomerIds.has(c.customerId)
  );

  const projectByCustomer = new Map();
  for (const p of allProjects || []) {
    if (p.customerId && !projectByCustomer.has(p.customerId)) {
      projectByCustomer.set(p.customerId, p);
    }
  }

  const normalizedCustQuery = String(customerFilter || '').trim().toLowerCase();
  const normalizedDistFilter = String(districtFilter || 'all').trim().toLowerCase();

  let installations = authorizedCustomers.map((c) => {
    const coords = parseValidCoords(c.latitude, c.longitude);
    const proj = projectByCustomer.get(c.customerId);
    const worker = empMap.get(c.assignedWorkerId);
    const manager = empMap.get(c.assignedManagerId || proj?.managerId);
    const district = normalizeDistrictName(c.district || c.city, 'Thiruvallur');
    const addressLine = c.installationAddress || c.address || proj?.siteAddress || proj?.address || '';
    const milestones = Array.isArray(proj?.milestones) ? proj.milestones : [];
    const doneMs = milestones.filter((m) => m.status === 'Completed').length;

    return {
      markerType: 'installation',
      id: c.customerId,
      _id: c._id,
      customerId: c.customerId,
      customerName: c.fullName,
      installationAddress: addressLine,
      city: c.city || '',
      district,
      state: c.state || 'Tamil Nadu',
      pinCode: c.pinCode || '',
      solarCapacityKw: Number(c.solarCapacity || proj?.capacityKWp || proj?.capacityKw || 0),
      solarBrand: c.solarBrand || '',
      installationDate: c.installationDate || proj?.startDate || '',
      loanStatus: c.loanStatus || 'Active',
      assignedWorkerId: c.assignedWorkerId || (proj?.assignedWorkers?.[0] || ''),
      assignedWorkerName: c.assignedWorkerName || worker?.fullName || '',
      assignedManagerId: c.assignedManagerId || proj?.managerId || '',
      assignedManagerName: c.assignedManagerName || manager?.fullName || '',
      projectId: proj?.projectId || null,
      projectStatus: proj?.status || (c.installationDate ? 'Installed' : 'Pending'),
      completionPct: proj ? Number(proj.completionPct ?? Math.round((doneMs / Math.max(1, milestones.length)) * 100)) : null,
      latitude: coords ? coords.lat : null,
      longitude: coords ? coords.lng : null,
      hasCoordinates: Boolean(coords),
      coordinateSource: coords ? (c.coordinateSource || 'recorded_gps') : 'none'
    };
  });

  // Collect canonical districts & filter customers before applying filters
  const districtOptions = Array.from(new Set(installations.map((i) => i.district).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b)
  );
  const customerOptions = installations
    .map((i) => ({
      customerId: i.customerId,
      fullName: i.customerName,
      district: i.district,
      hasCoordinates: i.hasCoordinates
    }))
    .sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));

  if (normalizedDistFilter && normalizedDistFilter !== 'all') {
    installations = installations.filter((i) => i.district.toLowerCase() === normalizedDistFilter);
  }
  if (normalizedCustQuery) {
    installations = installations.filter(
      (i) =>
        String(i.customerId || '').toLowerCase().includes(normalizedCustQuery) ||
        String(i.customerName || '').toLowerCase().includes(normalizedCustQuery) ||
        String(i.installationAddress || '').toLowerCase().includes(normalizedCustQuery) ||
        String(i.assignedWorkerName || '').toLowerCase().includes(normalizedCustQuery)
    );
  }

  const visibleCustomerIds = new Set(installations.map((i) => i.customerId));

  // Build Technician-Assigned Work Locations (scoped strictly to RBAC & filters; never fabricates coordinates)
  let technicianWorkLocations = [];
  for (const t of allTasks || []) {
    const assigneeId = t.assignedToId || t.assigneeId || '';
    if (!scope.fullAccess && !scope.allowedWorkerIds.has(assigneeId) && !scope.allowedCustomerIds.has(t.customerId)) {
      continue;
    }
    if (t.customerId && !scope.fullAccess && !scope.allowedCustomerIds.has(t.customerId)) {
      continue;
    }
    const cust = t.customerId ? customerMap.get(t.customerId) : null;
    if (normalizedDistFilter !== 'all' || normalizedCustQuery) {
      const tDist = normalizeDistrictName(t.customerDistrict || cust?.district, 'Thiruvallur').toLowerCase();
      if (normalizedDistFilter !== 'all' && tDist !== normalizedDistFilter) continue;
      if (
        normalizedCustQuery &&
        !visibleCustomerIds.has(t.customerId) &&
        !String(t.customerName || '').toLowerCase().includes(normalizedCustQuery) &&
        !String(t.assignedToName || '').toLowerCase().includes(normalizedCustQuery) &&
        !String(t.title || '').toLowerCase().includes(normalizedCustQuery)
      ) {
        continue;
      }
    }

    const coords = parseValidCoords(t.latitude ?? cust?.latitude, t.longitude ?? cust?.longitude);
    const worker = empMap.get(assigneeId);
    technicianWorkLocations.push({
      markerType: 'work_location',
      id: t.taskId || t._id,
      taskId: t.taskId || t._id,
      taskTitle: t.title,
      category: t.category || 'Site Task',
      status: t.status || 'Assigned',
      priority: t.priority || 'Normal',
      deadline: t.deadline || t.dueDate || '',
      technicianId: assigneeId,
      technicianName: t.assignedToName || t.assigneeName || worker?.fullName || assigneeId,
      designation: worker?.designation || 'Solar Technician',
      customerId: t.customerId || '',
      customerName: t.customerName || cust?.fullName || 'Assigned Field Site',
      installationAddress: t.location || cust?.installationAddress || cust?.address || '',
      district: normalizeDistrictName(t.customerDistrict || cust?.district, 'Thiruvallur'),
      latitude: coords ? coords.lat : null,
      longitude: coords ? coords.lng : null,
      hasCoordinates: Boolean(coords),
      coordinateSource: coords ? (t.latitude ? 'task_gps' : (cust?.coordinateSource || 'recorded_gps')) : 'none'
    });
  }

  // Permitted opt-in Technician Visit Location Records
  let visitLocations = (allVisits || [])
    .filter((v) => v.consentGranted === true)
    .filter((v) => {
      if (scope.fullAccess) return true;
      if (scope.role === 'worker') return v.workerId === user?.employeeId;
      return scope.allowedWorkerIds.has(v.workerId) || (v.customerId && scope.allowedCustomerIds.has(v.customerId));
    })
    .filter((v) => {
      const coords = parseValidCoords(v.latitude, v.longitude);
      if (!coords) return false;
      const vDist = normalizeDistrictName(v.district, 'Thiruvallur').toLowerCase();
      if (normalizedDistFilter !== 'all' && vDist !== normalizedDistFilter) return false;
      if (normalizedCustQuery) {
        return (
          String(v.customerId || '').toLowerCase().includes(normalizedCustQuery) ||
          String(v.customerName || '').toLowerCase().includes(normalizedCustQuery) ||
          String(v.workerName || '').toLowerCase().includes(normalizedCustQuery)
        );
      }
      return true;
    })
    .map((v) => ({
      markerType: 'visit_checkin',
      id: v.visitId || v._id,
      _id: v._id,
      visitId: v.visitId,
      workerId: v.workerId,
      workerName: v.workerName,
      customerId: v.customerId || '',
      customerName: v.customerName || 'Field Visit Site',
      installationAddress: v.siteAddress || customerMap.get(v.customerId)?.installationAddress || '',
      district: normalizeDistrictName(v.district, 'Thiruvallur'),
      purpose: v.purpose || 'Site Visit',
      notes: v.notes || '',
      latitude: Number(v.latitude),
      longitude: Number(v.longitude),
      accuracyMeters: v.accuracyMeters ? Number(v.accuracyMeters) : null,
      consentGranted: true,
      captureMode: v.captureMode || 'single_explicit_checkin',
      hasCoordinates: true,
      coordinateSource: 'visit_checkin',
      recordedAt: v.recordedAt || v.createdAt
    }))
    .sort((a, b) => new Date(b.recordedAt || 0) - new Date(a.recordedAt || 0));

  const mappedInstallations = installations.filter((i) => i.hasCoordinates).length;
  const mappedWorkLocations = technicianWorkLocations.filter((w) => w.hasCoordinates).length;

  return {
    scopeRole: scope.role,
    installations,
    technicianWorkLocations,
    visitLocations,
    filters: {
      districts: districtOptions,
      customers: customerOptions
    },
    summary: {
      totalInstallations: installations.length,
      mappedInstallations,
      ungeocodedInstallations: installations.length - mappedInstallations,
      technicianAssignments: technicianWorkLocations.length,
      mappedWorkLocations,
      visitRecordsCount: visitLocations.length
    },
    tilePolicy: {
      provider: 'OpenStreetMap Standard Tiles',
      attribution: '© OpenStreetMap contributors',
      policyUrl: 'https://operations.osmfoundation.org/policies/tiles/',
      continuousTrackingEnabled: false
    }
  };
}

/**
 * Records a single, explicitly permitted technician visit location checkpoint (zero continuous tracking).
 */
export async function recordTechnicianVisitLocation({ user, body = {} }) {
  const role = String(user?.role || '').toLowerCase();
  if (!['admin', 'manager', 'worker'].includes(role)) {
    const err = new Error('Only authorized staff or administrators can log technician visit checkpoints.');
    err.statusCode = 403;
    throw err;
  }

  if (body.consentGranted !== true) {
    const err = new Error('Explicit technician permission/consent (`consentGranted: true`) is required before recording a visit location.');
    err.statusCode = 400;
    err.code = 'CONSENT_REQUIRED';
    throw err;
  }

  const coords = parseValidCoords(body.latitude, body.longitude);
  if (!coords) {
    const err = new Error('Valid real GPS latitude and longitude coordinates are required.');
    err.statusCode = 400;
    err.code = 'INVALID_COORDINATES';
    throw err;
  }

  const [allCustomers, allEmployees, allTasks, allProjects, allAssignments] = await Promise.all([
    db.find('customers').catch(() => []),
    db.find('employees').catch(() => []),
    db.find('tasks').catch(() => []),
    db.find('solar_projects').catch(() => []),
    db.find('customer_assignments').catch(() => [])
  ]);

  const scope = buildRbacLocationSets({
    user,
    customers: allCustomers || [],
    employees: allEmployees || [],
    tasks: allTasks || [],
    projects: allProjects || [],
    assignments: allAssignments || []
  });

  const cleanCustomerId = body.customerId ? String(body.customerId).trim() : '';
  let linkedCustomer = null;

  if (cleanCustomerId) {
    linkedCustomer = (allCustomers || []).find((c) => c.customerId === cleanCustomerId);
    if (!linkedCustomer) {
      const err = new Error('Linked customer not found');
      err.statusCode = 404;
      throw err;
    }
    if (!scope.fullAccess && !scope.allowedCustomerIds.has(cleanCustomerId)) {
      const err = new Error('Access denied: You can only log visit coordinates for installations assigned to you.');
      err.statusCode = 403;
      throw err;
    }
  }

  const nowIso = new Date().toISOString();
  const visitId = `VST-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const workerId =
    role === 'worker'
      ? (user.employeeId || user.username)
      : (String(body.workerId || '').trim() || user.employeeId || user.username || 'admin');
  const emp = (allEmployees || []).find((e) => e.employeeId === workerId);

  const visitRecord = await db.create(VISIT_COLLECTION, {
    visitId,
    workerId,
    workerName: emp?.fullName || user.fullName || user.username || workerId,
    workerRole: role,
    customerId: linkedCustomer?.customerId || cleanCustomerId || '',
    customerName: linkedCustomer?.fullName || String(body.customerName || 'Field Visit Site').trim(),
    siteAddress: linkedCustomer ? (linkedCustomer.installationAddress || linkedCustomer.address || '') : String(body.siteAddress || '').trim().slice(0, 220),
    district: normalizeDistrictName(linkedCustomer?.district || body.district, 'Thiruvallur'),
    purpose: String(body.purpose || 'Site Feasibility / Installation Visit').trim().slice(0, 120),
    notes: String(body.notes || '').trim().slice(0, 300),
    latitude: coords.lat,
    longitude: coords.lng,
    accuracyMeters: body.accuracyMeters && Number.isFinite(Number(body.accuracyMeters)) ? Math.round(Number(body.accuracyMeters)) : null,
    consentGranted: true,
    captureMode: 'single_explicit_checkin',
    recordedAt: nowIso
  });

  let updatedCustomerCoords = false;
  if (linkedCustomer && body.updateCustomerSiteCoords === true) {
    const existingCoords = parseValidCoords(linkedCustomer.latitude, linkedCustomer.longitude);
    if (!existingCoords || role === 'admin') {
      await db.updateOne('customers', { _id: linkedCustomer._id }, {
        latitude: coords.lat,
        longitude: coords.lng,
        coordinateSource: 'visit_gps_verified'
      });
      updatedCustomerCoords = true;
    }
  }

  return { visitRecord, updatedCustomerCoords };
}
