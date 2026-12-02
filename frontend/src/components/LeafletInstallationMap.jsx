import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertTriangle, Loader2, RefreshCw, MapPin } from 'lucide-react';

const DEFAULT_OSM_TILE_URL =
  import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const FALLBACK_HOT_TILE_URL = 'https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  import.meta.env.VITE_MAP_TILE_ATTRIBUTION ||
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildMarkerIcon(markerType, isSelected) {
  let bg = '#0d9488'; // Customer installation teal
  let ring = 'rgba(13,148,136,0.28)';
  let symbol = '☀';

  if (markerType === 'work_location') {
    bg = '#d97706'; // Technician assignment amber
    ring = 'rgba(217,119,6,0.30)';
    symbol = '🛠';
  } else if (markerType === 'visit_checkin') {
    bg = '#4f46e5'; // Visit check-in indigo
    ring = 'rgba(79,70,229,0.30)';
    symbol = '📍';
  }

  const size = isSelected ? 36 : 30;
  const border = isSelected ? '3px solid #fde047' : '2.5px solid #ffffff';

  return L.divIcon({
    className: 'mrs-solar-leaflet-pin',
    html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bg};border:${border};box-shadow:0 0 0 6px ${ring},0 4px 10px rgba(15,23,42,0.35);display:flex;align-items:center;justify-content:center;color:#ffffff;font-size:${isSelected ? 15 : 13}px;font-weight:700;transition:transform 0.15s;">${symbol}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -(size / 2)]
  });
}

