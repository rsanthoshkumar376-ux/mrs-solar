import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Sparkles, TrendingUp, AlertTriangle, CheckCircle2, FileText,
  Download, Printer, Zap, Sun, ShieldCheck, Lightbulb
} from 'lucide-react';
import api from '../utils/api.js';

/**
 * AI Solar Analytics Suite for MRS Solar Cloud
 * Displays generation/savings predictions (clearly tagged as Estimates),
 * unusual drop alerts from actual logs, grid-tie recommendations, and monthly reports.
 */
export default function SolarCloudAiAnalytics({ aiAnalytics, customerId, isTa: isTaProp }) {
  const { t, i18n } = useTranslation();
  const isTa = typeof isTaProp === 'boolean' ? isTaProp : (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('ta');
  const [generatingReport, setGeneratingReport] = useState(false);
  const [reportNotice, setReportNotice] = useState('');

  if (!aiAnalytics) return null;

  const { predictions, dropAlerts = [], recommendations = [], monthlyReport } = aiAnalytics;

  const handleDownloadMonthlyCsv = async () => {
    try {
      setGeneratingReport(true);
      // Persist report snapshot in cloud if online
      let latestReport = monthlyReport;
      try {
        const res = await api.get(`/solar-cloud/report${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ''}`);
        if (res.data?.report) latestReport = res.data.report;
      } catch {}

      const headers = [
        'Report ID', 'Report Month', 'Customer ID', 'Customer Name', 'System Size (kW)',
        'Architecture', 'Total Generated (kWh)', 'Actual Verified Share (kWh)', 'Estimated Baseline Share (kWh)',
        'Actual Logged Days', 'TNEB Grid Export (kWh)', 'Estimated Savings (INR)', 'Performance Score (%)', 'CO2 Offset (kg)'
      ];
      const row = [
        latestReport.reportId,
        latestReport.reportMonth,
        latestReport.customerId,
        `"${latestReport.customerName || ''}"`,
        latestReport.systemCapacityKw,
        `"${latestReport.systemArchitecture}"`,
        latestReport.totalGeneratedKwh,
        latestReport.actualKwhShare,
        latestReport.estimatedKwhShare,
        latestReport.actualLoggedDays,
        latestReport.gridExportKwh,
        latestReport.estimatedSavingsInr,
        latestReport.performanceScorePct,
        latestReport.co2AvoidedKg
      ];

      const csvContent = `${headers.join(',')}\n${row.join(',')}\n`;
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `MRS_Solar_Cloud_Report_${latestReport.customerId}_${latestReport.monthKey}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setReportNotice(t('solarCloud.reportSavedNotice'));
      setTimeout(() => setReportNotice(''), 4000);
    } finally {
      setGeneratingReport(false);
    }
  };

  const handlePrintReport = () => {
    window.print();
  };

  return (
    <div className="space-y-5">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-blue-900/60">
        <div className="flex items-center space-x-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-yellow-400 text-slate-950 flex items-center justify-center shadow-md shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h4 className="font-black text-white text-base sm:text-lg">
              {t('solarCloud.aiAnalyticsTitle')}
            </h4>
            <p className="text-[11px] text-slate-300">
              {t('solarCloud.aiAnalyticsSubtitle')}
            </p>
          </div>
        </div>

        <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-300 border border-amber-400/40 self-start sm:self-auto">
          <Sun className="w-3.5 h-3.5 text-yellow-300" />
          <span>{t('solarCloud.gridEngineBadge')}</span>
        </span>
      </div>

      {/* Row 1: Predictions Grid + Unusual Drop Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        
        {/* 1. Generation & Savings Predictions (5 cols) */}
        <div className="lg:col-span-5 rounded-3xl bg-[#0d152a] border border-blue-900/70 p-5 space-y-4 shadow-lg">
          <div className="flex items-center justify-between">
            <h5 className="font-extrabold text-white text-sm flex items-center space-x-2">
              <TrendingUp className="w-4 h-4 text-amber-400" />
              <span>{t('solarCloud.predictionsTitle')}</span>
            </h5>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-400/40">
              {isTa ? 'கணிப்பு (Estimated)' : 'Estimated Prediction'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-blue-900/60">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                {isTa ? 'அடுத்த 7 நாட்கள் கணிப்பு' : 'Next 7 Days Yield'}
              </span>
              <p className="text-xl font-black text-yellow-300 font-mono mt-1">
                ~{predictions?.next7DaysKwh} kWh
              </p>
              <span className="text-[10px] text-amber-300/90 block mt-0.5">Estimated Forecast</span>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-950/80 border border-blue-900/60">
              <span className="text-[10px] font-bold uppercase text-slate-400 block">
                {isTa ? 'அடுத்த 30 நாட்கள் கணிப்பு' : 'Next 30 Days Yield'}
              </span>
              <p className="text-xl font-black text-orange-300 font-mono mt-1">
                ~{predictions?.next30DaysKwh} kWh
              </p>
              <span className="text-[10px] text-amber-300/90 block mt-0.5">
                ~{predictions?.predictedMonthlyExportKwh} kWh to EB Grid
              </span>
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-gradient-to-r from-blue-950/90 via-slate-900 to-amber-950/30 border border-amber-400/30 flex items-center justify-between gap-3">
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-amber-300 block">
                {isTa ? 'கணிக்கப்பட்ட மாதாந்திர TNEB சேமிப்பு' : 'Predicted Monthly TNEB Bill Savings'}
              </span>
              <p className="text-2xl font-black text-white mt-0.5 font-mono">
                ₹{(predictions?.predictedMonthlySavingsInr || 0).toLocaleString('en-IN')}
                <span className="text-xs font-normal text-slate-400"> / mo</span>
              </p>
              <span className="text-[10px] text-slate-300 block mt-0.5">
                ~₹{(predictions?.predictedBiMonthlySavingsInr || 0).toLocaleString('en-IN')} per bi-monthly TNEB bill cycle
              </span>
            </div>
            <Zap className="w-8 h-8 text-yellow-400 shrink-0" />
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            ℹ️ {predictions?.confidenceNote}
          </p>
        </div>

        {/* 2. Unusual Generation Drop Alerts (7 cols) */}
        <div className="lg:col-span-7 rounded-3xl bg-[#0d152a] border border-blue-900/70 p-5 space-y-4 shadow-lg flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h5 className="font-extrabold text-white text-sm flex items-center space-x-2">
                <AlertTriangle className={`w-4 h-4 ${dropAlerts.length > 0 ? 'text-orange-400 animate-pulse' : 'text-emerald-400'}`} />
                <span>{isTa ? 'மின் உற்பத்தி குறைபாடு எச்சரிக்கைகள்' : 'Unusual Generation Drop Alerts'}</span>
              </h5>
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                dropAlerts.length > 0
                  ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40'
                  : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
              }`}>
                {dropAlerts.length > 0 ? `${dropAlerts.length} Alert(s)` : 'Healthy Status'}
              </span>
            </div>

            {dropAlerts.length === 0 ? (
              <div className="p-4 rounded-2xl bg-emerald-950/30 border border-emerald-500/30 flex items-start space-x-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-extrabold text-emerald-300">
                    {isTa ? 'அசாதாரண மின் உற்பத்தி வீழ்ச்சி எதுவும் கண்டறியப்படவில்லை!' : 'No Unusual Generation Drops Detected'}
                  </p>
                  <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                    {isTa
                      ? 'உங்கள் ஆன்-கிரிட் சோலார் அமைப்பு சாதாரண திறனுடன் செயல்படுகிறது. தொடர்ந்து உண்மையான மீட்டர் அளவீடுகளை ஒத்திசைக்கவும்.'
                      : 'All verified meter logs fall within healthy Tamil Nadu seasonal irradiance range. Keep syncing actual inverter readings to monitor panel cleanliness and TANGEDCO grid stability.'}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                {dropAlerts.map(alert => (
                  <div key={alert.id} className="p-3.5 rounded-2xl bg-orange-950/40 border border-orange-500/40 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-orange-300">{alert.title}</span>
                      <span className="text-[10px] font-mono font-bold bg-orange-500/20 text-orange-200 px-2 py-0.5 rounded">
                        Actual: {alert.actualKwh} vs Exp: {alert.expectedKwh} kWh
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300">{alert.causeAnalysis}</p>
                    <p className="text-[11px] text-yellow-300 font-semibold">Action: {alert.actionItem}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Recommendations Strip */}
          <div className="space-y-2 pt-2 border-t border-blue-900/50">
            <span className="text-[10px] font-black uppercase tracking-wider text-amber-300 flex items-center space-x-1.5">
              <Lightbulb className="w-3.5 h-3.5" />
              <span>{isTa ? 'செயல்திறன் பரிந்துரைகள்' : 'AI Solar Performance Recommendations'}</span>
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {recommendations.slice(0, 4).map(rec => (
                <div key={rec.id} className="p-3 rounded-xl bg-slate-950/70 border border-blue-900/60 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold text-amber-300 uppercase">{rec.category}</span>
                    <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-white/10 text-white">{rec.priority}</span>
                  </div>
                  <p className="text-xs font-bold text-white leading-snug">{rec.title}</p>
                  <p className="text-[11px] text-slate-400 leading-snug">{rec.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Automated Monthly Report Card */}
      {monthlyReport && (
        <div className="rounded-3xl bg-gradient-to-br from-[#0e1a36] via-[#0b1328] to-slate-950 border border-amber-400/30 p-5 sm:p-6 shadow-xl print-card space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-blue-900/60">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-white/10 border border-white/20 text-yellow-300 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center flex-wrap gap-2">
                  <h5 className="font-black text-white text-sm sm:text-base">
                    {isTa ? `தானியங்கி மாதாந்திர அறிக்கை — ${monthlyReport.reportMonth}` : `Automated Monthly Solar Report — ${monthlyReport.reportMonth}`}
                  </h5>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-blue-900/80 text-blue-200 border border-blue-700">
                    {monthlyReport.reportId}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  {monthlyReport.customerName} ({monthlyReport.customerId}) • {monthlyReport.systemCapacityKw} kW {monthlyReport.systemArchitecture}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 no-print">
              <button
                type="button"
                disabled={generatingReport}
                onClick={handleDownloadMonthlyCsv}
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-400 hover:from-orange-400 hover:to-yellow-300 text-slate-950 font-black text-xs shadow-md flex items-center space-x-1.5 transition-all"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{generatingReport ? 'Generating...' : (isTa ? 'CSV பதிவிறக்கு' : 'Download CSV Report')}</span>
              </button>
              <button
                type="button"
                onClick={handlePrintReport}
                className="px-3.5 py-2 rounded-xl bg-white text-slate-950 hover:bg-slate-100 font-bold text-xs shadow-md flex items-center space-x-1.5 transition-all"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{isTa ? 'அச்சிடு / PDF' : 'Print / PDF'}</span>
              </button>
            </div>
          </div>

          {reportNotice && (
            <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-xs font-bold flex items-center space-x-2">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span>{reportNotice}</span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="p-3 rounded-xl bg-slate-950/70 border border-blue-900/60">
              <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Month Output</span>
              <span className="text-base font-black text-white font-mono">{monthlyReport.totalGeneratedKwh} kWh</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-emerald-500/30">
              <span className="text-[10px] uppercase font-bold text-emerald-300 block">Actual Verified</span>
              <span className="text-base font-black text-emerald-300 font-mono">{monthlyReport.actualKwhShare} kWh</span>
              <span className="text-[9px] text-slate-400 block">{monthlyReport.actualLoggedDays} logged day(s)</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-amber-400/30">
              <span className="text-[10px] uppercase font-bold text-amber-300 block">Estimated Share</span>
              <span className="text-base font-black text-amber-300 font-mono">{monthlyReport.estimatedKwhShare} kWh</span>
              <span className="text-[9px] text-slate-400 block">Baseline projection</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-blue-900/60">
              <span className="text-[10px] uppercase font-bold text-sky-300 block">EB Grid Export</span>
              <span className="text-base font-black text-sky-300 font-mono">{monthlyReport.gridExportKwh} kWh</span>
            </div>
            <div className="p-3 rounded-xl bg-slate-950/70 border border-blue-900/60">
              <span className="text-[10px] uppercase font-bold text-yellow-300 block">Month Savings</span>
              <span className="text-base font-black text-yellow-300 font-mono">₹{(monthlyReport.estimatedSavingsInr || 0).toLocaleString('en-IN')}</span>
            </div>
          </div>

          <p className="text-xs text-slate-300 leading-relaxed bg-slate-950/50 p-3.5 rounded-xl border border-blue-950">
            <strong className="text-white">Summary:</strong> {monthlyReport.executiveSummary}
          </p>
        </div>
      )}
    </div>
  );
}
