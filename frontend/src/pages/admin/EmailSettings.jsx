import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../../utils/api.js';
import { translations, getLanguage } from '../../utils/translations.js';
import { 
  Mail, CheckCircle, AlertTriangle, Send, ShieldCheck, 
  ExternalLink, Copy, Check, RefreshCw, Zap, Server, CreditCard
} from 'lucide-react';

export default function EmailSettings() {
  const [lang, setLang] = useState(getLanguage);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    const handleLangChange = () => setLang(getLanguage());
    window.addEventListener('language-change', handleLangChange);
    return () => window.removeEventListener('language-change', handleLangChange);
  }, []);

  const t = translations[lang] || translations.en;
  const isTa = lang === 'ta';
  
  const [config, setConfig] = useState({
    selectedProvider: 'auto',
    availableProviders: ['auto', 'resend', 'gmail', 'relay', 'brevo'],
    fallbackEnabled: true,
    activeMethod: 'Direct Gmail SMTP',
    relayUrl: '',
    brevoApiKeyMasked: '',
    resendApiKeyMasked: '',
    resendFromEmail: 'MRS Associates Solar <onboarding@resend.dev>',
    resendWebhookSecretConfigured: false,
    senderEmail: 'mrsassociates19@gmail.com',
    isRender: false
  });

  const [formData, setFormData] = useState({
    provider: 'auto',
    fallbackEnabled: true,
    relayUrl: '',
    brevoApiKey: '',
    resendApiKey: '',
    resendFromEmail: 'MRS Associates Solar <onboarding@resend.dev>',
    senderEmail: 'mrsassociates19@gmail.com'
  });

  const [emailLogs, setEmailLogs] = useState([]);
  const [logSummary, setLogSummary] = useState({ total: 0, sent: 0, delivered: 0, failed: 0, bounced: 0, delayed: 0, fallbackUsed: 0 });
  const [logsLoading, setLogsLoading] = useState(false);
  const [retryingLogId, setRetryingLogId] = useState('');
  const [logFilterStatus, setLogFilterStatus] = useState('all');

  const [testEmail, setTestEmail] = useState('rsanthoshkumar376@gmail.com');
  const [testResult, setTestResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState('');

  const fetchEmailLogs = async () => {
    try {
      setLogsLoading(true);
      const res = await api.get('/admin/email-logs');
      setEmailLogs(res.data?.logs || []);
      if (res.data?.summary) setLogSummary(res.data.summary);
    } catch (err) {
      console.error('Failed to load email delivery logs:', err);
    } finally {
      setLogsLoading(false);
    }
  };

  const fetchConfig = async () => {
    try {
      setLoading(true);
      const res = await api.get('/admin/email-settings');
      setConfig(res.data);
      setFormData(prev => ({
        ...prev,
        provider: res.data.selectedProvider || 'auto',
        fallbackEnabled: res.data.fallbackEnabled !== false,
        relayUrl: res.data.relayUrl || '',
        resendFromEmail: res.data.resendFromEmail || 'MRS Associates Solar <onboarding@resend.dev>',
        senderEmail: res.data.senderEmail || 'mrsassociates19@gmail.com',
        brevoApiKey: '',
        resendApiKey: ''
      }));
    } catch (err) {
      console.error('Failed to load email config:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchConfig();
    fetchEmailLogs();
  }, []);

  const handleRetryLog = async (logId) => {
    try {
      setRetryingLogId(logId);
      const res = await api.post(`/admin/email-logs/${encodeURIComponent(logId)}/retry`);
      setSaveSuccess(res.data?.message || `Email ${logId} retried successfully!`);
      await fetchEmailLogs();
      setTimeout(() => setSaveSuccess(''), 5000);
    } catch (err) {
      alert(err.response?.data?.message || 'Retry failed');
    } finally {
      setRetryingLogId('');
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setSaveSuccess('');
    try {
      const res = await api.post('/admin/email-settings', formData);
      setSaveSuccess(res.data.message || 'Settings successfully saved!');
      fetchConfig();
      setTimeout(() => setSaveSuccess(''), 5000);
    } catch (err) {
      console.error(err);
      alert(err.response?.data?.message || 'Failed to save email settings');
    } finally {
      setSaving(false);
    }
  };

  const handleTestEmail = async () => {
    if (!testEmail || !testEmail.includes('@') || !testEmail.includes('.')) {
      alert('Please enter a valid email address for testing.');
      return;
    }

    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.post('/admin/email-settings/test', { targetEmail: testEmail });
      setTestResult({
        success: true,
        message: res.data.message,
        method: res.data.diagnostic?.method,
        duration: res.data.diagnostic?.durationMs
      });
    } catch (err) {
      console.error(err);
      setTestResult({
        success: false,
        message: err.response?.data?.message || err.message || 'Test delivery failed',
        method: err.response?.data?.diagnostic?.method,
        duration: err.response?.data?.diagnostic?.durationMs
      });
    } finally {
      setTesting(false);
    }
  };

  const scriptSnippet = [
    'function doPost(e) {',
    '  try {',
    '    var data = JSON.parse(e.postData.contents);',
    '    GmailApp.sendEmail(data.to, data.subject, "MRS SOLAR Official Receipt", {',
    '      htmlBody: data.html,',
    '      name: "MRS Associates Solar"',
    '    });',
    '    return ContentService.createTextOutput(JSON.stringify({',
    '      success: true,',
    '      message: "Delivered via Gmail Cloud"',
    '    })).setMimeType(ContentService.MimeType.JSON);',
    '  } catch (err) {',
    '    return ContentService.createTextOutput(JSON.stringify({',
    '      success: false,',
    '      error: err.toString()',
    '    })).setMimeType(ContentService.MimeType.JSON);',
    '  }',
    '}'
  ].join('\n');

  const copyScript = () => {
    navigator.clipboard.writeText(scriptSnippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 3000);
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-96">
        <div className="w-10 h-10 border-4 border-teal-600 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  const isCloudSafe =
    config.activeMethod.includes('HTTPS') ||
    config.activeMethod.includes('Relay') ||
    config.activeMethod.includes('Brevo') ||
    config.activeMethod.includes('Resend');

  return (
    <div className="space-y-8 max-w-5xl mx-auto pb-16">
      
      {/* HEADER */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold text-slate-900 dark:text-white flex items-center space-x-3">
            <Mail className="w-8 h-8 text-teal-600" />
            <span>{isTa ? 'மின்னஞ்சல் அனுப்புதல் & ரசீது அமைப்புகள்' : 'Email Delivery & Receipt Settings'}</span>
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            {isTa ? 'கட்டண ரசீதுகள், தவணை நினைவூட்டல் மின்னஞ்சல்கள் மற்றும் கிளவுட் மெயில் அமைப்புகளை நிர்வகிக்கவும்.' : 'Configure automated payment bill receipts, due-date reminder emails, and cloud mail transport.'}
          </p>
        </div>

        <button
          onClick={fetchConfig}
          className="inline-flex items-center space-x-2 px-3 py-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-xl hover:bg-slate-200 text-xs font-semibold self-start md:self-auto transition"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{isTa ? 'புதுப்பிக்க' : 'Refresh Status'}</span>
        </button>
      </div>

      {/* ACTIVE STATUS CARD */}
      <div className="bg-white dark:bg-slate-950 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">Current Active Delivery Channel</span>
            <div className="flex items-center space-x-3 mt-1.5">
              <div className={'p-2 rounded-xl ' + (isCloudSafe ? 'bg-teal-50 dark:bg-teal-950/50 text-teal-600' : 'bg-amber-50 dark:bg-amber-950/50 text-amber-600')}>
                <Server className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <span>{config.activeMethod}</span>
                  {isCloudSafe ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400">
                      <CheckCircle className="w-3 h-3 mr-1" /> Cloud Ready (HTTPS Port 443)
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400">
                      <AlertTriangle className="w-3 h-3 mr-1" /> Direct SMTP (Port 465/587)
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Sender Account: <strong className="text-slate-700 dark:text-slate-300">{config.senderEmail}</strong>
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* CLOUD HOST WARNING IF RENDER & NO HTTPS RELAY */}
        {config.isRender && !isCloudSafe && (
          <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 flex items-start space-x-3 text-amber-800 dark:text-amber-300 text-xs leading-relaxed">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold mb-1">Render Cloud Free Instances Block Outbound SMTP (Port 465 &amp; 587)</p>
              <p>
                Render's cloud firewall prevents outgoing connections on standard mail ports to eliminate spam abuse. 
                Follow the <strong>2-minute Google Apps Script setup below</strong> to enable instant HTTPS delivery over port 443.
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        
        {/* CONFIGURATION FORM */}
        <div className="bg-white dark:bg-slate-950 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
          <div className="border-b border-slate-100 dark:border-slate-850 pb-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center space-x-2">
              <Zap className="w-5 h-5 text-teal-600" />
              <span>Configure Delivery Channels</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Saved directly to the database. Applies instantly to production without restarting Render.
            </p>
          </div>

          <form onSubmit={handleSave} className="space-y-4">
            {saveSuccess && (
              <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 rounded-xl text-xs font-semibold flex items-center space-x-2">
                <CheckCircle className="w-4 h-4 shrink-0" />
                <span>{saveSuccess}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                Active Primary Email Provider
              </label>
              <select
                value={formData.provider}
                onChange={(e) => setFormData({ ...formData, provider: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-2.5 px-3 outline-none focus:border-teal-500 text-xs font-bold text-slate-800 dark:text-white"
              >
                <option value="auto">Auto (Smart Cloud Priority + Gmail Fallback)</option>
                <option value="resend">Resend HTTPS API (Primary) + Gmail Fallback</option>
                <option value="gmail">Gmail Integration (SMTP / Relay Primary)</option>
                <option value="relay">Google Apps Script HTTPS Relay</option>
                <option value="brevo">Brevo HTTPS API</option>
              </select>
              <label className="mt-2 inline-flex items-center space-x-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formData.fallbackEnabled !== false}
                  onChange={(e) => setFormData({ ...formData, fallbackEnabled: e.target.checked })}
                  className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                />
                <span>Preserve Gmail integration as automatic fallback if primary provider fails</span>
              </label>
            </div>

            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  Resend Cloud Email API
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${config.resendWebhookSecretConfigured ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400' : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400'}`}>
                  {config.resendWebhookSecretConfigured ? 'Webhook Verified (Svix)' : 'Webhook Secret Optional'}
                </span>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  Resend API Key <span className="font-normal text-slate-400">(stored backend-only)</span>
                </label>
                <input
                  type="password"
                  value={formData.resendApiKey}
                  onChange={(e) => setFormData({ ...formData, resendApiKey: e.target.value })}
                  placeholder={config.resendApiKeyMasked || 're_...'}
                  className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl py-2 px-3 outline-none focus:border-teal-500 text-xs font-mono text-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  Resend Sender (&quot;From&quot;) Address
                </label>
                <input
                  type="text"
                  value={formData.resendFromEmail}
                  onChange={(e) => setFormData({ ...formData, resendFromEmail: e.target.value })}
                  placeholder="MRS SOLAR <onboarding@resend.dev>"
                  className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl py-2 px-3 outline-none focus:border-teal-500 text-xs font-mono text-slate-800 dark:text-white"
                />
              </div>
              <p className="text-[10px] text-slate-400 font-mono truncate">
                Webhook Endpoint: {typeof window !== 'undefined' ? `${window.location.origin}/api/webhooks/resend` : '/api/webhooks/resend'}
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                Google Apps Script Web App URL <span className="text-teal-600">(Gmail Fallback • Free)</span>
              </label>
              <input
                type="url"
                value={formData.relayUrl}
                onChange={(e) => setFormData({ ...formData, relayUrl: e.target.value })}
                placeholder="https://script.google.com/macros/s/AKfy.../exec"
                className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-2.5 px-3 outline-none focus:border-teal-500 text-xs font-mono text-slate-800 dark:text-white"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Delivers emails directly from <strong>{formData.senderEmail}</strong> over HTTPS (Port 443).
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                Brevo (Sendinblue) API Key <span className="text-slate-400 font-normal">(Alternative • Free 300/day)</span>
              </label>
              <input
                type="text"
                value={formData.brevoApiKey}
                onChange={(e) => setFormData({ ...formData, brevoApiKey: e.target.value })}
                placeholder={config.brevoApiKeyMasked || 'xkeysib-...'}
                className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-2.5 px-3 outline-none focus:border-teal-500 text-xs font-mono text-slate-800 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                Sender Email Address
              </label>
              <input
                type="email"
                value={formData.senderEmail}
                onChange={(e) => setFormData({ ...formData, senderEmail: e.target.value })}
                className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-2.5 px-3 outline-none focus:border-teal-500 text-xs font-medium text-slate-800 dark:text-white"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs uppercase tracking-wider shadow-lg shadow-teal-600/20 transition disabled:opacity-50 flex items-center justify-center space-x-2 cursor-pointer"
            >
              {saving ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Applying Settings...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Save Email Configuration</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* LIVE TESTER */}
        <div className="bg-white dark:bg-slate-950 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="border-b border-slate-100 dark:border-slate-850 pb-4">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center space-x-2">
                <Send className="w-5 h-5 text-teal-600" />
                <span>Live Delivery Test</span>
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Trigger an actual payment receipt email from the current server to verify arrival.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                Recipient Email
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                  placeholder="customer@gmail.com"
                  className="flex-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl py-2.5 px-3 outline-none focus:border-teal-500 text-xs font-medium text-slate-800 dark:text-white"
                />
                <button
                  onClick={handleTestEmail}
                  disabled={testing}
                  className="px-4 py-2.5 bg-slate-900 dark:bg-white dark:text-slate-900 text-white rounded-xl text-xs font-bold hover:bg-slate-800 transition disabled:opacity-50 flex items-center space-x-2 cursor-pointer"
                >
                  {testing ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{testing ? 'Sending...' : 'Send Test'}</span>
                </button>
              </div>
            </div>

            {/* TEST RESULT BOX */}
            {testResult && (
              <div className={'p-4 rounded-2xl text-xs space-y-2 ' + (
                testResult.success 
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/40 text-emerald-800 dark:text-emerald-300' 
                  : 'bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 text-rose-800 dark:text-rose-300'
              )}>
                <div className="flex items-center space-x-2 font-bold">
                  {testResult.success ? (
                    <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                  )}
                  <span>{testResult.success ? 'Delivery Succeeded!' : 'Delivery Attempt Failed'}</span>
                </div>
                <p className="leading-relaxed">{testResult.message}</p>
                {testResult.duration && (
                  <p className="text-[11px] opacity-75 font-mono">
                    Latency: {testResult.duration}ms • Method: {testResult.method || config.activeMethod}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="bg-slate-50 dark:bg-slate-900/60 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 text-xs text-slate-500 space-y-1.5">
            <p className="font-bold text-slate-700 dark:text-slate-300">What gets sent?</p>
            <p>An official MRS Associates solar payment receipt bill complete with logo, EMI table, and receipt badge.</p>
          </div>
        </div>

      </div>

      {/* 2-MINUTE SETUP GUIDE FOR GOOGLE APPS SCRIPT */}
      <div className="bg-white dark:bg-slate-950 p-6 md:p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-850 pb-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center space-x-2">
              <span>⚡ 2-Minute Google Apps Script HTTPS Relay Setup</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Enables 100% cloud email delivery on Render Free tier natively from mrsassociates19@gmail.com with zero cost.
            </p>
          </div>
          <a
            href="https://script.google.com"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center space-x-1.5 text-xs text-teal-600 font-bold hover:underline self-start sm:self-auto"
          >
            <span>Open script.google.com</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">1</span>
            <p className="font-bold text-slate-800 dark:text-white">Open Google Script</p>
            <p className="text-slate-500">Log in to <strong>mrsassociates19@gmail.com</strong> at script.google.com and click <strong>New project</strong>.</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">2</span>
            <p className="font-bold text-slate-800 dark:text-white">Paste Code</p>
            <p className="text-slate-500">Delete existing code in <code>Code.gs</code>, paste the snippet below, and save (Ctrl+S).</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">3</span>
            <p className="font-bold text-slate-800 dark:text-white">Deploy as Web App</p>
            <p className="text-slate-500">Click <strong>Deploy &gt; New deployment &gt; Web app</strong>. Set Access to: <strong>Anyone</strong>.</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">4</span>
            <p className="font-bold text-slate-800 dark:text-white">Paste URL Above</p>
            <p className="text-slate-500">Authorize once, copy the Web App URL (ends in <code>/exec</code>), and save it above!</p>
          </div>
        </div>

        {/* CODE BLOCK */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700 dark:text-slate-300">Code.gs (Apps Script):</span>
            <button
              onClick={copyScript}
              className="inline-flex items-center space-x-1 px-3 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-semibold transition cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied!' : 'Copy Code'}</span>
            </button>
          </div>

          <pre className="p-4 rounded-2xl bg-slate-900 text-slate-100 font-mono text-xs overflow-x-auto border border-slate-800">
            {scriptSnippet}
          </pre>
        </div>
      </div>

      {/* 1-MINUTE BREVO API SETUP GUIDE (RECOMMENDED ALTERNATIVE) */}
      <div className="bg-white dark:bg-slate-950 p-6 md:p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-850 pb-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center space-x-2">
              <span>🚀 1-Minute Brevo (Sendinblue) API Setup (Recommended • 100% Reliable)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Brevo is 100% free (300 emails/day forever), operates on HTTPS (Port 443), and never gets blocked.
            </p>
          </div>
          <a
            href="https://app.brevo.com"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center space-x-1.5 text-xs text-teal-600 font-bold hover:underline self-start sm:self-auto"
          >
            <span>Open app.brevo.com</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">1</span>
            <p className="font-bold text-slate-800 dark:text-white">Create Free Account</p>
            <p className="text-slate-500">Go to <strong>brevo.com</strong> and create a free account (no credit card needed).</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">2</span>
            <p className="font-bold text-slate-800 dark:text-white">Generate API Key</p>
            <p className="text-slate-500">Go to <strong>SMTP &amp; API</strong> ➜ <strong>API Keys</strong> ➜ Click <strong>Generate a new API key</strong> and copy it.</p>
          </div>

          <div className="bg-slate-50 dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 space-y-1">
            <span className="w-6 h-6 rounded-full bg-teal-600 text-white font-bold flex items-center justify-center text-xs mb-2">3</span>
            <p className="font-bold text-slate-800 dark:text-white">Paste Above &amp; Save</p>
            <p className="text-slate-500">Paste the key (starts with <code>xkeysib-...</code>) into the Brevo field above and click <strong>Save</strong>!</p>
          </div>
        </div>
      </div>

      {/* DELIVERY STATUS & FAILURE LOGS */}
      <div className="bg-white dark:bg-slate-950 p-6 md:p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-850 pb-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white flex items-center space-x-2">
              <ShieldCheck className="w-5 h-5 text-teal-600" />
              <span>Email Delivery Status &amp; Failure Logs</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Real-time dispatch audit across Resend &amp; Gmail fallback with duplicate-safe retries and Svix webhook tracking.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={logFilterStatus}
              onChange={(e) => setLogFilterStatus(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              <option value="all">All Statuses ({logSummary.total})</option>
              <option value="sent">Sent ({logSummary.sent})</option>
              <option value="delivered">Delivered ({logSummary.delivered})</option>
              <option value="failed">Failed ({logSummary.failed})</option>
              <option value="bounced">Bounced/Complained ({logSummary.bounced})</option>
              <option value="delayed">Delayed ({logSummary.delayed})</option>
            </select>
            <button
              type="button"
              onClick={fetchEmailLogs}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-200 transition"
            >
              <RefreshCw className={`w-4 h-4 ${logsLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800">
            <span className="text-slate-400 font-bold uppercase text-[10px]">Total Emails</span>
            <p className="text-lg font-black text-slate-900 dark:text-white">{logSummary.total}</p>
          </div>
          <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900/50">
            <span className="text-emerald-600 dark:text-emerald-400 font-bold uppercase text-[10px]">Sent / Delivered</span>
            <p className="text-lg font-black text-emerald-700 dark:text-emerald-300">{logSummary.sent + logSummary.delivered}</p>
          </div>
          <div className="p-3 rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-900/50">
            <span className="text-rose-600 dark:text-rose-400 font-bold uppercase text-[10px]">Failed / Bounced</span>
            <p className="text-lg font-black text-rose-700 dark:text-rose-300">{logSummary.failed + logSummary.bounced}</p>
          </div>
          <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/50">
            <span className="text-amber-600 dark:text-amber-400 font-bold uppercase text-[10px]">Delayed</span>
            <p className="text-lg font-black text-amber-700 dark:text-amber-300">{logSummary.delayed}</p>
          </div>
          <div className="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-900/50">
            <span className="text-indigo-600 dark:text-indigo-400 font-bold uppercase text-[10px]">Fallback Used</span>
            <p className="text-lg font-black text-indigo-700 dark:text-indigo-300">{logSummary.fallbackUsed}</p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 text-slate-500 uppercase font-bold text-[10px]">
              <tr>
                <th className="py-2.5 px-3">Recipient</th>
                <th className="py-2.5 px-3">Template</th>
                <th className="py-2.5 px-3">Provider</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Details / Error</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {emailLogs
                .filter((l) => logFilterStatus === 'all' || String(l.deliveryStatus || '').toLowerCase() === logFilterStatus)
                .slice(0, 25)
                .map((log) => {
                  const status = String(log.deliveryStatus || 'sent').toLowerCase();
                  const canRetry = ['failed', 'bounced', 'delayed'].includes(status);
                  return (
                    <tr key={log._id || log.logId} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="py-2.5 px-3">
                        <p className="font-bold text-slate-800 dark:text-white">{log.recipientName || 'Recipient'}</p>
                        <p className="font-mono text-[11px] text-teal-600 dark:text-teal-400">{log.recipientEmail}</p>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px]">
                          {log.templateType || 'EMAIL'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="font-semibold text-slate-700 dark:text-slate-200">{log.method || log.providerUsed || 'SMTP'}</p>
                        <p className="text-[10px] text-slate-400">
                          {log.attemptCount || 1} attempt{(log.attemptCount || 1) > 1 ? 's' : ''}
                          {log.fallbackUsed ? ' • Fallback' : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          status === 'delivered' || status === 'sent'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                            : status === 'delayed'
                              ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                        }`}>
                          {status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 max-w-xs truncate text-slate-500">
                        {log.failureReason || log.error || (log.providerMessageId ? `ID: ${log.providerMessageId}` : 'OK')}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {canRetry && log.logId ? (
                          <button
                            type="button"
                            onClick={() => handleRetryLog(log.logId)}
                            disabled={retryingLogId === log.logId}
                            className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-[10px] disabled:opacity-50"
                          >
                            {retryingLogId === log.logId ? 'Retrying...' : 'Retry Safe'}
                          </button>
                        ) : (
                          <span className="text-[10px] text-slate-400">
                            {log.sentAt ? new Date(log.sentAt).toLocaleTimeString('en-IN') : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              {emailLogs.length === 0 && (
                <tr>
                  <td colSpan={6} className="text-center py-6 text-slate-400">
                    No email delivery records logged yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}
