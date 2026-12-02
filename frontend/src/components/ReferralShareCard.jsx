import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { 
  Gift, Copy, Check, MessageCircle, Share2, Sparkles, 
  Wallet, ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp,
  UserPlus, Clock, AlertCircle, ArrowRight, ShieldCheck, Phone, MapPin, Zap
} from 'lucide-react';
import api from '../utils/api.js';
import TurnstileWidget from './TurnstileWidget.jsx';
import { AnimatePresence } from 'framer-motion';
import { SolarKpiCard, SolarSuccessBadge } from './MotionPrimitives.jsx';

export function getTierInfo(approvedCount = 0) {
  if (approvedCount === 0) {
    return { tier: 1, reward: 1000, label: '1st Customer (₹1,000)' };
  } else if (approvedCount === 1) {
    return { tier: 2, reward: 1500, label: '2nd Customer (₹1,500)' };
  } else if (approvedCount === 2) {
    return { tier: 3, reward: 2000, label: '3rd Customer (₹2,000)' };
  } else {
    return { tier: approvedCount + 1, reward: 2500, label: `${approvedCount + 1}th+ Customer (₹2,500)` };
  }
}

export default function ReferralShareCard({ customer, lang: langProp, onReferralUpdated }) {
  const { t, i18n } = useTranslation();
  const activeLang = langProp || ((i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('ta') ? 'ta' : 'en');
  const [copied, setCopied] = useState(false);
  const [showWalletDetails, setShowWalletDetails] = useState(true);
  const [showReferForm, setShowReferForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState(null);
  const [submitError, setSubmitError] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileReset, setTurnstileReset] = useState(0);
  
  // Referrals list & stats
  const [referrals, setReferrals] = useState([]);
  const [stats, setStats] = useState({
    totalEarned: customer?.referralStats?.totalEarned ?? 0,
    pendingReward: customer?.referralStats?.pendingReward ?? 0,
    successfulCount: customer?.referralStats?.successfulCount ?? 0,
    inProgressCount: customer?.referralStats?.inProgressCount ?? 0,
    availableDiscount: customer?.referralDiscountAvailable ?? 0,
    nextTierReward: 1000
  });

  // Form inputs
  const [neighborName, setNeighborName] = useState('');
  const [neighborMobile, setNeighborMobile] = useState('');
  const [capacityKw, setCapacityKw] = useState('3');
  const [district, setDistrict] = useState(customer?.district || 'Thiruvallur');
  const [notes, setNotes] = useState('');

  const cleanId = (customer?.customerId || 'SOL1001').replace(/[^a-zA-Z0-9]/g, '');
  const referralCode = `MRS-${cleanId}`;
  const isTa = activeLang === 'ta';

  // Load live referrals from backend
  const loadReferrals = async () => {
    try {
      const res = await api.get('/referrals/my-referrals');
      if (res.data) {
        setReferrals(res.data.referrals || []);
        if (res.data.stats) {
          setStats(res.data.stats);
        }
      }
    } catch (err) {
      console.warn('Could not fetch referrals:', err.message);
    }
  };

  useEffect(() => {
    loadReferrals();
  }, [customer?.customerId]);

  const nextTier = getTierInfo(stats.successfulCount);

  const handleCopyCode = () => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(referralCode).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSubmitReferral = async (e) => {
    e.preventDefault();
    setSubmitError('');
    setSubmitSuccess(null);

    const cleanPhone = neighborMobile.replace(/\D/g, '').slice(-10);
    if (!neighborName.trim()) {
      setSubmitError(t('validation.enterNeighborName'));
      return;
    }
    if (cleanPhone.length !== 10) {
      setSubmitError(t('validation.invalidMobile'));
      return;
    }
    if (!turnstileToken) {
      setSubmitError(t('validation.turnstileWaiting'));
      return;
    }

    try {
      setSubmitting(true);
      const res = await api.post(
        '/referrals/submit',
        {
          referredName: neighborName.trim(),
          referredMobile: cleanPhone,
          systemCapacityKw: Number(capacityKw) || 3,
          district: district.trim() || 'Thiruvallur',
          notes: notes.trim(),
          turnstileToken
        },
        { headers: { 'x-turnstile-token': turnstileToken } }
      );

      setSubmitSuccess(res.data?.message || (isTa ? 'பரிந்துரை சமர்ப்பிக்கப்பட்டது! மேலாளர் மற்றும் உரிமையாளர் ஒப்புதலுக்கு அனுப்பப்பட்டுள்ளது.' : 'Referral submitted directly to Manager & Owner for confirmation!'));
      setNeighborName('');
      setNeighborMobile('');
      setNotes('');
      setShowReferForm(false);
      loadReferrals();
      if (onReferralUpdated) onReferralUpdated();
    } catch (err) {
      setSubmitError(err.response?.data?.error || err.response?.data?.message || (isTa ? 'பரிந்துரையை சமர்ப்பிக்க முடியவில்லை.' : 'Failed to submit referral.'));
    } finally {
      setTurnstileToken('');
      setTurnstileReset((prev) => prev + 1);
      setSubmitting(false);
    }
  };

  const handleShareWhatsApp = () => {
    const custName = customer?.fullName || 'Customer';
    const capacity = customer?.solarCapacity || 3;

    let text = '';
    if (isTa) {
      text = `☀️ *MRS SOLAR கூரை சோலார் பரிந்துரை* ☀️

வணக்கம்! நான் MRS Solar Associates மூலம் எனது வீட்டில் *${capacity} kW* கூரை சோலார் அமைத்துள்ளேன். இதன் மூலம் மத்திய அரசின் *PM சூர்யா கர் திட்டத்தின் கீழ் ₹78,000 வரை நேரடி மானியம்* மற்றும் மாதாந்திர மின் கட்டணத்தில் பெரும் சேமிப்பு கிடைக்கிறது.

முழு விபரங்கள், EMI மற்றும் சேமிப்பு கணக்கீட்டை பார்க்க எங்கள் பரிந்துரை தளத்திற்கு செல்லவும்:
🌐 புதிய வாடிக்கையாளர் தளம்: https://mrs-solar-yj6e.vercel.app/referral?ref=${referralCode}
📞 தொடர்பு எண்: +91 80724 54996

தொடர்பு கொள்ளும்போது எனது பரிந்துரைக் குறியீட்டைக் குறிப்பிடவும்:
👉 *${referralCode}* (${custName})`;
    } else {
      text = `☀️ *MRS SOLAR Rooftop Recommendation* ☀️

Hello! I have installed a *${capacity} kW* rooftop solar system with MRS Solar Associates. They helped me claim up to *₹78,000 Direct Central Subsidy* under PM Surya Ghar Muft Bijli Yojana with zero-downpayment bank financing and huge monthly electricity savings.

Check out what is required, calculate your monthly EMI and savings on our new referral website:
🌐 Referral Portal: https://mrs-solar-yj6e.vercel.app/referral?ref=${referralCode}
📞 Call / WhatsApp: +91 80724 54996

When contacting them, quote my referral code:
👉 *${referralCode}* (${custName})`;
    }

    const whatsappUrl = `https://api.whatsapp.com/send?text=${encodeURIComponent(text)}`;
    window.open(whatsappUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-[#13172e] to-slate-950 border border-purple-500/25 p-6 sm:p-8 shadow-2xl text-white">
      {/* Decorative ambient background glows */}
      <div className="absolute -top-12 -right-12 w-48 h-48 bg-purple-600/10 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute -bottom-12 -left-12 w-48 h-48 bg-pink-600/10 rounded-full blur-3xl pointer-events-none"></div>

      <div className="relative z-10 space-y-6">
        
        {/* Top Header Row with Icon, Title & Progressive Pricing Badges */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start space-x-4">
            {/* Glowing Pink/Purple Gift Icon Box */}
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-gradient-to-br from-pink-500 via-rose-500 to-purple-600 p-0.5 shadow-lg shadow-pink-500/25 shrink-0 flex items-center justify-center">
              <div className="w-full h-full rounded-[14px] bg-gradient-to-br from-pink-500 to-purple-600 flex items-center justify-center">
                <Gift className="w-7 h-7 sm:w-8 sm:h-8 text-white" />
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-xl sm:text-2xl font-black text-white tracking-tight leading-snug">
                  {isTa ? 'அக்கம்பக்கத்தினரை பரிந்துரைக்கவும் - EMI கழிவு' : 'Refer a Neighbor & Save on Solar EMI'}
                </h3>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  {isTa ? 'EMI கழிவு முறை' : 'Auto EMI Deduction'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 font-medium leading-relaxed mt-1.5 max-w-xl">
                {isTa
                  ? 'படிப்படியான வெகுமதி! 1-வது வாடிக்கையாளருக்கு ₹1,000, 2-வதுக்கு ₹1,500, 3-வதுக்கு ₹2,000, 4-வதுக்கு ₹2,500. மேலாளர் மற்றும் உரிமையாளர் உறுதிசெய்ததும் உங்கள் தற்போதைய மாத EMI-யில் கழித்து மீதமுள்ள தொகையை மட்டும் செலுத்தினால் போதும்!'
                  : 'Progressive rewards! 1st neighbor = ₹1,000 reward, 2nd = ₹1,500, 3rd = ₹2,000, 4th+ = ₹2,500. Approved directly by Manager & Owner — amount is deducted from your current EMI so you only pay the remaining amount!'}
              </p>
            </div>
          </div>

          <div className="self-start sm:self-auto shrink-0 flex items-center space-x-2">
            <span className="inline-flex items-center space-x-1.5 bg-gradient-to-r from-purple-900/80 to-pink-900/80 border border-purple-500/40 text-purple-200 text-xs font-black uppercase tracking-wider px-3.5 py-1.5 rounded-full shadow-inner">
              <Sparkles className="w-3.5 h-3.5 text-yellow-300" />
              <span>{isTa ? `அடுத்த வெகுமதி: ₹${nextTier.reward}` : `Next: ₹${nextTier.reward.toLocaleString('en-IN')}`}</span>
            </span>
          </div>
        </div>

        {/* PROGRESSIVE TIER ROADMAP VISUALIZER */}
        <div className="bg-slate-900/90 rounded-2xl p-4 border border-purple-500/20 shadow-inner space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-extrabold text-slate-300 flex items-center space-x-1.5">
              <Sparkles className="w-4 h-4 text-purple-400" />
              <span>{isTa ? 'படிப்படியான பரிந்துரை விலை திட்டம் (Progressive Tiers)' : 'Progressive Referral Reward Tiers'}</span>
            </span>
            <span className="text-[11px] text-purple-300 font-bold">
              {stats.successfulCount} {isTa ? 'வெற்றிகரமான பரிந்துரைகள்' : 'Confirmed Referrals'}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { tier: 1, count: '1st', reward: 1000, label: isTa ? 'முதல் வாடிக்கையாளர்' : '1st Customer', targetCount: 1 },
              { tier: 2, count: '2nd', reward: 1500, label: isTa ? '2-வது வாடிக்கையாளர்' : '2nd Customer', targetCount: 2 },
              { tier: 3, count: '3rd', reward: 2000, label: isTa ? '3-வது வாடிக்கையாளர்' : '3rd Customer', targetCount: 3 },
              { tier: 4, count: '4th+', reward: 2500, label: isTa ? '4-வது & அதற்கு மேல்' : '4th+ Each', targetCount: 4 }
            ].map((tItem) => {
              const isCompleted = stats.successfulCount >= tItem.targetCount;
              const isCurrent = (tItem.tier === 1 && stats.successfulCount === 0) ||
                                (tItem.tier === 2 && stats.successfulCount === 1) ||
                                (tItem.tier === 3 && stats.successfulCount === 2) ||
                                (tItem.tier === 4 && stats.successfulCount >= 3);

              return (
                <div 
                  key={tItem.tier}
                  className={`rounded-xl p-3 border transition-all relative overflow-hidden ${
                    isCurrent
                      ? 'bg-gradient-to-b from-purple-950/90 to-purple-900/60 border-purple-400 shadow-md shadow-purple-500/20 ring-1 ring-purple-400'
                      : isCompleted
                      ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                      : 'bg-slate-950/60 border-slate-800 text-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                      Tier {tItem.tier}
                    </span>
                    {isCompleted ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : isCurrent ? (
                      <span className="w-2 h-2 rounded-full bg-purple-400 animate-ping"></span>
                    ) : null}
                  </div>
                  <div className="mt-1">
                    <span className={`text-base sm:text-lg font-black block ${
                      isCurrent ? 'text-white' : isCompleted ? 'text-emerald-300' : 'text-slate-300'
                    }`}>
                      ₹{tItem.reward.toLocaleString('en-IN')}
                    </span>
                    <span className="text-[10px] font-medium text-slate-400 block truncate mt-0.5">
                      {tItem.label}
                    </span>
                  </div>
                  {isCurrent && (
                    <div className="mt-2 text-[9px] font-extrabold uppercase bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded text-center border border-purple-500/30">
                      {isTa ? 'அடுத்தது இதுவே!' : 'Next Reward'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* REFERRAL REWARDS WALLET CARD */}
        <div className="bg-slate-800/90 border border-purple-500/30 rounded-2xl p-4 sm:p-5 shadow-lg backdrop-blur-md">
          <div className="flex items-center justify-between pb-3 border-b border-slate-700/60">
            <div className="flex items-center space-x-2.5">
              <div className="w-9 h-9 rounded-xl bg-purple-500/20 text-purple-400 flex items-center justify-center">
                <Wallet className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-sm font-black text-white flex items-center space-x-1.5">
                  <span>{isTa ? 'பரிந்துரை வெகுமதி பணப்பை' : 'Referral Reward Wallet'}</span>
                  <span className="text-[10px] bg-emerald-500/20 text-emerald-300 font-bold px-2 py-0.5 rounded-full border border-emerald-500/30">
                    {isTa ? 'EMI கழிவு' : 'EMI DEDUCTION'}
                  </span>
                </h4>
                <p className="text-[11px] text-slate-400">
                  {isTa ? 'மேலாளர் மற்றும் உரிமையாளர் உறுதிசெய்ததும் தவணையில் தானாக கழிக்கப்படும்' : 'Directly deducted from current monthly EMI after Manager/Owner confirmation'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowWalletDetails(!showWalletDetails)}
              className="text-xs text-purple-300 hover:text-purple-200 font-bold flex items-center space-x-1 p-1"
            >
              <span className="hidden sm:inline">{showWalletDetails ? (isTa ? 'மறைக்க' : 'Hide') : (isTa ? 'காண்க' : 'View')}</span>
              {showWalletDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>

          {showWalletDetails && (
            <div className="pt-4 space-y-4">
              {/* Wallet Stats Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-slate-900/80 rounded-xl p-3 border border-slate-700/50">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">
                    {isTa ? 'மொத்த வருவாய்' : 'Total Earned'}
                  </span>
                  <span className="text-lg font-black text-emerald-400 block mt-0.5">
                    ₹{stats.totalEarned.toLocaleString('en-IN')}
                  </span>
                  <span className="text-[9px] text-slate-400 mt-1 block">
                    {stats.successfulCount} {isTa ? 'உறுதியானவை' : 'Confirmed'}
                  </span>
                </div>

                <div className="bg-slate-900/80 rounded-xl p-3 border border-slate-700/50">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">
                    {isTa ? 'ஒப்புதலில் உள்ளவை' : 'Pending Approval'}
                  </span>
                  <span className="text-lg font-black text-amber-400 block mt-0.5">
                    ₹{stats.pendingReward.toLocaleString('en-IN')}
                  </span>
                  <span className="text-[9px] text-slate-400 mt-1 block">
                    {stats.inProgressCount} {isTa ? 'மேலாளர் & உரிமையாளர்' : 'With Manager & Owner'}
                  </span>
                </div>

                <div className="bg-slate-900/80 rounded-xl p-3 border border-slate-700/50">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">
                    {isTa ? 'அடுத்த பரிந்துரை' : 'Next Reward'}
                  </span>
                  <span className="text-lg font-black text-purple-300 block mt-0.5">
                    ₹{nextTier.reward.toLocaleString('en-IN')}
                  </span>
                  <span className="text-[9px] text-slate-400 mt-1 block">
                    {nextTier.label}
                  </span>
                </div>

                <div className="bg-slate-900/80 rounded-xl p-3 border border-slate-700/50">
                  <span className="text-[10px] uppercase font-bold text-slate-400 block">
                    {isTa ? 'செலுத்தல் முறை' : 'Payout Mode'}
                  </span>
                  <span className="text-xs font-black text-cyan-300 block mt-1 uppercase">
                    {isTa ? 'EMI கழிவு' : 'EMI DEDUCTION'}
                  </span>
                  <span className="text-[9px] text-emerald-400 mt-0.5 block font-semibold">
                    {isTa ? 'மீதமுள்ள EMI மட்டும்' : 'Pay Remaining Only'}
                  </span>
                </div>
              </div>

              {/* ACTIVE DISCOUNT NOTIFICATION BANNER IF APPLIED */}
              {stats.availableDiscount > 0 && (
                <div className="p-3.5 rounded-xl bg-gradient-to-r from-emerald-950/80 via-teal-950/80 to-slate-900 border border-emerald-500/40 flex items-center justify-between gap-3 shadow-md">
                  <div className="flex items-center space-x-2.5">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                      <Sparkles className="w-4 h-4 text-emerald-300" />
                    </div>
                    <div>
                      <p className="text-xs font-extrabold text-emerald-300">
                        {isTa 
                          ? `🎉 ₹${stats.availableDiscount.toLocaleString('en-IN')} பரிந்துரை கழிவு உங்கள் தற்போதைய தவணையில் கழிக்கப்பட்டுள்ளது!`
                          : `🎉 ₹${stats.availableDiscount.toLocaleString('en-IN')} Referral Discount Active on your current monthly EMI!`}
                      </p>
                      <p className="text-[11px] text-slate-300 mt-0.5">
                        {isTa 
                          ? 'கீழே உள்ள UPI / QR கோடில் கழிவு போக மீதமுள்ள தொகை மட்டுமே காண்பிக்கப்படும்.' 
                          : 'You only pay the remaining balance for this EMI alone via UPI or QR code.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* ACTION: REFER A NEIGHBOR BUTTON */}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setShowReferForm(!showReferForm)}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white text-xs font-bold shadow-lg shadow-purple-600/30 transition-all flex items-center space-x-2"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{showReferForm ? (isTa ? 'படிவத்தை மூடு' : 'Close Form') : (isTa ? '➕ அக்கம்பக்கத்தினரை பரிந்துரைக்கவும் (நேரடி ஒப்புதல்)' : '➕ Refer a Neighbor Now (Direct to Manager & Owner)')}</span>
                </button>

                <span className="text-[11px] text-slate-400 hidden sm:inline">
                  {isTa ? 'மேலாளர் & உரிமையாளர் சரிபார்த்து உறுதி செய்வர்' : 'Verified & confirmed by Manager & Owner'}
                </span>
              </div>

              {/* INLINE REFERRAL FORM */}
              {showReferForm && (
                <form onSubmit={handleSubmitReferral} className="p-4 rounded-xl bg-slate-950/80 border border-purple-500/30 space-y-3.5 animate-fade-in">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                    <h5 className="text-xs font-bold text-white flex items-center space-x-1.5">
                      <UserPlus className="w-3.5 h-3.5 text-purple-400" />
                      <span>{isTa ? 'புதிய பரிந்துரை விவரங்கள்' : 'Neighbor / Friend Solar Referral Details'}</span>
                    </h5>
                    <span className="text-[10px] bg-purple-900/60 text-purple-200 px-2 py-0.5 rounded font-bold border border-purple-500/30">
                      {isTa ? `வெகுமதி: ₹${nextTier.reward}` : `Reward: ₹${nextTier.reward.toLocaleString('en-IN')}`}
                    </span>
                  </div>

                  {submitError && (
                    <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-500/40 text-rose-300 text-xs flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{submitError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                        {isTa ? 'நண்பர் / அக்கம்பக்கத்தினர் பெயர் *' : 'Neighbor Full Name *'}
                      </label>
                      <input
                        type="text"
                        required
                        value={neighborName}
                        onChange={(e) => setNeighborName(e.target.value)}
                        placeholder="e.g. Ramesh Kumar"
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-purple-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                        {isTa ? '10-இலக்க மொபைல் எண் *' : '10-Digit Mobile Number *'}
                      </label>
                      <div className="relative">
                        <span className="absolute left-3 top-2 text-xs text-slate-500 font-mono">+91</span>
                        <input
                          type="tel"
                          required
                          maxLength={10}
                          value={neighborMobile}
                          onChange={(e) => setNeighborMobile(e.target.value.replace(/\D/g, ''))}
                          placeholder="9876543210"
                          className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-11 pr-3 py-2 text-xs text-white font-mono placeholder-slate-500 outline-none focus:ring-2 focus:ring-purple-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                        {isTa ? 'சோலார் திறன்' : 'Proposed System Capacity'}
                      </label>
                      <select
                        value={capacityKw}
                        onChange={(e) => setCapacityKw(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white outline-none focus:ring-2 focus:ring-purple-500"
                      >
                        <option value="1">1 kW (₹30,000 Central Subsidy)</option>
                        <option value="2">2 kW (₹60,000 Central Subsidy)</option>
                        <option value="3">3 kW (₹78,000 Full Central Subsidy)</option>
                        <option value="5">5 kW (Commercial / Large Home)</option>
                        <option value="10">10 kW (Commercial Rooftop)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                        {isTa ? 'மாவட்டம் / பகுதி' : 'District / Town'}
                      </label>
                      <input
                        type="text"
                        value={district}
                        onChange={(e) => setDistrict(e.target.value)}
                        placeholder="Thiruvallur / Chennai / Kanchipuram"
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-purple-500"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                      {isTa ? 'கூடுதல் குறிப்பு (விரும்பினால்)' : 'Notes / Feasibility remarks (Optional)'}
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="e.g. Neighbor has RCC concrete terrace, interested in PM Surya Ghar"
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </div>

                  <div>
                    <TurnstileWidget
                      appearance="interaction-only"
                      theme="dark"
                      action="referral_submit"
                      compact
                      resetTrigger={turnstileReset}
                      onVerify={(tok) => setTurnstileToken(tok)}
                      onExpire={() => setTurnstileToken('')}
                      onError={(msg) => setSubmitError(msg || 'Security verification failed. Please retry.')}
                    />
                  </div>

                  <div className="flex items-center justify-end space-x-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowReferForm(false)}
                      className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold hover:bg-slate-700"
                    >
                      {isTa ? 'ரத்து' : 'Cancel'}
                    </button>
                    <button
                      type="submit"
                      disabled={submitting || !turnstileToken}
                      className="px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold shadow-md shadow-emerald-600/30 transition-all flex items-center space-x-1.5"
                    >
                      {submitting ? (
                        <span className="animate-pulse">{isTa ? 'அனுப்புகிறது...' : 'Submitting to Manager & Owner...'}</span>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>{isTa ? 'மேலாளர் & உரிமையாளருக்கு அனுப்பு' : 'Submit for Manager & Owner Confirmation'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}

              <AnimatePresence>
                {submitSuccess && (
                  <SolarSuccessBadge message={submitSuccess} />
                )}
              </AnimatePresence>

              {/* SUBMITTED REFERRALS STATUS LIST */}
              {referrals.length > 0 && (
                <div className="space-y-2 pt-1">
                  <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider block">
                    {isTa ? 'உங்கள் பரிந்துரைகள் மற்றும் நேரடி நிலை:' : 'Your Submitted Referrals & Status:'}
                  </span>
                  <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                    {referrals.map((ref) => {
                      const isApproved = ref.status === 'approved';
                      const isPending = ref.status === 'pending_approval';
                      return (
                        <div 
                          key={ref._id || ref.referralId}
                          className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div>
                            <div className="flex items-center space-x-2">
                              <span className="font-bold text-white text-xs">{ref.referredName}</span>
                              <span className="text-[10px] text-slate-400 font-mono">({ref.referredMobile})</span>
                              <span className="text-[10px] px-2 py-0.5 rounded bg-purple-900/40 text-purple-300 font-bold border border-purple-500/30">
                                {ref.systemCapacityKw || 3} kW
                              </span>
                            </div>
                            <p className="text-[10px] text-slate-400 mt-0.5">
                              {ref.district || 'Thiruvallur'} • Submitted {ref.createdAt ? new Date(ref.createdAt).toLocaleDateString() : 'Recently'}
                            </p>
                          </div>

                          <div className="flex items-center space-x-2 self-start sm:self-auto">
                            <span className="text-xs font-black text-white">
                              ₹{(ref.rewardAmount || 1000).toLocaleString('en-IN')}
                            </span>
                            {isApproved ? (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                <span>{isTa ? 'உறுதிசெய்யப்பட்டது (EMI கழிவு)' : 'Confirmed & Deducted'}</span>
                              </span>
                            ) : isPending ? (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                <Clock className="w-3 h-3 text-amber-400" />
                                <span>{isTa ? 'மேலாளர் & உரிமையாளர் ஒப்புதலில்' : 'Pending Manager/Owner Approval'}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30">
                                <AlertCircle className="w-3 h-3 text-rose-400" />
                                <span>{isTa ? 'நிராகரிக்கப்பட்டது' : 'Declined'}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            </div>
          )}
        </div>

        {/* Bottom Actions Row: Code Box & WhatsApp Share Button */}
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2">
          
          {/* YOUR CODE BOX */}
          <div className="sm:col-span-6 bg-slate-800/80 hover:bg-slate-800/95 border border-slate-700/70 rounded-2xl p-3.5 sm:p-4 flex items-center justify-between transition-all group shadow-inner">
            <div className="min-w-0 pr-2">
              <span className="text-[10px] sm:text-[11px] font-bold text-slate-400 uppercase tracking-wider block">
                {isTa ? 'உங்கள் பரிந்துரைக் குறியீடு' : 'YOUR REFERRAL CODE'}
              </span>
              <span className="text-lg sm:text-xl font-black text-purple-300 font-mono tracking-wider block truncate mt-0.5">
                {referralCode}
              </span>
            </div>

            <button
              type="button"
              onClick={handleCopyCode}
              className="p-2.5 rounded-xl bg-slate-700/50 hover:bg-purple-600 text-slate-300 hover:text-white transition-all shadow-sm shrink-0 flex items-center justify-center"
              title={isTa ? 'குறியீட்டை நகலெடு' : 'Copy Referral Code'}
              aria-label="Copy Referral Code"
            >
              {copied ? (
                <div className="flex items-center space-x-1 text-emerald-400 font-bold text-xs">
                  <Check className="w-4 h-4" />
                  <span className="hidden sm:inline">{isTa ? 'நகலெடுக்கப்பட்டது!' : 'Copied!'}</span>
                </div>
              ) : (
                <Copy className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* SHARE VIA WHATSAPP BUTTON */}
          <button
            type="button"
            onClick={handleShareWhatsApp}
            className="sm:col-span-6 bg-[#00a884] hover:bg-[#009272] active:bg-[#008064] text-white font-extrabold rounded-2xl p-3.5 sm:p-4 flex items-center justify-center space-x-2.5 text-xs sm:text-sm shadow-xl shadow-emerald-950/40 transition-all hover:scale-[1.01] active:scale-98"
          >
            <MessageCircle className="w-5 h-5 text-white fill-current shrink-0" />
            <span className="tracking-wide">
              {isTa ? 'வாட்ஸ்அப் மூலம் பகிரவும்' : 'Share via WhatsApp'}
            </span>
          </button>

        </div>

        {/* PREVIEW LINK TO NEW REFERRAL WEBSITE */}
        <div className="pt-1 flex items-center justify-between text-xs border-t border-slate-800/80">
          <span className="text-slate-400 text-[11px]">
            {isTa ? 'புதிய வாடிக்கையாளர் இணையதளத்தை பார்வையிட:' : 'Preview what your friends will see:'}
          </span>
          <a
            href={`/referral?ref=${referralCode}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-purple-300 hover:text-purple-200 underline font-bold flex items-center space-x-1"
          >
            <span>{isTa ? 'பரிந்துரை இணையதளம் திறக்க' : 'Open Referral Website'}</span>
            <Share2 className="w-3.5 h-3.5" />
          </a>
        </div>

      </div>
    </div>
  );
}
