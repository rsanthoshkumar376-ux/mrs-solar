import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  Crosshair,
  ExternalLink,
  Filter,
  Loader2,
  MapPin,
  Navigation,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  Wrench,
  X
} from 'lucide-react';
import api from '../utils/api.js';
import LeafletInstallationMap from './LeafletInstallationMap.jsx';

export default function OperationsMapPanel({
  roleMode = 'owner',
  title = 'Solar Installation & Field Operations Map',
  subtitle = 'Interactive OpenStreetMap view of customer installations, assigned technician sites & permitted visit check-ins',
  compact = false
}) {
  const { t } = useTranslation();
  const resolvedTitle = title || t('map.pageTitle');
  const resolvedSubtitle = subtitle || t('map.pageSubtitle');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');

  // Interactive Filters
  const [districtFilter, setDistrictFilter] = useState('all');
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [showInstallations, setShowInstallations] = useState(true);
  const [showWorkLocations, setShowWorkLocations] = useState(true);
  const [showVisits, setShowVisits] = useState(true);

  // Selection & Geocoding
  const [selectedMarker, setSelectedMarker] = useState(null);
  const [geocodingId, setGeocodingId] = useState('');

  // Opt-in Visit Check-In Modal (NEVER requests location without explicit user action & consent)
  const [showVisitModal, setShowVisitModal] = useState(false);
  const [visitForm, setVisitForm] = useState({
    customerId: '',
    purpose: 'Site Feasibility Survey',
    notes: '',
    consentGranted: false,
    updateCustomerSiteCoords: true
  });
  const [capturingGps, setCapturingGps] = useState(false);
  const [gpsError, setGpsError] = useState('');

  const fetchOverview = async () => {
    try {
      setLoading(true);
      setErrorMsg('');
      const res = await api.get('/locations/overview');
      setData(res.data);
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Unable to load installation locations from server.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview();
  }, []);

  const canGeocode = roleMode === 'owner' || roleMode === 'manager';

  const filteredData = useMemo(() => {
    if (!data) {
      return {
        installations: [],
        workLocations: [],
        visits: [],
        markers: [],
        unmappedInstallations: []
      };
    }

    const q = customerSearch.trim().toLowerCase();
    const dLow = districtFilter.toLowerCase();

    const matchesFilter = (item) => {
      if (districtFilter !== 'all' && String(item.district || '').toLowerCase() !== dLow) {
        return false;
      }
      if (selectedCustomerId && item.customerId !== selectedCustomerId) {
        return false;
      }
      if (q) {
        const hay = `${item.customerId || ''} ${item.customerName || ''} ${item.installationAddress || ''} ${item.district || ''} ${item.technicianName || ''} ${item.assignedWorkerName || ''} ${item.workerName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };

    const installations = (data.installations || []).filter(matchesFilter);
    const workLocations = (data.technicianWorkLocations || []).filter(matchesFilter);
    const visits = (data.visitLocations || []).filter(matchesFilter);

    const markers = [
      ...(showInstallations ? installations : []),
      ...(showWorkLocations ? workLocations : []),
      ...(showVisits ? visits : [])
    ].filter((m) => m.hasCoordinates && m.latitude !== null && m.longitude !== null);

    const unmappedInstallations = installations.filter((i) => !i.hasCoordinates);

    return { installations, workLocations, visits, markers, unmappedInstallations };
  }, [data, districtFilter, customerSearch, selectedCustomerId, showInstallations, showWorkLocations, showVisits]);

  // Keep selectedMarker synced when filters refine selection to a single installation
  useEffect(() => {
    if (selectedMarker && !filteredData.markers.some((m) => m.id === selectedMarker.id && m.markerType === selectedMarker.markerType)) {
      if (filteredData.markers.length > 0 && selectedCustomerId) {
        setSelectedMarker(filteredData.markers[0]);
      }
    }
  }, [filteredData, selectedCustomerId]);

  const handleGeocodeCustomer = async (customerId) => {
    try {
      setGeocodingId(customerId);
      setNotice('');
      setErrorMsg('');
      const res = await api.post(`/locations/geocode-customer/${encodeURIComponent(customerId)}`);
      if (res.data?.found) {
        setNotice(`Verified real OpenStreetMap coordinates for ${customerId} (${Number(res.data.latitude).toFixed(5)}, ${Number(res.data.longitude).toFixed(5)}).`);
        await fetchOverview();
      } else {
        setErrorMsg(res.data?.message || `No OpenStreetMap coordinate match found for ${customerId}; no fabricated pin added.`);
      }
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'OpenStreetMap geocoding request failed.');
    } finally {
      setGeocodingId('');
    }
  };

  const handleCaptureAndSubmitVisit = (e) => {
    e.preventDefault();
    setGpsError('');

    if (!visitForm.consentGranted) {
      setGpsError('Explicit consent checkbox must be checked before requesting GPS location.');
      return;
    }

    if (!navigator.geolocation) {
      setGpsError('Browser geolocation is unavailable on this device.');
      return;
    }

    setCapturingGps(true);
    // Request single point-in-time location permission ONLY on explicit submit (never continuous polling)
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const payload = {
            customerId: visitForm.customerId || undefined,
            purpose: visitForm.purpose,
            notes: visitForm.notes,
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracyMeters: pos.coords.accuracy,
            consentGranted: true,
            updateCustomerSiteCoords: Boolean(visitForm.updateCustomerSiteCoords)
          };
          const res = await api.post('/locations/visits', payload);
          setShowVisitModal(false);
          setVisitForm({
            customerId: '',
            purpose: 'Site Feasibility Survey',
            notes: '',
            consentGranted: false,
            updateCustomerSiteCoords: true
          });
          setNotice(res.data?.message || 'Site visit check-in recorded cleanly.');
          if (res.data?.visit) setSelectedMarker(res.data.visit);
          await fetchOverview();
        } catch (apiErr) {
          setGpsError(apiErr.response?.data?.message || 'Failed to save permitted visit check-in.');
        } finally {
          setCapturingGps(false);
        }
      },
      (geoErr) => {
        setCapturingGps(false);
        setGpsError(
          geoErr?.code === 1
            ? 'Location permission was declined. Enable location access only when recording a site visit.'
            : geoErr?.message || 'Unable to acquire GPS fix. Move to open sky or try again.'
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleDeleteVisit = async (visitId) => {
    if (!window.confirm('Delete this visit location checkpoint record?')) return;
    try {
      await api.delete(`/locations/visits/${encodeURIComponent(visitId)}`);
      setNotice('Visit location record removed.');
      if (selectedMarker?.id === visitId) setSelectedMarker(null);
      await fetchOverview();
    } catch (err) {
      setErrorMsg(err.response?.data?.message || 'Failed to delete visit record.');
    }
  };

  const districts = data?.filters?.districts || [];
  const customerList = data?.filters?.customers || [];

  return (
    <div
      className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 border border-slate-200 dark:border-slate-800 shadow-sm space-y-5"
      data-testid="operations-map-panel"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex items-start space-x-3">
          <div className="p-2.5 rounded-2xl bg-teal-500/15 text-teal-600 dark:text-teal-400 border border-teal-500/30 shrink-0">
            <Compass className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">{resolvedTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{resolvedSubtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setGpsError('');
              setShowVisitModal(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center space-x-1.5 shadow-sm transition"
          >
            <Crosshair className="w-3.5 h-3.5" />
            <span>{t('map.recordVisitBtn')}</span>
          </button>
          <button
            type="button"
            onClick={fetchOverview}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center space-x-1.5 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{t('common.refresh')}</span>
          </button>
        </div>
      </div>

      {/* Notices & Errors */}
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice('')}><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={fetchOverview}
            className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold hover:bg-rose-700 shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400">Mapped Installations</span>
          <p className="text-lg font-black text-teal-600 dark:text-teal-400">
            {filteredData.installations.filter((i) => i.hasCoordinates).length}
            <span className="text-xs font-semibold text-slate-400"> / {filteredData.installations.length}</span>
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400">Technician Work Sites</span>
          <p className="text-lg font-black text-amber-600 dark:text-amber-400">
            {filteredData.workLocations.length}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400">Permitted Visit Logs</span>
          <p className="text-lg font-black text-indigo-600 dark:text-indigo-400">
            {filteredData.visits.length}
          </p>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400">Address-Only (No Fake Pin)</span>
          <p className="text-lg font-black text-slate-700 dark:text-slate-200">
            {filteredData.unmappedInstallations.length}
          </p>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 rounded-2xl border border-slate-200/70 dark:border-slate-800">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            aria-label="Search customer or address"
            value={customerSearch}
            onChange={(e) => setCustomerSearch(e.target.value)}
            placeholder={t('map.searchPlaceholder')}
            className="w-full pl-8 pr-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-white outline-none focus:border-teal-500"
          />
        </div>

        <div>
          <select
            aria-label="Filter by customer"
            value={selectedCustomerId}
            onChange={(e) => setSelectedCustomerId(e.target.value)}
            className="w-full py-2 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-white outline-none focus:border-teal-500"
          >
            <option value="">{t('map.allCustomers')} ({customerList.length})</option>
            {customerList.map((c) => (
              <option key={c.customerId} value={c.customerId}>
                {c.fullName} ({c.customerId}) {c.hasCoordinates ? '• GPS' : '• Address'}
              </option>
            ))}
          </select>
        </div>

        <div>
          <select
            aria-label="Filter by district"
            value={districtFilter}
            onChange={(e) => setDistrictFilter(e.target.value)}
            className="w-full py-2 px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-white outline-none focus:border-teal-500"
          >
            <option value="all">{t('map.allDistricts')} ({districts.length})</option>
            {districts.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowInstallations((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition ${
              showInstallations ? 'bg-teal-600 text-white border-teal-600' : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700'
            }`}
          >
            ☀ Sites
          </button>
          <button
            type="button"
            onClick={() => setShowWorkLocations((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition ${
              showWorkLocations ? 'bg-amber-500 text-white border-amber-500' : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700'
            }`}
          >
            🛠 Work
          </button>
          <button
            type="button"
            onClick={() => setShowVisits((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition ${
              showVisits ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-700'
            }`}
          >
            📍 Visits
          </button>
        </div>
      </div>

      {/* Main Map + Details Split */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 space-y-2.5">
          <LeafletInstallationMap
            markers={filteredData.markers}
            loading={loading}
            selectedMarker={selectedMarker}
            onSelectMarker={(item) => setSelectedMarker(item)}
            heightClass={compact ? 'h-[320px] sm:h-[380px]' : 'h-[360px] sm:h-[430px] lg:h-[480px]'}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 px-1">
            <div className="flex items-center space-x-3">
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-teal-600" /> Solar Installation</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Technician Site</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-indigo-600" /> Visit Check-In</span>
            </div>
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>RBAC Protected • Zero Continuous Worker Tracking</span>
            </span>
          </div>
        </div>

        {/* Right Inspector & Unmapped Queue */}
        <div className="space-y-4">
          {/* Selected Marker Details Card */}
          <div
            className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3"
            data-testid="selected-marker-details"
          >
            <div className="flex items-center justify-between border-b border-slate-200/70 dark:border-slate-800 pb-2">
              <span className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Selected Location Details
              </span>
              {selectedMarker && (
                <button
                  type="button"
                  onClick={() => setSelectedMarker(null)}
                  className="text-slate-400 hover:text-slate-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {selectedMarker ? (
              <div className="space-y-2.5 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-teal-500/15 text-teal-600 dark:text-teal-400">
                      {selectedMarker.markerType === 'work_location'
                        ? 'Technician Assignment'
                        : selectedMarker.markerType === 'visit_checkin'
                          ? 'Permitted Visit Check-In'
                          : 'Customer Solar Installation'}
                    </span>
                    <h4 className="font-black text-sm text-slate-900 dark:text-white mt-1">
                      {selectedMarker.customerName || selectedMarker.taskTitle}
                    </h4>
                    <p className="font-mono text-[11px] text-slate-500">
                      {selectedMarker.customerId || selectedMarker.visitId || selectedMarker.taskId}
                    </p>
                  </div>
                  {selectedMarker.solarCapacityKw > 0 && (
                    <span className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 font-black text-xs shrink-0">
                      {selectedMarker.solarCapacityKw} kW
                    </span>
                  )}
                </div>

                <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 space-y-1">
                  <p className="text-slate-500 font-semibold text-[10px] uppercase">Installation / Site Address</p>
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    {selectedMarker.installationAddress || 'Address on record not specified'}
                  </p>
                  <p className="text-slate-500">
                    District: <strong className="text-slate-700 dark:text-slate-300">{selectedMarker.district}</strong>
                    {selectedMarker.pinCode ? ` • PIN ${selectedMarker.pinCode}` : ''}
                  </p>
                </div>

                {(selectedMarker.assignedWorkerName || selectedMarker.technicianName || selectedMarker.workerName) && (
                  <p className="text-slate-600 dark:text-slate-300">
                    Assigned Technician:{' '}
                    <strong>{selectedMarker.assignedWorkerName || selectedMarker.technicianName || selectedMarker.workerName}</strong>
                  </p>
                )}
                {selectedMarker.taskTitle && (
                  <p className="text-slate-600 dark:text-slate-300">
                    Work Task: <strong>{selectedMarker.taskTitle}</strong> ({selectedMarker.status})
                  </p>
                )}
                {selectedMarker.purpose && (
                  <p className="text-slate-600 dark:text-slate-300">
                    Visit Purpose: <strong>{selectedMarker.purpose}</strong>
                    {selectedMarker.accuracyMeters ? ` (±${selectedMarker.accuracyMeters}m)` : ''}
                  </p>
                )}
                {selectedMarker.notes && (
                  <p className="italic text-slate-500">"{selectedMarker.notes}"</p>
                )}

                {selectedMarker.latitude !== null && selectedMarker.longitude !== null && (
                  <div className="flex items-center justify-between pt-2 border-t border-slate-200/70 dark:border-slate-800">
                    <span className="font-mono text-[10px] text-slate-500">
                      {Number(selectedMarker.latitude).toFixed(5)}, {Number(selectedMarker.longitude).toFixed(5)}
                    </span>
                    <a
                      href={`https://www.google.com/maps/dir/?api=1&destination=${selectedMarker.latitude},${selectedMarker.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                    >
                      <Navigation className="w-3 h-3" />
                      <span>Navigate</span>
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="py-5 text-center text-xs text-slate-500 space-y-1">
                <MapPin className="w-6 h-6 text-teal-500 mx-auto opacity-80" />
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  Select a map pin or site below
                </p>
                <p className="text-[11px]">
                  Inspect address, district, solar capacity, assigned technician & GPS provenance.
                </p>
              </div>
            )}
          </div>

          {/* Unmapped / Address-Only Sites List (Strictly zero fabricated coords) */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-slate-700 dark:text-slate-200">
                Sites List ({filteredData.installations.length})
              </span>
              <span className="text-[10px] text-slate-400">Click row or verify OSM</span>
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {filteredData.installations.slice(0, 20).map((inst) => (
                <div
                  key={inst.customerId}
                  onClick={() => setSelectedMarker(inst)}
                  className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 hover:border-teal-400 cursor-pointer flex items-center justify-between gap-2 text-xs transition"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-slate-800 dark:text-white truncate">
                      {inst.customerName} <span className="font-mono text-[10px] text-slate-400">({inst.customerId})</span>
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      {inst.district} • {inst.installationAddress || 'No street address'}
                    </p>
                  </div>
                  {inst.hasCoordinates ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 font-bold text-[10px] shrink-0">
                      Mapped
                    </span>
                  ) : canGeocode ? (
                    <button
                      type="button"
                      disabled={geocodingId === inst.customerId}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleGeocodeCustomer(inst.customerId);
                      }}
                      className="px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-[10px] shrink-0 disabled:opacity-50"
                    >
                      {geocodingId === inst.customerId ? 'Verifying...' : 'Verify OSM'}
                    </button>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300 font-bold text-[10px] shrink-0">
                      No GPS
                    </span>
                  )}
                </div>
              ))}
              {filteredData.installations.length === 0 && (
                <p className="text-xs text-slate-400 text-center py-4">No authorized installations match current filters.</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Permitted Visit Location Logs */}
      {filteredData.visits.length > 0 && (
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Permitted Single-Event Technician Visit Checkpoints ({filteredData.visits.length})
            </h3>
            <span className="text-[10px] text-slate-400">Explicit consent verified • Never continuously tracked</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {filteredData.visits.slice(0, 6).map((v) => (
              <div
                key={v.visitId}
                onClick={() => setSelectedMarker(v)}
                className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800 hover:border-indigo-400 cursor-pointer flex items-start justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-bold text-[10px]">
                      {v.visitId}
                    </span>
                    <span className="font-bold text-slate-800 dark:text-white truncate">{v.workerName}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 truncate">{v.customerName} • {v.district}</p>
                  <p className="text-[11px] text-slate-500 truncate">{v.purpose}</p>
                  <p className="font-mono text-[10px] text-slate-400">
                    {Number(v.latitude).toFixed(4)}, {Number(v.longitude).toFixed(4)} • {new Date(v.recordedAt).toLocaleString('en-IN')}
                  </p>
                </div>
                {(roleMode === 'owner' || roleMode === 'worker') && (
                  <button
                    type="button"
                    title="Delete visit checkpoint"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteVisit(v.visitId);
                    }}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* OPT-IN SINGLE-CHECKIN VISIT MODAL */}
      {showVisitModal && (
        <div className="fixed inset-0 z-[1000] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 w-full max-w-md rounded-3xl p-6 border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center space-x-2">
                <Crosshair className="w-5 h-5 text-indigo-600" />
                <h3 className="font-black text-sm text-slate-900 dark:text-white">
                  Log Permitted Site Visit Location
                </h3>
              </div>
              <button type="button" onClick={() => setShowVisitModal(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCaptureAndSubmitVisit} className="space-y-3.5 text-xs">
              <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200 text-[11px] leading-relaxed">
                <strong>Privacy Guarantee:</strong> Browser location is requested ONLY once right when you click submit below. Continuous or background GPS tracking is never used.
              </div>

              {gpsError && (
                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold">
                  {gpsError}
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Assigned Customer Site (Optional)
                </label>
                <select
                  value={visitForm.customerId}
                  onChange={(e) => setVisitForm({ ...visitForm, customerId: e.target.value })}
                  className="w-full py-2 px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white"
                >
                  <option value="">General Field Site Check-In</option>
                  {customerList.map((c) => (
                    <option key={c.customerId} value={c.customerId}>
                      {c.fullName} ({c.customerId}) — {c.district}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Visit Purpose
                </label>
                <select
                  value={visitForm.purpose}
                  onChange={(e) => setVisitForm({ ...visitForm, purpose: e.target.value })}
                  className="w-full py-2 px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white"
                >
                  <option value="Site Feasibility Survey">Site Feasibility Survey</option>
                  <option value="Solar Panel & Inverter Installation">Solar Panel & Inverter Installation</option>
                  <option value="TNEB Net-Meter Inspection">TNEB Net-Meter Inspection</option>
                  <option value="Service / Maintenance Check">Service / Maintenance Check</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                  Inspection Notes
                </label>
                <textarea
                  rows={2}
                  value={visitForm.notes}
                  onChange={(e) => setVisitForm({ ...visitForm, notes: e.target.value })}
                  placeholder="Optional rooftop notes..."
                  className="w-full py-2 px-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-white"
                />
              </div>

              {visitForm.customerId && (
                <label className="flex items-start space-x-2 cursor-pointer text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={visitForm.updateCustomerSiteCoords}
                    onChange={(e) => setVisitForm({ ...visitForm, updateCustomerSiteCoords: e.target.checked })}
                    className="mt-0.5 rounded text-teal-600"
                  />
                  <span>Also save captured GPS coordinates as this customer&apos;s verified site location (if missing)</span>
                </label>
              )}

              <label className="flex items-start space-x-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 cursor-pointer font-semibold text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={visitForm.consentGranted}
                  onChange={(e) => setVisitForm({ ...visitForm, consentGranted: e.target.checked })}
                  className="mt-0.5 rounded text-indigo-600"
                />
                <span>{t('map.gpsConsentLabel')}</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowVisitModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="submit"
                  disabled={capturingGps || !visitForm.consentGranted}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center space-x-1.5 disabled:opacity-50"
                >
                  {capturingGps ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
                  <span>{capturingGps ? '...' : t('map.captureSaveVisitBtn')}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