export default function LeafletInstallationMap({
  markers = [],
  loading = false,
  selectedMarker = null,
  onSelectMarker = null,
  heightClass = 'h-[340px] sm:h-[420px] lg:h-[470px]',
  emptyMessage = 'No verified geographic coordinates in current filter (no fabricated pins plotted).'
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const tileLayerRef = useRef(null);
  const markersLayerRef = useRef(null);
  const onSelectRef = useRef(onSelectMarker);

  const [mapReady, setMapReady] = useState(false);
  const [tileError, setTileError] = useState('');
  const [tileMirror, setTileMirror] = useState(DEFAULT_OSM_TILE_URL);

  useEffect(() => {
    onSelectRef.current = onSelectMarker;
  }, [onSelectMarker]);

  // Initialize Leaflet Map instance once cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    let mapInstance = null;
    try {
      // Neutral regional viewport for Tamil Nadu (no marker placed without real coords)
      mapInstance = L.map(el, {
        center: [12.95, 79.95],
        zoom: 8,
        zoomControl: true,
        attributionControl: true,
        minZoom: 4,
        maxZoom: 19
      });

      const layerGroup = L.layerGroup().addTo(mapInstance);
      mapRef.current = mapInstance;
      markersLayerRef.current = layerGroup;
      setMapReady(true);

      const ro = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            try {
              mapInstance?.invalidateSize({ animate: false });
            } catch {}
          })
        : null;
      if (ro) ro.observe(el);

      return () => {
        if (ro) ro.disconnect();
        try {
          mapInstance.remove();
        } catch {}
        mapRef.current = null;
        markersLayerRef.current = null;
        tileLayerRef.current = null;
      };
    } catch (err) {
      setTileError(err?.message || 'Unable to initialize interactive map engine.');
    }
  }, []);

  // Attach / swap OpenStreetMap TileLayer obeying OSM attribution & error handling
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (tileLayerRef.current) {
      try {
        map.removeLayer(tileLayerRef.current);
      } catch {}
    }

    setTileError('');
    const tl = L.tileLayer(tileMirror, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
      detectRetina: false
    });

    let errCount = 0;
    tl.on('tileerror', () => {
      errCount += 1;
      if (errCount >= 3) {
        setTileError('Unable to load some OpenStreetMap tiles. Check internet access or retry.');
      }
    });
    tl.on('tileload', () => {
      errCount = 0;
      setTileError('');
    });

    tl.addTo(map);
    tileLayerRef.current = tl;
  }, [tileMirror, mapReady]);

  // Sync verified markers onto map layer & fit responsive bounds
  useEffect(() => {
    const map = mapRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const validMarkers = (markers || []).filter(
      (m) =>
        m &&
        m.latitude !== null &&
        m.longitude !== null &&
        Number.isFinite(Number(m.latitude)) &&
        Number.isFinite(Number(m.longitude))
    );

    const bounds = [];
    for (const item of validMarkers) {
      const lat = Number(item.latitude);
      const lng = Number(item.longitude);
      bounds.push([lat, lng]);

      const isSel =
        selectedMarker &&
        selectedMarker.id === item.id &&
        selectedMarker.markerType === item.markerType;

      const marker = L.marker([lat, lng], {
        icon: buildMarkerIcon(item.markerType, Boolean(isSel)),
        title: item.customerName || item.title || item.id
      });

      const badgeLabel =
        item.markerType === 'work_location'
          ? 'Technician Assignment'
          : item.markerType === 'visit_checkin'
            ? 'Permitted Visit Check-In'
            : 'Solar Installation';

      const popupHtml = `
        <div style="font-family:system-ui,-apple-system,sans-serif;min-width:190px;max-width:250px;font-size:12px;line-height:1.45;">
          <div style="font-size:10px;font-weight:800;text-transform:uppercase;color:#0d9488;margin-bottom:2px;">${escapeHtml(badgeLabel)}</div>
          <div style="font-weight:800;color:#0f172a;font-size:13px;">${escapeHtml(item.customerName || item.taskTitle || 'Site')}</div>
          ${item.installationAddress ? `<div style="color:#475569;margin-top:3px;">${escapeHtml(item.installationAddress)}</div>` : ''}
          <div style="color:#64748b;margin-top:2px;">District: <strong>${escapeHtml(item.district || '—')}</strong></div>
          ${item.technicianName || item.assignedWorkerName || item.workerName ? `<div style="color:#334155;margin-top:2px;">Technician: <strong>${escapeHtml(item.technicianName || item.assignedWorkerName || item.workerName)}</strong></div>` : ''}
          <div style="color:#94a3b8;font-family:monospace;font-size:10px;margin-top:4px;">${lat.toFixed(5)}, ${lng.toFixed(5)}</div>
        </div>
      `;
      marker.bindPopup(popupHtml);
      marker.on('click', () => {
        if (onSelectRef.current) onSelectRef.current(item);
      });
      marker.addTo(layer);
    }

    if (bounds.length === 1) {
      map.setView(bounds[0], 14, { animate: true });
    } else if (bounds.length > 1) {
      map.fitBounds(L.latLngBounds(bounds), { padding: [42, 42], maxZoom: 13 });
    }
  }, [markers, selectedMarker, mapReady]);

  const validMarkerCount = (markers || []).filter(
    (m) =>
      m &&
      m.latitude !== null &&
      m.longitude !== null &&
      Number.isFinite(Number(m.latitude)) &&
      Number.isFinite(Number(m.longitude))
  ).length;

  return (
    <div
      className={`relative w-full ${heightClass} rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 shadow-inner`}
      data-testid="leaflet-map-container"
    >
      <div ref={containerRef} className="w-full h-full z-0" />

      {loading && (
        <div className="absolute inset-0 z-[500] bg-slate-900/45 backdrop-blur-xs flex flex-col items-center justify-center text-white gap-2">
          <Loader2 className="w-7 h-7 animate-spin text-teal-400" />
          <span className="text-xs font-bold tracking-wide">Loading OpenStreetMap Layers...</span>
        </div>
      )}

      {tileError && (
        <div className="absolute top-3 left-14 right-3 z-[500] p-2.5 rounded-xl bg-amber-950/90 border border-amber-500/60 text-amber-100 text-xs flex flex-wrap items-center justify-between gap-2 shadow-lg">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{tileError}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTileMirror(tileMirror === DEFAULT_OSM_TILE_URL ? FALLBACK_HOT_TILE_URL : DEFAULT_OSM_TILE_URL)}
              className="px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-[11px] hover:bg-amber-400"
            >
              Switch Mirror
            </button>
            <button
              type="button"
              onClick={() => setTileMirror((prev) => `${prev.split('?')[0]}?r=${Date.now()}`)}
              className="px-2 py-1 rounded-lg bg-slate-800 text-white font-bold text-[11px] hover:bg-slate-700 flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}

      {!loading && validMarkerCount === 0 && (
        <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-[450] flex justify-center">
          <div className="px-3.5 py-2 rounded-xl bg-white/95 dark:bg-slate-950/95 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 shadow-lg flex items-center gap-2">
            <MapPin className="w-4 h-4 text-amber-500 shrink-0" />
            <span>{emptyMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
}
