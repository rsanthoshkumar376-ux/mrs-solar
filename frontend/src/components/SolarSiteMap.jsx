import React, { useState, useEffect } from 'react';
import { MapPin, Navigation, ExternalLink, Compass, AlertCircle } from 'lucide-react';
import { translations, getLanguage } from '../utils/translations.js';
import LeafletInstallationMap from './LeafletInstallationMap.jsx';

export default function SolarSiteMap({ customer }) {
  const [lang, setLang] = useState(getLanguage);

  useEffect(() => {
    const handleLangChange = () => setLang(getLanguage());
    window.addEventListener('language-change', handleLangChange);
    return () => window.removeEventListener('language-change', handleLangChange);
  }, []);

  const t = translations[lang] || translations.en;

  const addressQuery =
    customer?.installationAddress ||
    customer?.address ||
    `${customer?.city || ''}, ${customer?.district || ''}, Tamil Nadu, India`;
  const customerName = customer?.fullName || 'Customer';

  // Strictly validate real stored coordinates — NEVER substitute fabricated coordinates
  const latNum = Number(customer?.latitude);
  const lngNum = Number(customer?.longitude);
  const hasCoords =
    customer?.latitude !== null &&
    customer?.latitude !== undefined &&
    customer?.longitude !== null &&
    customer?.longitude !== undefined &&
    Number.isFinite(latNum) &&
    Number.isFinite(lngNum) &&
    (Math.abs(latNum) > 0.0001 || Math.abs(lngNum) > 0.0001);

  const googleMapsNavUrl = hasCoords
    ? `https://www.google.com/maps/dir/?api=1&destination=${latNum},${lngNum}`
    : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(addressQuery)}`;

  const googleMapsViewUrl = hasCoords
    ? `https://www.openstreetmap.org/?mlat=${latNum}&mlon=${lngNum}#map=16/${latNum}/${lngNum}`
    : `https://www.openstreetmap.org/search?query=${encodeURIComponent(addressQuery)}`;

  const siteMarker = hasCoords
    ? [
        {
          id: customer.customerId || 'site',
          markerType: 'installation',
          customerId: customer.customerId,
          customerName,
          installationAddress: customer?.installationAddress || customer?.address || '',
          district: customer?.district || customer?.city || 'Tamil Nadu',
          latitude: latNum,
          longitude: lngNum
        }
      ]
    : [];

  return (
    <div className="glass-premium rounded-3xl p-5 sm:p-6 shadow-sm space-y-4 overflow-hidden border border-slate-200/60 dark:border-slate-800/60">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200/50 dark:border-slate-800/50">
        <div className="flex items-center space-x-2">
          <div className="w-8 h-8 rounded-xl bg-teal-50 dark:bg-teal-950/40 text-teal-600 dark:text-teal-400 flex items-center justify-center">
            <Compass className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-bold text-slate-800 dark:text-white text-sm">
              {t.siteMapTitle || 'Solar Installation Site Map'}
            </h3>
            <p className="text-[11px] text-slate-500">
              {t.siteMapSubtitle || 'Interactive Leaflet & OpenStreetMap Location'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <a
            href={googleMapsNavUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all"
          >
            <Navigation className="w-3.5 h-3.5" />
            <span>{t.startGpsNav || 'Directions'}</span>
          </a>
          <a
            href={googleMapsViewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
            title="Open in OpenStreetMap"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {/* INTERACTIVE LEAFLET + OPENSTREETMAP VIEWER */}
      {hasCoords ? (
        <LeafletInstallationMap
          markers={siteMarker}
          heightClass="h-64 sm:h-72"
          selectedMarker={siteMarker[0]}
        />
      ) : (
        <div className="rounded-2xl p-6 bg-slate-50 dark:bg-slate-900/70 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
          <AlertCircle className="w-7 h-7 text-amber-500 mx-auto" />
          <p className="text-xs font-bold text-slate-800 dark:text-white">
            Site GPS / OpenStreetMap Coordinates Not Yet Recorded
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            MRS SOLAR never plots fabricated coordinates. Coordinates appear automatically once verified on-site or resolved from your installation address via OpenStreetMap.
          </p>
        </div>
      )}

      {/* FOOTER METADATA */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
        <div className="bg-slate-50 dark:bg-slate-900/40 p-2.5 rounded-xl border border-slate-200/40 dark:border-slate-800/40">
          <span className="text-[10px] uppercase font-bold text-slate-400">{t.installationAddress || 'Installation Address'}</span>
          <p className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5 truncate" title={customer?.installationAddress || customer?.address}>
            {customer?.installationAddress || customer?.address || '—'}
          </p>
        </div>
        <div className="bg-slate-50 dark:bg-slate-900/40 p-2.5 rounded-xl border border-slate-200/40 dark:border-slate-800/40">
          <span className="text-[10px] uppercase font-bold text-slate-400">{t.districtState || 'District / State'}</span>
          <p className="font-semibold text-slate-800 dark:text-slate-200 mt-0.5">
            {customer?.district || customer?.city || 'Tamil Nadu'}, {customer?.state || 'TN'}
          </p>
        </div>
        <div className="bg-slate-50 dark:bg-slate-900/40 p-2.5 rounded-xl border border-slate-200/40 dark:border-slate-800/40">
          <span className="text-[10px] uppercase font-bold text-slate-400">{t.gpsSiteStatus || 'Location Status'}</span>
          <div className={`flex items-center space-x-1.5 mt-0.5 font-bold ${hasCoords ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
            <span className={`w-2 h-2 rounded-full ${hasCoords ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
            <span>{hasCoords ? `${latNum.toFixed(4)}, ${lngNum.toFixed(4)}` : 'Address Only (No Fabricated Pin)'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
