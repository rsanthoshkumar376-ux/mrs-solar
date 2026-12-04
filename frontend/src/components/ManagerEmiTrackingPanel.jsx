import React, { useEffect, useState } from 'react';
import {
  Calendar, AlertTriangle, CheckCircle2, Phone, MessageCircle,
  Download, ShieldCheck, RefreshCw, Clock, Landmark
} from 'lucide-react';
import api from '../utils/api.js';
import { formatCurrency, formatDate } from '../utils/format.js';
import { generateEmiReminderMessage, openWhatsApp } from '../utils/whatsapp.js';

export default function ManagerEmiTrackingPanel({ lang = 'en' }) {
  const isTa = lang === 'ta';
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [viewFilter, setViewFilter] = useState('upcoming'); // 'upcoming' | 'overdue' | 'customers' | 'monthly'
  const [scope, setScope] = useState('all'); // 'all' | 'assigned'
  const [exporting, setExporting] = useState(false);

  const fetchOverview = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/manager/emi-overview?scope=${scope}`);
      setData(res.data);
    } catch (err) {
      console.error('Manager EMI overview error:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview();
  }, [scope]);

  const handleExportCollectionCsv = async () => {
    setExporting(true);
    try {
      const res = await api.get('/manager/emi-collection-report?format=csv', { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `MRS-SOLAR-Manager-EMI-Collection-Report-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      alert('Failed to download EMI collection report.');
    } finally {
      setExporting(false);
    }
  };

  const handleContactCustomerWhatsApp = (row) => {
    const msg = generateEmiReminderMessage({
      customer: {
        fullName: row.fullName,
        customerId: row.customerId,
        mobileNumber: row.mobileNumber
      },
      emi: {
        emiNumber: row.emiNumber || row.nextEmiNumber || 1,
        dueDate: row.dueDate || row.nextDueDate,
        emiAmount: row.emiAmount || row.nextEmiAmount || row.monthlyEmi || 0,
        lateFee: row.lateFee || 0,
        status: row.status || row.paymentStatus
      },
      language: lang
    });
    openWhatsApp(row.mobileNumber, msg);
  };

  const summary = data?.summary || {};
  const upcomingEmis = data?.upcomingEmis || [];
  const overdueEmis = data?.overdueEmis || [];
  const customers = data?.customers || [];
  const monthlyReport = data?.monthlyCollectionReport || [];

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-5 sm:p-6 shadow-sm space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Landmark className="w-5 h-5 text-teal-600 dark:text-teal-400" />
            <h3 className="text-base sm:text-lg font-black text-slate-800 dark:text-white">
              {isTa ? 'EMI வசூல் கண்காணிப்பு & அறிக்கைகள்' : 'Customer EMI Tracking & Collection Reports'}
            </h3>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              Owner Rate Cap: {data?.settings?.maxAnnualInterestRate ?? 20}% p.a. (Read-Only)
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {data?.readOnlyRateCapNotice || 'Track assigned customers, upcoming/overdue EMIs, follow-up contacts, and export collection reports.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none"
          >
            <option value="all">All Tracked Customers</option>
            <option value="assigned">Assigned Customers</option>
          </select>
          <button
            type="button"
            onClick={handleExportCollectionCsv}
            disabled={exporting}
            className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold flex items-center space-x-1.5 transition-colors disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Collection Report (CSV)'}</span>
          </button>
          <button
            type="button"
            onClick={fetchOverview}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 hover:bg-slate-100"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400 block">Tracked Loans</span>
          <span className="text-lg font-black text-slate-800 dark:text-white font-mono">{summary.totalTrackedCustomers || 0}</span>
        </div>
        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
          <span className="text-[10px] font-bold uppercase text-slate-400 block">Expected EMI</span>
          <span className="text-base font-black text-slate-800 dark:text-white font-mono">{formatCurrency(summary.totalExpectedEmi || 0, false)}</span>
        </div>
        <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/40">
          <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">Collected</span>
          <span className="text-base font-black text-emerald-700 dark:text-emerald-300 font-mono">{formatCurrency(summary.totalCollected || 0, false)}</span>
        </div>
        <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-800/40">
          <span className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-400 block">Pending EMI</span>
          <span className="text-base font-black text-amber-700 dark:text-amber-300 font-mono">{formatCurrency(summary.totalPending || 0, false)}</span>
        </div>
        <div className="p-3 rounded-2xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200/70 dark:border-rose-800/40">
          <span className="text-[10px] font-bold uppercase text-rose-700 dark:text-rose-400 block">Overdue ({summary.overdueCount || 0})</span>
          <span className="text-base font-black text-rose-700 dark:text-rose-300 font-mono">{formatCurrency(summary.totalOverdue || 0, false)}</span>
        </div>
        <div className="p-3 rounded-2xl bg-teal-50/70 dark:bg-teal-950/20 border border-teal-200/70 dark:border-teal-800/40">
          <span className="text-[10px] font-bold uppercase text-teal-700 dark:text-teal-400 block">Upcoming (7d)</span>
          <span className="text-lg font-black text-teal-700 dark:text-teal-300 font-mono">{summary.upcomingCount || 0}</span>
        </div>
      </div>

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-1.5">
        {[
          { id: 'upcoming', label: `Upcoming EMIs (${upcomingEmis.length})` },
          { id: 'overdue', label: `Overdue Follow-Ups (${overdueEmis.length})` },
          { id: 'customers', label: `Customer Status (${customers.length})` },
          { id: 'monthly', label: `Monthly Collections (${monthlyReport.length})` }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setViewFilter(t.id)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
              viewFilter === t.id
                ? 'bg-slate-800 dark:bg-teal-600 text-white'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tables */}
      {(viewFilter === 'upcoming' || viewFilter === 'overdue') && (
        <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-950 text-slate-500 uppercase text-[10px] sticky top-0">
              <tr>
                <th className="px-3.5 py-2.5">Customer</th>
                <th className="px-3.5 py-2.5">EMI</th>
                <th className="px-3.5 py-2.5">Due Date</th>
                <th className="px-3.5 py-2.5 text-right">Due Amount</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5 text-right">Contact Customer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(viewFilter === 'upcoming' ? upcomingEmis : overdueEmis).length === 0 ? (
                <tr><td colSpan="6" className="px-4 py-8 text-center text-slate-400">No {viewFilter} EMIs in this list.</td></tr>
              ) : (viewFilter === 'upcoming' ? upcomingEmis : overdueEmis).map((row) => (
                <tr key={`${row.customerId}-${row.emiNumber}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3.5 py-2.5">
                    <p className="font-bold text-slate-800 dark:text-white">{row.fullName}</p>
                    <p className="font-mono text-[10px] text-teal-600">{row.customerId} • {row.mobileNumber}</p>
                  </td>
                  <td className="px-3.5 py-2.5 font-bold">#{row.emiNumber}</td>
                  <td className="px-3.5 py-2.5 font-mono">{formatDate(row.dueDate)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono font-bold text-slate-800 dark:text-white">{formatCurrency(row.totalOutstanding)}</td>
                  <td className="px-3.5 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      row.status === 'Overdue' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'
                    }`}>
                      {row.status === 'Overdue' ? `Overdue (${row.daysLate}d)` : `In ${row.daysUntilDue}d`}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right space-x-1.5 whitespace-nowrap">
                    <a
                      href={`tel:${row.mobileNumber}`}
                      className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold"
                    >
                      <Phone className="w-3 h-3" />
                      <span>Call</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => handleContactCustomerWhatsApp(row)}
                      className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                    >
                      <MessageCircle className="w-3 h-3" />
                      <span>Remind</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {viewFilter === 'customers' && (
        <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-950 text-slate-500 uppercase text-[10px] sticky top-0">
              <tr>
                <th className="px-3.5 py-2.5">Customer</th>
                <th className="px-3.5 py-2.5">Approved Rate</th>
                <th className="px-3.5 py-2.5 text-right">Monthly EMI</th>
                <th className="px-3.5 py-2.5 text-right">Paid / Balance</th>
                <th className="px-3.5 py-2.5">Next Due</th>
                <th className="px-3.5 py-2.5">Status</th>
                <th className="px-3.5 py-2.5 text-right">Follow Up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {customers.map((c) => (
                <tr key={c.customerId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3.5 py-2.5">
                    <p className="font-bold text-slate-800 dark:text-white">{c.fullName}</p>
                    <p className="font-mono text-[10px] text-teal-600">{c.customerId} • {c.district}</p>
                  </td>
                  <td className="px-3.5 py-2.5 font-semibold text-indigo-600 dark:text-indigo-400">{c.rateDisplay}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono">{formatCurrency(c.monthlyEmi)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono">
                    <span className="text-emerald-600 font-bold">{formatCurrency(c.totalAmountPaid, false)}</span>
                    <span className="block text-[10px] text-slate-400">Rem: {formatCurrency(c.remainingBalance, false)}</span>
                  </td>
                  <td className="px-3.5 py-2.5 font-mono">{c.nextDueDate ? formatDate(c.nextDueDate) : 'All Paid'}</td>
                  <td className="px-3.5 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      c.paymentStatus === 'Paid' ? 'bg-emerald-50 text-emerald-700'
                      : c.paymentStatus === 'Overdue' ? 'bg-rose-50 text-rose-700'
                      : 'bg-amber-50 text-amber-700'
                    }`}>{c.paymentStatus}</span>
                  </td>
                  <td className="px-3.5 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleContactCustomerWhatsApp(c)}
                      className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold border border-emerald-200 dark:border-emerald-800"
                    >
                      WhatsApp
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {viewFilter === 'monthly' && (
        <div className="overflow-x-auto max-h-72 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-950 text-slate-500 uppercase text-[10px] sticky top-0">
              <tr>
                <th className="px-3.5 py-2.5">Month</th>
                <th className="px-3.5 py-2.5 text-right">Payments</th>
                <th className="px-3.5 py-2.5 text-right">Total Collected</th>
                <th className="px-3.5 py-2.5 text-right">Principal</th>
                <th className="px-3.5 py-2.5 text-right">Interest</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {monthlyReport.length === 0 ? (
                <tr><td colSpan="5" className="px-4 py-8 text-center text-slate-400">No monthly collections recorded yet.</td></tr>
              ) : monthlyReport.map((m) => (
                <tr key={m.month}>
                  <td className="px-3.5 py-2.5 font-mono font-bold">{m.month}</td>
                  <td className="px-3.5 py-2.5 text-right">{m.count}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono font-bold text-emerald-600">{formatCurrency(m.totalCollected)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono">{formatCurrency(m.principalCollected)}</td>
                  <td className="px-3.5 py-2.5 text-right font-mono text-indigo-600">{formatCurrency(m.interestCollected)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
