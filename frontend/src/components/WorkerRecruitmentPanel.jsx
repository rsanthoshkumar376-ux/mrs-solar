import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Briefcase,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Download,
  History,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  XCircle
} from 'lucide-react';
import api from '../utils/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import {
  SolarKpiCard,
  SolarLoadingState,
  SolarModalShell
} from './MotionPrimitives.jsx';
import { AnimatePresence } from 'framer-motion';

const MANAGER_STAGES = [
  'Under Review',
  'Shortlisted',
  'Interview Scheduled',
  'Interview Completed',
  'Recommended for Hiring'
];

export default function WorkerRecruitmentPanel() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isOwner = user?.role === 'admin';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAuditTab, setShowAuditTab] = useState(false);

  // Manager Review / Interview modal
  const [reviewApp, setReviewApp] = useState(null);
  const [reviewForm, setReviewForm] = useState({
    status: 'Shortlisted',
    interviewDate: '',
    interviewMode: 'In-Person',
    interviewNotes: '',
    recommendationSummary: ''
  });

  // Owner Final Approve / Reject modal
  const [ownerModal, setOwnerModal] = useState(null); // { app, decision }
  const [ownerDecisionForm, setOwnerDecisionForm] = useState({
    assignedManagerId: '',
    department: 'Solar Installation & Field Operations',
    designation: 'Solar Installation Technician',
    notes: ''
  });

  const [assignSelections, setAssignSelections] = useState({});

  const loadApplications = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/recruitment/applications', {
        params: {
          status: statusFilter,
          search: searchQuery.trim() || undefined
        }
      });
      setData(res.data);
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.loadError'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    loadApplications();
  }, [loadApplications]);

  const handleAssignManager = async (applicationId, explicitMgrId = null) => {
    const managerId = explicitMgrId || assignSelections[applicationId];
    if (!managerId) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.put(`/recruitment/applications/${applicationId}/assign-manager`, { managerId });
      setFeedback(t('recruitment.assignedSuccess'));
      await loadApplications();
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.actionError'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitManagerReview = async (e) => {
    e.preventDefault();
    if (!reviewApp) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await api.post(`/recruitment/applications/${reviewApp.applicationId}/manager-review`, {
        status: reviewForm.status,
        interviewDate: reviewForm.interviewDate.trim() || undefined,
        interviewMode: reviewForm.interviewMode.trim() || undefined,
        interviewNotes: reviewForm.interviewNotes.trim() || undefined,
        recommendationSummary: reviewForm.recommendationSummary.trim() || undefined
      });
      setReviewApp(null);
      setFeedback(t('recruitment.reviewSavedMsg'));
      await loadApplications();
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.actionError'));
    } finally {
      setBusy(false);
    }
  };

  const handleOwnerDecisionSubmit = async (e) => {
    e.preventDefault();
    if (!ownerModal) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await api.post(`/recruitment/applications/${ownerModal.app.applicationId}/owner-decision`, {
        decision: ownerModal.decision,
        assignedManagerId: ownerDecisionForm.assignedManagerId || undefined,
        department: ownerDecisionForm.department || undefined,
        designation: ownerDecisionForm.designation || undefined,
        notes: ownerDecisionForm.notes.trim() || undefined
      });
      setOwnerModal(null);
      setFeedback(res.data?.message || t('recruitment.decisionSavedMsg'));
      await loadApplications();
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.actionError'));
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadAttachment = async (appId, kind, fileName) => {
    try {
      const res = await api.get(`/recruitment/applications/${appId}/document/${kind}`, {
        responseType: 'blob'
      });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || `${appId}_${kind}`;
      a.click();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.docError'));
    }
  };

  if (loading && !data) {
    return <SolarLoadingState label={t('recruitment.loadingDashboard')} />;
  }

  const stats = data?.stats || {};
  const applications = data?.applications || [];
  const managers = data?.managers || [];

  return (
    <div className="space-y-6" data-testid="worker-recruitment-panel">
      {/* Header Banner */}
      <div className="p-5 sm:p-6 rounded-3xl bg-[#0B132B] text-white shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#FFB703]/20 text-[#FFB703] border border-[#FFB703]/40">
            <Briefcase className="w-3 h-3" />
            <span>{isOwner ? t('recruitment.ownerBadge') : t('recruitment.managerBadge')}</span>
          </span>
          <h2 className="text-xl font-black mt-2 text-white">{t('recruitment.dashboardTitle')}</h2>
          <p className="text-xs text-slate-300 mt-0.5">
            {isOwner ? t('recruitment.ownerSubtitle') : t('recruitment.managerSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwner && (
            <button
              type="button"
              onClick={() => setShowAuditTab(!showAuditTab)}
              className={`px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 border ${
                showAuditTab
                  ? 'bg-[#FFB703] text-[#0B132B] border-[#FFB703]'
                  : 'bg-slate-900 text-slate-200 border-slate-700'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>{t('recruitment.historyAuditBtn')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={loadApplications}
            className="p-2 rounded-xl bg-slate-900 border border-slate-700 text-slate-300"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <SolarKpiCard
          index={0}
          icon={Users}
          label={t('recruitment.totalAppsKpi')}
          value={String(stats.total ?? 0)}
          sub={`${stats.pendingReview ?? 0} ${t('recruitment.pendingReviewShort')} • ${stats.underReview ?? 0} ${t('recruitment.underReviewShort')}`}
          accentColor="#0B132B"
        />
        <SolarKpiCard
          index={1}
          icon={Calendar}
          label={t('recruitment.shortlistedInterviewKpi')}
          value={String((stats.shortlisted ?? 0) + (stats.interviewScheduled ?? 0) + (stats.interviewCompleted ?? 0))}
          sub={`${stats.interviewScheduled ?? 0} ${t('recruitment.interviewsScheduledShort')}`}
          accentColor="#FFB703"
        />
        <SolarKpiCard
          index={2}
          icon={ClipboardCheck}
          label={t('recruitment.recommendedKpi')}
          value={String(stats.recommended ?? 0)}
          sub={t('recruitment.awaitingOwnerApproval')}
          accentColor="#2563EB"
        />
        <SolarKpiCard
          index={3}
          icon={UserCheck}
          label={t('recruitment.approvedOnboardedKpi')}
          value={String(stats.approved ?? 0)}
          sub={`${stats.rejected ?? 0} ${t('recruitment.rejectedShort')} • ${stats.withdrawn ?? 0} ${t('recruitment.withdrawnShort')}`}
          accentColor="#10B981"
        />
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('recruitment.searchPlaceholder')}
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold"
        >
          <option value="all">{t('recruitment.allStatusesFilter')}</option>
          <option value="Pending Review">Pending Review</option>
          <option value="Under Review">Under Review</option>
          <option value="Shortlisted">Shortlisted</option>
          <option value="Interview Scheduled">Interview Scheduled</option>
          <option value="Interview Completed">Interview Completed</option>
          <option value="Recommended for Hiring">Recommended for Hiring</option>
          <option value="Approved">Approved</option>
          <option value="Rejected">Rejected</option>
          <option value="Withdrawn">Withdrawn</option>
        </select>
      </div>

      {/* Owner History Audit Drawer */}
      {isOwner && showAuditTab && (
        <div className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
          <h3 className="text-sm font-extrabold text-[#0B132B] dark:text-white flex items-center gap-2">
            <History className="w-4 h-4 text-[#FFB703]" />
            <span>{t('recruitment.auditHistoryTitle')}</span>
          </h3>
          <div className="space-y-2 max-h-60 overflow-y-auto text-xs">
            {(data?.auditLogs || []).map((log) => (
              <div key={log.logId} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 flex justify-between gap-2">
                <div>
                  <span className="font-mono text-[10px] font-black text-[#0B132B] dark:text-[#FFB703]">{log.action}</span>
                  <div className="text-slate-600 dark:text-slate-300">{log.notes}</div>
                </div>
                <span className="text-[10px] text-slate-400 whitespace-nowrap">
                  {log.createdAt ? new Date(log.createdAt).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Applications Grid */}
      {applications.length === 0 ? (
        <div className="p-8 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
          {t('recruitment.noApplicationsFound')}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {applications.map((app) => {
            const isFinal = ['Approved', 'Rejected', 'Withdrawn'].includes(app.status);
            return (
              <div
                key={app.applicationId}
                className="p-5 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm space-y-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-[10px] font-bold text-slate-400">{app.applicationId}</span>
                    <h3 className="text-base font-extrabold text-[#0B132B] dark:text-white">{app.fullName}</h3>
                    <p className="text-slate-500">
                      {app.district}, {app.state} - {app.pinCode}
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold ${
                      app.status === 'Approved'
                        ? 'bg-emerald-100 text-emerald-800'
                        : app.status === 'Rejected' || app.status === 'Withdrawn'
                          ? 'bg-rose-100 text-rose-700'
                          : app.status === 'Recommended for Hiring'
                            ? 'bg-blue-100 text-blue-800'
                            : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {app.status}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 text-[11px]">
                  <div>Mobile: <strong>{app.mobileNumber}</strong></div>
                  <div>Email: <strong className="truncate block">{app.email}</strong></div>
                  <div>Qualification: <strong>{app.educationalQualification}</strong></div>
                  <div>Solar Exp: <strong>{app.previousSolarExperience ? 'Yes' : 'No'}</strong></div>
                  <div className="col-span-2">Skills: <strong>{app.skills}</strong></div>
                  <div>Joining: <strong>{app.preferredJoiningDate}</strong></div>
                  <div>Manager: <strong>{app.assignedManagerName || t('recruitment.unassignedLabel')}</strong></div>
                </div>

                {app.recommendationSummary && (
                  <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-[11px]">
                    <strong>{t('recruitment.managerRecommendationLabel')}:</strong> {app.recommendationSummary}
                  </div>
                )}

                {app.approvedEmployeeId && (
                  <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4" />
                    <span>Onboarded Employee ID: {app.approvedEmployeeId} (Invitation Sent)</span>
                  </div>
                )}

                {/* Document Links */}
                {(app.hasResume || app.hasProfilePhoto) && (
                  <div className="flex flex-wrap gap-2">
                    {app.hasResume && (
                      <button
                        type="button"
                        onClick={() => handleDownloadAttachment(app.applicationId, 'resume', app.resumeFileName)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span>Resume</span>
                      </button>
                    )}
                    {app.hasProfilePhoto && (
                      <button
                        type="button"
                        onClick={() => handleDownloadAttachment(app.applicationId, 'photo', app.profilePhotoName)}
                        className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" />
                        <span>Photo</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Actions Footer */}
                {!isFinal && (
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                    {isOwner && managers.length > 0 && (
                      <div className="flex items-center gap-2">
                        <select
                          value={assignSelections[app.applicationId] ?? app.assignedManagerId ?? managers[0]?.employeeId ?? ''}
                          onChange={(e) =>
                            setAssignSelections({ ...assignSelections, [app.applicationId]: e.target.value })
                          }
                          className="flex-1 p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11px] font-bold"
                        >
                          {managers.map((m) => (
                            <option key={m.employeeId} value={m.employeeId}>
                              {m.fullName} ({m.employeeId})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            handleAssignManager(
                              app.applicationId,
                              assignSelections[app.applicationId] ?? app.assignedManagerId ?? managers[0]?.employeeId
                            )
                          }
                          className="px-3 py-2 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold text-[11px]"
                        >
                          {t('recruitment.assignManagerBtn')}
                        </button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setReviewApp(app);
                          setReviewForm({
                            status: app.status === 'Pending Review' ? 'Shortlisted' : app.status,
                            interviewDate: app.interviewDate || '',
                            interviewMode: app.interviewMode || 'In-Person',
                            interviewNotes: '',
                            recommendationSummary: app.recommendationSummary || ''
                          });
                        }}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 font-bold"
                      >
                        {t('recruitment.updateReviewBtn')}
                      </button>

                      {isOwner && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setOwnerModal({ app, decision: 'Rejected' });
                              setOwnerDecisionForm((prev) => ({ ...prev, notes: '' }));
                            }}
                            className="px-3 py-1.5 rounded-xl bg-rose-100 hover:bg-rose-200 text-rose-700 font-bold flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>{t('recruitment.rejectBtn')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setOwnerModal({ app, decision: 'Approved' });
                              setOwnerDecisionForm((prev) => ({
                                ...prev,
                                assignedManagerId: app.assignedManagerId || managers[0]?.employeeId || 'MGR-1001',
                                notes: ''
                              }));
                            }}
                            className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold flex items-center gap-1"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>{t('recruitment.approveOnboardBtn')}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Manager / Owner Interview & Shortlist Modal */}
      <AnimatePresence>
        {reviewApp && (
          <SolarModalShell maxWidth="max-w-md" onClose={() => setReviewApp(null)}>
            <form onSubmit={handleSubmitManagerReview} className="p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="font-extrabold text-[#0B132B] dark:text-white text-sm">
                  {t('recruitment.updateReviewBtn')} — {reviewApp.fullName}
                </h4>
                <button type="button" onClick={() => setReviewApp(null)}>✕</button>
              </div>
              <div>
                <label className="block font-bold mb-1">Stage</label>
                <select
                  value={reviewForm.status}
                  onChange={(e) => setReviewForm({ ...reviewForm, status: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  {MANAGER_STAGES.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={reviewForm.interviewDate}
                  onChange={(e) => setReviewForm({ ...reviewForm, interviewDate: e.target.value })}
                  placeholder="Interview Date/Time (opt)"
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
                <select
                  value={reviewForm.interviewMode}
                  onChange={(e) => setReviewForm({ ...reviewForm, interviewMode: e.target.value })}
                  className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                >
                  <option value="In-Person">In-Person</option>
                  <option value="Phone Call">Phone Call</option>
                  <option value="Video Call">Video Call</option>
                </select>
              </div>
              <textarea
                rows={2}
                value={reviewForm.interviewNotes}
                onChange={(e) => setReviewForm({ ...reviewForm, interviewNotes: e.target.value })}
                placeholder="Interview feedback & skill notes..."
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
              {reviewForm.status === 'Recommended for Hiring' && (
                <textarea
                  rows={2}
                  required
                  value={reviewForm.recommendationSummary}
                  onChange={(e) => setReviewForm({ ...reviewForm, recommendationSummary: e.target.value })}
                  placeholder="Recommendation summary for Owner *"
                  className="w-full p-2.5 rounded-xl bg-blue-50 dark:bg-slate-950 border border-blue-200"
                />
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setReviewApp(null)} className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold">
                  {t('cancel')}
                </button>
                <button type="submit" disabled={busy} className="px-4 py-1.5 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-extrabold">
                  {t('save')}
                </button>
              </div>
            </form>
          </SolarModalShell>
        )}
      </AnimatePresence>

      {/* Owner Final Hiring Decision Modal */}
      <AnimatePresence>
        {ownerModal && (
          <SolarModalShell maxWidth="max-w-md" onClose={() => setOwnerModal(null)}>
            <form onSubmit={handleOwnerDecisionSubmit} className="p-5 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h4 className="font-extrabold text-[#0B132B] dark:text-white text-sm">
                  {ownerModal.decision === 'Approved' ? t('recruitment.approveOnboardBtn') : t('recruitment.rejectBtn')} —{' '}
                  {ownerModal.app.fullName}
                </h4>
                <button type="button" onClick={() => setOwnerModal(null)}>✕</button>
              </div>
              {ownerModal.decision === 'Approved' && (
                <>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
                    Approving will create a pending Employee account, email an activation invite (candidate chooses their User ID & password), assign Manager, set 7-panel target & enroll into Salary Management.
                  </p>
                  <div>
                    <label className="block font-bold mb-1">Assign to Manager</label>
                    <select
                      value={ownerDecisionForm.assignedManagerId}
                      onChange={(e) => setOwnerDecisionForm({ ...ownerDecisionForm, assignedManagerId: e.target.value })}
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                    >
                      {managers.map((m) => (
                        <option key={m.employeeId} value={m.employeeId}>
                          {m.fullName} ({m.employeeId})
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
              <textarea
                rows={2}
                required={ownerModal.decision === 'Rejected'}
                value={ownerDecisionForm.notes}
                onChange={(e) => setOwnerDecisionForm({ ...ownerDecisionForm, notes: e.target.value })}
                placeholder={ownerModal.decision === 'Rejected' ? 'Mandatory rejection reason *' : 'Welcome / approval note (optional)'}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOwnerModal(null)} className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 font-bold">
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className={`px-4 py-1.5 rounded-xl text-white font-extrabold ${
                    ownerModal.decision === 'Approved' ? 'bg-emerald-600' : 'bg-rose-600'
                  }`}
                >
                  Confirm {ownerModal.decision}
                </button>
              </div>
            </form>
          </SolarModalShell>
        )}
      </AnimatePresence>
    </div>
  );
}
