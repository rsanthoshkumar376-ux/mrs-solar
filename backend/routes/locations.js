import express from 'express';
import { authenticateToken, authorizeRole } from '../middleware/auth.js';
import { db } from '../database/db.js';
import {
  buildLocationsOverview,
  buildRbacLocationSets,
  geocodeAddressViaNominatim,
  normalizeDistrictName,
  parseValidCoords,
  recordTechnicianVisitLocation
} from '../utils/locationEngine.js';
import { validateBody } from '../middleware/validate.js';
import { technicianVisitLocationSchema } from '../schemas/mrsSolarSchemas.js';

const router = express.Router();

/**
 * 1. GET /api/locations/overview
 * RBAC-enforced interactive map data:
 * - Owner (admin): Full fleet installation locations, technician work sites & permitted visit records.
 * - Manager: Only assigned installations, team technician work sites & team visit records.
 * - Worker: Only directly assigned sites & own permitted visit checkpoints.
 * - Customer: Strictly denied (403) — never exposes other customers' addresses or worker logs.
 */
router.get('/overview', authenticateToken, authorizeRole(['admin', 'manager', 'worker']), async (req, res) => {
  try {
    const { customer, district } = req.query;
    const overview = await buildLocationsOverview({
      user: req.user,
      customerFilter: customer || '',
      districtFilter: district || 'all'
    });
    res.json(overview);
  } catch (err) {
    console.error('[Locations Overview Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to load installation map locations' });
  }
});

/**
 * 2. GET /api/locations/my-site
 * Customer-only endpoint returning ONLY the logged-in customer's own installation address & verified coordinates.
 */
router.get('/my-site', authenticateToken, authorizeRole(['customer']), async (req, res) => {
  try {
    const customerId = req.user.customerId;
    if (!customerId) {
      return res.status(400).json({ message: 'Customer ID not linked to session' });
    }
    const customer = await db.findOne('customers', { customerId });
    if (!customer) {
      return res.status(404).json({ message: 'Customer site record not found' });
    }
    const coords = parseValidCoords(customer.latitude, customer.longitude);
    res.json({
      customerId: customer.customerId,
      fullName: customer.fullName,
      installationAddress: customer.installationAddress || customer.address || '',
      city: customer.city || '',
      district: normalizeDistrictName(customer.district || customer.city, 'Thiruvallur'),
      state: customer.state || 'Tamil Nadu',
      pinCode: customer.pinCode || '',
      solarCapacityKw: Number(customer.solarCapacity) || 0,
      latitude: coords ? coords.lat : null,
      longitude: coords ? coords.lng : null,
      hasCoordinates: Boolean(coords),
      coordinateSource: coords ? (customer.coordinateSource || 'recorded_gps') : 'none'
    });
  } catch (err) {
    console.error('[Customer Site Location Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to load installation site details' });
  }
});

/**
 * 3. POST /api/locations/geocode-customer/:id
 * Geocodes a real saved installation address using OpenStreetMap Nominatim (never fabricates coordinates).
 * Strictly enforces Owner/Manager RBAC on target customer.
 */
router.post('/geocode-customer/:id', authenticateToken, authorizeRole(['admin', 'manager']), async (req, res) => {
  try {
    const { id } = req.params;
    const customer =
      (await db.findOne('customers', { customerId: id })) ||
      (await db.findOne('customers', { _id: id }));

    if (!customer) {
      return res.status(404).json({ message: 'Customer record not found' });
    }

    if (req.user.role === 'manager') {
      const [allCustomers, allEmployees, allTasks, allProjects, allAssignments] = await Promise.all([
        db.find('customers').catch(() => []),
        db.find('employees').catch(() => []),
        db.find('tasks').catch(() => []),
        db.find('solar_projects').catch(() => []),
        db.find('customer_assignments').catch(() => [])
      ]);
      const scope = buildRbacLocationSets({
        user: req.user,
        customers: allCustomers || [],
        employees: allEmployees || [],
        tasks: allTasks || [],
        projects: allProjects || [],
        assignments: allAssignments || []
      });
      if (!scope.allowedCustomerIds.has(customer.customerId)) {
        return res.status(403).json({ message: 'Access denied: Customer is outside your assigned installations.' });
      }
    }

    const parts = [
      customer.installationAddress || customer.address,
      customer.city,
      customer.district,
      customer.state || 'Tamil Nadu',
      customer.pinCode,
      'India'
    ]
      .map((s) => String(s || '').trim())
      .filter(Boolean);

    const addressQuery = parts.join(', ');
    const geo = await geocodeAddressViaNominatim(addressQuery);

    if (!geo.found) {
      return res.json({
        success: false,
        found: false,
        customerId: customer.customerId,
        hasCoordinates: false,
        latitude: null,
        longitude: null,
        message: geo.reason || 'Address not resolved on OpenStreetMap; no fabricated coordinate applied.'
      });
    }

    await db.updateOne('customers', { _id: customer._id }, {
      latitude: geo.latitude,
      longitude: geo.longitude,
      coordinateSource: 'osm_nominatim'
    });

    res.json({
      success: true,
      found: true,
      customerId: customer.customerId,
      latitude: geo.latitude,
      longitude: geo.longitude,
      hasCoordinates: true,
      coordinateSource: 'osm_nominatim',
      displayName: geo.displayName
    });
  } catch (err) {
    console.error('[Geocode Customer Error]:', err?.message || err);
    res.status(500).json({ message: 'Failed to geocode customer address' });
  }
});

/**
 * 4. GET /api/locations/visits
 * Returns RBAC-filtered permitted technician visit location check-in logs.
 */
router.get('/visits', authenticateToken, authorizeRole(['admin', 'manager', 'worker']), async (req, res) => {
  try {
    const overview = await buildLocationsOverview({ user: req.user });
    res.json({
      success: true,
      visits: overview.visitLocations,
      total: overview.visitLocations.length
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to load technician visit locations' });
  }
});

/**
 * 5. POST /api/locations/visits
 * Records a single opt-in technician visit check-in when permitted (consentGranted === true).
 */
router.post('/visits', authenticateToken, authorizeRole(['admin', 'manager', 'worker']), validateBody(technicianVisitLocationSchema), async (req, res) => {
  try {
    const { visitRecord, updatedCustomerCoords } = await recordTechnicianVisitLocation({
      user: req.user,
      body: req.body || {}
    });

    res.status(201).json({
      success: true,
      message: 'Permitted site visit location checkpoint recorded.',
      visit: visitRecord,
      updatedCustomerCoords
    });
  } catch (err) {
    const code = err?.statusCode || 500;
    res.status(code).json({
      success: false,
      code: err?.code,
      message: err?.message || 'Failed to record visit location'
    });
  }
});

/**
 * 6. DELETE /api/locations/visits/:id
 * Allows Owner or the originating Worker to delete a visit location checkpoint.
 */
router.delete('/visits/:id', authenticateToken, authorizeRole(['admin', 'worker']), async (req, res) => {
  try {
    const visit =
      (await db.findOne('visit_locations', { visitId: req.params.id })) ||
      (await db.findOne('visit_locations', { _id: req.params.id }));

    if (!visit) {
      return res.status(404).json({ message: 'Visit location record not found' });
    }

    if (req.user.role === 'worker' && visit.workerId !== (req.user.employeeId || req.user.username)) {
      return res.status(403).json({ message: 'You can only delete your own visit location records' });
    }

    await db.deleteOne('visit_locations', { _id: visit._id });
    res.json({ success: true, message: 'Visit location record removed' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete visit location record' });
  }
});

export default router;
