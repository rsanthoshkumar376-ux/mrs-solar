import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { BarChart3, Zap, Sparkles } from 'lucide-react';
import { SolarChartBar, useSolarMotion } from './MotionPrimitives.jsx';

/**
 * Interactive Daily / Monthly / Yearly Solar Generation Chart
 * Visually distinguishes Actual Meter Readings from Estimated / Demonstration baselines.
 */
export default function SolarCloudCharts({ charts, isTa = false }) {
  const { prefersReduced, ease } = useSolarMotion();
  const [period, setPeriod] = useState('daily'); // 'daily' | 'monthly' | 'yearly'
  const [selectedIdx, setSelectedIdx] = useState(null);

  const series = period === 'daily'
    ? (charts?.daily || [])
    : period === 'monthly'
    ? (charts?.monthly || [])
    : (charts?.yearly || []);

  useEffect(() => {
    if (series.length > 0) {
      setSelectedIdx(series.length - 1);
    } else {
      setSelectedIdx(null);
    }
  }, [period, series.length]);

  const maxVal = Math.max(
    ...series.map(item => Math.max(Number(item.unitsGenerated) || 0, Number(item.predictedFullMonthKwh) || 0)),
    5
  );

  const activePoint = selectedIdx !== null && series[selectedIdx] ? series[selectedIdx] : series[series.length - 1];

  return (
    <div className="rounded-3xl bg-[#0d152a] border border-blue-900/70 p-5 sm:p-6 shadow-xl space-y-5">
      {/* Header + Period Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-blue-900/60">
        <div className="flex items-center space-x-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/30 text-amber-400 flex items-center justify-center shrink-0">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h4 className="font-extrabold text-white text-sm sm:text-base">
              {isTa ? 'சோலார் மின் உற்பத்தி வரைபடம்' : 'Solar Generation Analytics Chart'}
            </h4>
            <p className="text-[11px] text-slate-400">
              {isTa
                ? 'உண்மையான மீட்டர் அளவீடுகள் vs கணிக்கப்பட்ட/மாதிரி உற்பத்தி'
                : 'Actual Verified Meter Readings vs Estimated / Projected Baseline (Grid-Connected)'}
            </p>
          </div>
        </div>

        <div className="inline-flex p-1 rounded-xl bg-slate-950 border border-blue-900/60 self-start sm:self-auto">
          {[
            { id: 'daily', label: isTa ? 'தினசரி (14 நா)' : 'Daily (14D)' },
            { id: 'monthly', label: isTa ? 'மாதாந்திர (12 மா)' : 'Monthly (12M)' },
            { id: 'yearly', label: isTa ? 'ஆண்டு (Yearly)' : 'Yearly' }
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setPeriod(tab.id)}
              className={`relative px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                period === tab.id
                  ? 'text-[#0B132B]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {period === tab.id && (
                <motion.span
                  layoutId="solar-cloud-period-pill"
                  transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
                  className="absolute inset-0 rounded-lg bg-gradient-to-r from-orange-500 to-[#FFB703] shadow-md"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-4 text-[11px]">
        <div className="flex items-center space-x-1.5">
          <span className="w-3 h-3 rounded bg-gradient-to-t from-orange-500 to-yellow-300 inline-block shadow-sm"></span>
          <span className="text-white font-semibold">
            {isTa ? 'உண்மை அளவீடு (Actual Reading)' : 'Actual Reading (Cloud Synced)'}
          </span>
        </div>
        <div className="flex items-center space-x-1.5">
          <span className="w-3 h-3 rounded bg-amber-400/30 border border-dashed border-amber-300 inline-block"></span>
          <span className="text-amber-200 font-semibold">
            {isTa ? 'மாதிரி / கணிப்பு (Estimated / Demo)' : 'Estimated / Demo Baseline'}
          </span>
        </div>
        <div className="flex items-center space-x-1.5">
          <Zap className="w-3.5 h-3.5 text-sky-400" />
          <span className="text-slate-300">
            {isTa ? 'TNEB கிரிட் ஏற்றுமதி (kWh)' : 'EB Grid Export Tracked per Bar'}
          </span>
        </div>
      </div>

      {/* Bar Chart Area */}
      <div className="pt-2">
        <div className="flex items-end justify-between gap-1.5 sm:gap-2.5 h-52 sm:h-60 px-2 pt-6 pb-2 bg-slate-950/60 rounded-2xl border border-blue-950 overflow-x-auto">
          {series.map((item, idx) => {
            const val = Number(item.unitsGenerated) || 0;
            const heightPct = Math.max(8, Math.min(100, Math.round((val / maxVal) * 100)));
            const isSelected = selectedIdx === idx;
            const hasActual = period === 'daily'
              ? Boolean(item.isActual)
              : (Number(item.actualKwh) || 0) > 0;

            const barStyle = hasActual
              ? 'bg-gradient-to-t from-orange-600 via-orange-400 to-yellow-300 border border-yellow-200/70 shadow-lg shadow-orange-500/25'
              : 'bg-amber-400/25 border border-dashed border-amber-400/70 hover:bg-amber-400/40';

            return (
              <button
                key={item.date || item.monthKey || item.year || idx}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`flex-1 min-w-[28px] sm:min-w-[36px] h-full flex flex-col items-center justify-end group focus:outline-none`}
              >
                <span className={`text-[9px] font-mono font-bold mb-1 transition-colors ${
                  isSelected ? 'text-yellow-300' : 'text-slate-400 group-hover:text-white'
                }`}>
                  {val >= 100 ? Math.round(val) : val.toFixed(1)}
                </span>

                <div className="w-full flex items-end justify-center h-[78%]">
                  <SolarChartBar
                    key={`${period}-${item.date || item.monthKey || item.year || idx}`}
                    index={idx}
                    heightPct={heightPct}
                    isSelected={isSelected}
                    className={`w-full max-w-[34px] rounded-t-lg transition-colors ${barStyle} ${
                      isSelected ? 'ring-2 ring-white' : ''
                    }`}
                  />
                </div>

                <span className={`text-[9px] sm:text-[10px] mt-1.5 font-semibold truncate max-w-full ${
                  isSelected ? 'text-amber-300 font-black' : 'text-slate-400'
                }`}>
                  {period === 'daily' ? (item.label?.split(' ')[0] || item.shortDay) : item.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive Selected Point Breakdown Strip */}
      {activePoint && (
        <motion.div
          key={activePoint.date || activePoint.monthKey || activePoint.year}
          initial={prefersReduced ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
          className="p-3.5 sm:p-4 rounded-2xl bg-blue-950/50 border border-blue-800/60 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
        >
          <div className="space-y-1">
            <div className="flex items-center flex-wrap gap-2">
              <span className="font-black text-white text-sm">
                {activePoint.date || activePoint.label || activePoint.year}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wide ${
                (period === 'daily' ? activePoint.isActual : (Number(activePoint.actualKwh) || 0) > 0)
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
              }`}>
                {activePoint.dataLabel || (activePoint.isActual ? 'Actual Reading' : 'Estimated / Demo')}
              </span>
              {activePoint.isFuturePrediction && (
                <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/20 text-indigo-200 border border-indigo-400/30">
                  <Sparkles className="w-3 h-3" />
                  <span>Forecast</span>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-300">
              {period === 'daily' && activePoint.notes ? activePoint.notes : 'Grid-connected solar generation & TANGEDCO net export'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left sm:text-right shrink-0">
            <div>
              <span className="text-[10px] text-slate-400 block uppercase">Generated</span>
              <span className="font-mono font-black text-yellow-300">{activePoint.unitsGenerated} kWh</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block uppercase">EB Export</span>
              <span className="font-mono font-black text-sky-300">{activePoint.gridExportKwh ?? 0} kWh</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block uppercase">Savings</span>
              <span className="font-mono font-black text-emerald-300">₹{(activePoint.savingsInr || 0).toLocaleString('en-IN')}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block uppercase">Performance</span>
              <span className="font-mono font-black text-white">{activePoint.performancePct ?? 98}%</span>
            </div>
          </div>
        </motion.div>
      )}
    </div>
  );
}
