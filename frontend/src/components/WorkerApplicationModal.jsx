import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  KeyRound,
  Search,
  Send,
  ShieldCheck,
  Sun,
  Upload,
  XCircle
} from 'lucide-react';
import api from '../utils/api.js';
import { SolarModalShell } from './MotionPrimitives.jsx';

export default function WorkerApplicationModal({
  isOpen,
  onClose,
  initialMode = 'apply',
  standalone = false
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState(initialMode); // 'apply' | 'status'
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [submittedReceipt, setSubmittedReceipt] = useState(null);

  const [form, setForm] = useState({
    fullName: '',
    mobileNumber: '',
    email: '',
    whatsappNumber: '',
    currentAddress: '',
    district: '',
    state: 'Tamil Nadu',
    pinCode: '',
    educationalQualification: '',
    previousWorkExperience: '',
    previousSolarExperience: 'No',
    skills: '',
    preferredJoiningDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
    additionalInformation: '',
    consentAccepted: false
  });
  const [photoFile, setPhotoFile] = useState(null);
  const [resumeFile, setResumeFile] = useState(null);

  // Status check + OTP state
  const [statusForm, setStatusForm] = useState({ applicationId: '', mobileNumber: '', otp: '' });
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpInfoMsg, setOtpInfoMsg] = useState('');
  const [verifiedToken, setVerifiedToken] = useState('');
  const [verifiedApp, setVerifiedApp] = useState(null);
  const [withdrawReason, setWithdrawReason] = useState('');
  const [withdrawDone, setWithdrawDone] = useState('');

  useEffect(() => {
    if (isOpen || standalone) {
      setMode(initialMode || 'apply');
      setError('');
    }
  }, [isOpen, initialMode, standalone]);

  const handleApplySubmit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const fd = new FormData();
      Object.entries(form).forEach(([k, v]) => {
        if (k === 'consentAccepted') {
          fd.append(k, v ? 'true' : 'false');
        } else if (v !== undefined && v !== null) {
          fd.append(k, String(v));
        }
      });
      if (photoFile) fd.append('profilePhoto', photoFile);
      if (resumeFile) fd.append('resume', resumeFile);

      const res = await api.post('/recruitment/apply', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setSubmittedReceipt(res.data);
      setStatusForm({
        applicationId: res.data.applicationId,
        mobileNumber: form.mobileNumber,
        otp: ''
      });
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.submitError'));
    } finally {
      setBusy(false);
    }
  };

  const handleRequestOtp = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setOtpInfoMsg('');
    try {
      const res = await api.post('/recruitment/status/request-otp', {
        applicationId: statusForm.applicationId.trim(),
        mobileNumber: statusForm.mobileNumber.trim()
      });
      setOtpRequested(true);
      setOtpInfoMsg(res.data?.message || t('recruitment.otpSentMsg'));
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.otpError'));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/recruitment/status/verify-otp', {
        applicationId: statusForm.applicationId.trim(),
        mobileNumber: statusForm.mobileNumber.trim(),
        otp: statusForm.otp.trim()
      });
      setVerifiedToken(res.data.applicationToken);
      setVerifiedApp(res.data.application);
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.verifyError'));
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    if (!verifiedApp?.applicationId || !verifiedToken) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post(
        '/recruitment/withdraw',
        {
          applicationId: verifiedApp.applicationId,
          reason: withdrawReason.trim() || 'Withdrawn by applicant'
        },
        { headers: { Authorization: `Bearer ${verifiedToken}` } }
      );
      setWithdrawDone(res.data?.message || t('recruitment.withdrawSuccess'));
      setVerifiedApp((prev) => (prev ? { ...prev, status: 'Withdrawn', canWithdraw: false } : prev));
    } catch (err) {
      setError(err.response?.data?.message || t('recruitment.withdrawError'));
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <div
      data-testid="worker-application-modal"
      className="p-5 sm:p-6 space-y-4 max-h-[88vh] overflow-y-auto text-xs text-slate-800 dark:text-slate-100"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-[#0B132B] text-[#FFB703]">
            <Sun className="w-3 h-3" />
            <span>MRS SOLAR • {t('recruitment.careersBadge')}</span>
          </span>
          <h2 className="text-lg font-black text-[#0B132B] dark:text-white mt-1.5">
            {mode === 'apply' ? t('recruitment.applyHeading') : t('recruitment.statusHeading')}
          </h2>
        </div>
        {!standalone && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-800 font-bold"
          >
            ✕
          </button>
        )}
      </div>

      {/* Switcher */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            setMode('apply');
            setError('');
          }}
          className={`flex-1 py-2 px-3 rounded-xl font-extrabold flex items-center justify-center gap-1.5 ${
            mode === 'apply'
              ? 'bg-[#0B132B] text-[#FFB703]'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          <Briefcase className="w-3.5 h-3.5" />
          <span>{t('recruitment.applyBtn')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('status');
            setError('');
          }}
          className={`flex-1 py-2 px-3 rounded-xl font-extrabold flex items-center justify-center gap-1.5 ${
            mode === 'status'
              ? 'bg-[#0B132B] text-[#FFB703]'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          <Search className="w-3.5 h-3.5" />
          <span>{t('recruitment.checkStatusBtn')}</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 flex items-center gap-2 font-semibold">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* TAB 1: WORKER APPLICATION FORM */}
      {mode === 'apply' && (
        submittedReceipt ? (
          <div
            data-testid="application-submitted-receipt"
            className="p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-3 text-center"
          >
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
            <h3 className="text-base font-black text-[#0B132B] dark:text-white">
              {t('recruitment.applicationSubmittedTitle')}
            </h3>
            <p className="text-slate-600 dark:text-slate-300">
              {t('recruitment.applicationIdNote')}{' '}
              <span className="font-mono font-black text-sm px-2.5 py-1 rounded-lg bg-[#0B132B] text-[#FFB703]">
                {submittedReceipt.applicationId}
              </span>
            </p>
            <p className="text-[11px] text-slate-500">
              {t('recruitment.initialStatusLabel')}: <strong>{submittedReceipt.status}</strong> •{' '}
              {t('recruitment.ackEmailDispatched')}
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setMode('status');
                  setError('');
                }}
                className="px-4 py-2 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold"
              >
                {t('recruitment.trackWithOtpBtn')}
              </button>
              {!standalone && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 font-bold"
                >
                  {t('close')}
                </button>
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleApplySubmit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">{t('recruitment.fullNameLabel')} *</label>
                <input
                  type="text"
                  required
                  value={form.fullName}
                  onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.mobileLabel')} *</label>
                <input
                  type="tel"
                  required
                  value={form.mobileNumber}
                  onChange={(e) => setForm({ ...form, mobileNumber: e.target.value })}
                  placeholder="9876543210"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.emailLabel')} *</label>
                <input
                  type="email"
                  required
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="name@example.com"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.whatsappLabel')}</label>
                <input
                  type="tel"
                  value={form.whatsappNumber}
                  onChange={(e) => setForm({ ...form, whatsappNumber: e.target.value })}
                  placeholder="Optional"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold mb-1">{t('recruitment.addressLabel')} *</label>
              <input
                type="text"
                required
                value={form.currentAddress}
                onChange={(e) => setForm({ ...form, currentAddress: e.target.value })}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-bold mb-1">{t('recruitment.districtLabel')} *</label>
                <input
                  type="text"
                  required
                  value={form.district}
                  onChange={(e) => setForm({ ...form, district: e.target.value })}
                  placeholder="Thiruvallur"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.stateLabel')} *</label>
                <input
                  type="text"
                  required
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.pinLabel')} *</label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={form.pinCode}
                  onChange={(e) => setForm({ ...form, pinCode: e.target.value })}
                  placeholder="602001"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">{t('recruitment.educationLabel')} *</label>
                <input
                  type="text"
                  required
                  value={form.educationalQualification}
                  onChange={(e) => setForm({ ...form, educationalQualification: e.target.value })}
                  placeholder="ITI Electrician / Diploma EEE / B.E."
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.joiningDateLabel')} *</label>
                <input
                  type="date"
                  required
                  value={form.preferredJoiningDate}
                  onChange={(e) => setForm({ ...form, preferredJoiningDate: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.solarExpLabel')} *</label>
                <select
                  value={form.previousSolarExperience}
                  onChange={(e) => setForm({ ...form, previousSolarExperience: e.target.value })}
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-bold"
                >
                  <option value="Yes">{t('recruitment.yesOption')}</option>
                  <option value="No">{t('recruitment.noOption')}</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">{t('recruitment.prevWorkExpLabel')}</label>
                <input
                  type="text"
                  value={form.previousWorkExperience}
                  onChange={(e) => setForm({ ...form, previousWorkExperience: e.target.value })}
                  placeholder="2 years rooftop wiring / Electrical works"
                  className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold mb-1">{t('recruitment.skillsLabel')} *</label>
              <input
                type="text"
                required
                value={form.skills}
                onChange={(e) => setForm({ ...form, skills: e.target.value })}
                placeholder="Solar panel mounting, DC/AC cabling, inverter commissioning, roof safety"
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1 flex items-center gap-1">
                  <Upload className="w-3.5 h-3.5 text-[#FFB703]" />
                  <span>{t('recruitment.photoUploadLabel')}</span>
                </label>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => setPhotoFile(e.target.files?.[0] || null)}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11px]"
                />
              </div>
              <div>
                <label className="block font-bold mb-1 flex items-center gap-1">
                  <Upload className="w-3.5 h-3.5 text-[#FFB703]" />
                  <span>{t('recruitment.resumeUploadLabel')}</span>
                </label>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx,application/pdf"
                  onChange={(e) => setResumeFile(e.target.files?.[0] || null)}
                  className="w-full p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-[11px]"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold mb-1">{t('recruitment.additionalInfoLabel')}</label>
              <textarea
                rows={2}
                value={form.additionalInformation}
                onChange={(e) => setForm({ ...form, additionalInformation: e.target.value })}
                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <label className="flex items-start gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.consentAccepted}
                onChange={(e) => setForm({ ...form, consentAccepted: e.target.checked })}
                className="mt-0.5"
              />
              <span className="text-[11px] text-slate-600 dark:text-slate-300">
                {t('recruitment.consentText')} *
              </span>
            </label>

            <button
              type="submit"
              disabled={busy}
              data-testid="submit-worker-application-btn"
              className="w-full py-3 rounded-xl bg-[#FFB703] hover:bg-amber-400 text-[#0B132B] font-black text-sm flex items-center justify-center gap-2 shadow-md disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              <span>{busy ? t('recruitment.submitting') : t('recruitment.submitApplicationBtn')}</span>
            </button>
          </form>
        )
      )}

      {/* TAB 2: APPLICANT OTP STATUS CHECK & WITHDRAW */}
      {mode === 'status' && (
        <div className="space-y-4">
          {!verifiedApp ? (
            <div className="space-y-3">
              <form onSubmit={handleRequestOtp} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold mb-1">{t('recruitment.applicationIdLabel')} *</label>
                    <input
                      type="text"
                      required
                      value={statusForm.applicationId}
                      onChange={(e) => setStatusForm({ ...statusForm, applicationId: e.target.value })}
                      placeholder="APP-2026-1001-XXXX"
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-bold mb-1">{t('recruitment.mobileLabel')} *</label>
                    <input
                      type="tel"
                      required
                      value={statusForm.mobileNumber}
                      onChange={(e) => setStatusForm({ ...statusForm, mobileNumber: e.target.value })}
                      placeholder="9876543210"
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-semibold"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 rounded-xl bg-[#0B132B] text-[#FFB703] font-extrabold flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{t('recruitment.sendOtpBtn')}</span>
                </button>
              </form>

              {otpInfoMsg && (
                <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-semibold">
                  {otpInfoMsg}
                </div>
              )}

              {otpRequested && (
                <form onSubmit={handleVerifyOtp} className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <label className="block font-bold mb-1">{t('recruitment.enterOtpLabel')} *</label>
                    <input
                      type="text"
                      required
                      maxLength={6}
                      value={statusForm.otp}
                      onChange={(e) => setStatusForm({ ...statusForm, otp: e.target.value })}
                      placeholder="6-digit OTP"
                      className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 font-mono font-bold text-center tracking-widest"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-[#FFB703] text-[#0B132B] font-black"
                  >
                    {t('recruitment.verifyOtpBtn')}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-[#0B132B] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-[11px] text-[#FFB703] font-bold">{verifiedApp.applicationId}</span>
                  <h3 className="text-base font-black">{verifiedApp.fullName}</h3>
                  <p className="text-[11px] text-slate-300">
                    {verifiedApp.district}, {verifiedApp.state}
                  </p>
                </div>
                <span className="px-3 py-1 rounded-full bg-[#FFB703] text-[#0B132B] font-black text-xs self-start">
                  {verifiedApp.status}
                </span>
              </div>

              {verifiedApp.interviewDate && (
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs">
                  <strong>{t('recruitment.interviewDetailsLabel')}:</strong> {verifiedApp.interviewDate}{' '}
                  ({verifiedApp.interviewMode || 'In-Person'})
                </div>
              )}

              {verifiedApp.approvedEmployeeId && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200 font-bold flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    Approved! Employee ID: {verifiedApp.approvedEmployeeId}. Check your email for the activation invitation link.
                  </span>
                </div>
              )}

              <div className="space-y-2">
                <h4 className="font-extrabold flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  <ClipboardList className="w-4 h-4 text-[#FFB703]" />
                  <span>{t('recruitment.timelineHeading')}</span>
                </h4>
                {(verifiedApp.statusHistory || []).map((st, idx) => (
                  <div key={idx} className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 flex justify-between gap-2">
                    <div>
                      <div className="font-bold">{st.stageLabel || st.status}</div>
                      {st.notes && <div className="text-[11px] text-slate-500">{st.notes}</div>}
                    </div>
                    <span className="text-[10px] text-slate-400 whitespace-nowrap">
                      {st.timestamp ? new Date(st.timestamp).toLocaleDateString() : ''}
                    </span>
                  </div>
                ))}
              </div>

              {withdrawDone && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold">
                  {withdrawDone}
                </div>
              )}

              {verifiedApp.canWithdraw && (
                <div className="p-4 rounded-2xl bg-rose-50/70 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900 space-y-2">
                  <h4 className="font-extrabold text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                    <XCircle className="w-4 h-4" />
                    <span>{t('recruitment.withdrawTitle')}</span>
                  </h4>
                  <input
                    type="text"
                    value={withdrawReason}
                    onChange={(e) => setWithdrawReason(e.target.value)}
                    placeholder={t('recruitment.withdrawReasonPlaceholder')}
                    className="w-full p-2 rounded-xl bg-white dark:bg-slate-950 border border-rose-200 dark:border-rose-800"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleWithdraw}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold"
                  >
                    {t('recruitment.withdrawConfirmBtn')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (standalone) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 py-8 px-4 flex justify-center items-start">
        <div className="w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl">
          {content}
        </div>
      </div>
    );
  }

  return (
    <SolarModalShell
      isOpen={Boolean(isOpen)}
      onClose={onClose}
      panelClassName="w-full max-w-2xl bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-auto"
    >
      {content}
    </SolarModalShell>
  );
}
