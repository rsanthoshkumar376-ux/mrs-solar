import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext.jsx';
import api from '../utils/api.js';
import LanguageSelector from './LanguageSelector.jsx';
import {
  MotionPage,
  SolarDropdown,
  SolarNotificationItem,
  useSolarMotion
} from './MotionPrimitives.jsx';
import { formatDateTime } from '../utils/format.js';
import { 
  Sun, Moon, LogOut, Menu, X, Bell, LayoutDashboard, 
  Users, DollarSign, History, Calculator, ShieldAlert,
  FolderLock, Database, CheckCircle, Mail, ChevronRight,
  Search, Languages, Mic, CreditCard, Trash2, Settings, KanbanSquare,
  Briefcase, Target, CheckSquare, Calendar, BarChart3, Wrench, Sparkles, KeyRound,
  PlusCircle, MapPin, Eye, Headphones, MessageCircle, Boxes, FileSpreadsheet
} from 'lucide-react';
import InstallAppBanner from './InstallAppBanner.jsx';
import { AppUpdateModalButton } from './AppUpdateModal.jsx';
import AiChatbot from './AiChatbot.jsx';
import AiImageAnalyzerModal from './AiImageAnalyzerModal.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import { translations, getLanguage, setLanguage } from '../utils/translations.js';

export default function Layout({ children }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [darkMode, setDarkMode] = useState(() => {
    return localStorage.getItem('theme') === 'dark' || 
      (!localStorage.getItem('theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
  });

  // Language & Global Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [showAiScanner, setShowAiScanner] = useState(false);

  const { t: i18t, i18n } = useTranslation();
  const lang = (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('ta') ? 'ta' : 'en';

  const t = translations[lang] || translations.en;
  const isTa = lang === 'ta';
  const { prefersReduced, isMobile, ease } = useSolarMotion();

  // Global hotkey Ctrl+K / Cmd+K for fast search
  useEffect(() => {
    const handleKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const input = document.getElementById('global-search-input');
        if (input) {
          input.focus();
          input.select();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleSearchChange = async (val) => {
    setSearchQuery(val);
    if (!val.trim()) {
      setSearchResults([]);
      setSearchOpen(false);
      return;
    }
    setSearchOpen(true);
    try {
      const res = await api.get('/admin/customers', { params: { search: val.trim() } });
      setSearchResults(res.data.slice(0, 6));
    } catch (err) {
      console.error('Search error:', err);
    }
  };

  const toggleVoiceSearch = () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert('Voice recognition is not supported in this browser. Please use Chrome or Edge.');
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = lang === 'ta' ? 'ta-IN' : 'en-IN';
    recognition.interimResults = false;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => setIsListening(false);
    recognition.onerror = () => setIsListening(false);
    recognition.onresult = (e) => {
      const spokenText = e.results[0][0].transcript;
      handleSearchChange(spokenText);
    };

    recognition.start();
  };

  // Toggle Dark Mode
  useEffect(() => {
    if (darkMode) {
      document.body.classList.add('dark');
      document.body.style.backgroundColor = '#0f172a'; // dark background
      localStorage.setItem('theme', 'dark');
    } else {
      document.body.classList.remove('dark');
      document.body.style.backgroundColor = '#f8fafc'; // slate-50 background
      localStorage.setItem('theme', 'light');
    }
  }, [darkMode]);

  // Load notifications
  const fetchNotifications = async () => {
    try {
      const response = await api.get('/customer/notifications');
      setNotifications(response.data);
      setUnreadCount(response.data.filter(n => !n.read).length);
    } catch (error) {
      console.error('Error fetching notifications:', error);
    }
  };

  useEffect(() => {
    if (user) {
      fetchNotifications();
      // Poll notifications every 30 seconds
      const interval = setInterval(fetchNotifications, 30000);
      return () => clearInterval(interval);
    }
  }, [user]);

  const markAllRead = async () => {
    try {
      await api.post('/customer/notifications/read', {});
      setNotifications(notifications.map(n => ({ ...n, read: true })));
      setUnreadCount(0);
    } catch (error) {
      console.error('Error marking notifications read:', error);
    }
  };

  const clearAllNotifications = async (e) => {
    if (e) e.stopPropagation();
    if (!window.confirm(t.clearAllConfirm || 'Are you sure you want to clear all notifications?')) return;
    try {
      await api.delete('/customer/notifications');
      setNotifications([]);
      setUnreadCount(0);
    } catch (error) {
      console.error('Error clearing notifications:', error);
    }
  };

  const deleteSingleNotification = async (id, e) => {
    if (e) e.stopPropagation();
    try {
      await api.delete(`/customer/notifications?id=${id}`);
      setNotifications(prev => prev.filter(n => n._id !== id));
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch (error) {
      console.error('Error deleting notification:', error);
    }
  };

  const handleNotificationClick = async (n) => {
    setNotificationsOpen(false);

    // Mark single notification read
    if (!n.read) {
      try {
        await api.post('/customer/notifications/read', { id: n._id });
        setNotifications(prev => prev.map(item => item._id === n._id ? { ...item, read: true } : item));
        setUnreadCount(prev => Math.max(0, prev - 1));
      } catch (err) {
        console.error('Error marking notification read:', err);
      }
    }

    // Identify target customer ID if present in notification record or message
    const targetCustomerId = n.customerId || n.message?.match(/SOL-\d+/)?.[0];

    if (user?.role === 'admin') {
      if (targetCustomerId) {
        navigate(`/admin/customers/${targetCustomerId}`);
      } else {
        navigate('/admin/customers');
      }
    } else {
      if (n.type?.includes('Payment') || n.type?.includes('Receipt')) {
        navigate('/customer/history');
      } else {
        navigate('/customer');
      }
    }
  };

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  // Define navigation links based on role (translated cleanly via i18next)
  const adminLinks = [
    { label: i18t('nav.ownerDashboard'), path: '/admin', icon: LayoutDashboard },
    { label: i18t('nav.employeesTeams'), path: '/admin/employees', icon: Users },
    { label: i18t('nav.leadsCrm'), path: '/admin/leads', icon: KanbanSquare },
    { label: i18t('nav.tasksApprovals'), path: '/admin/tasks', icon: CheckSquare },
    { label: i18t('nav.targetManagement'), path: '/admin/targets', icon: Target },
    { label: i18t('nav.salaryPerformance'), path: '/admin/salary-performance', icon: DollarSign },
    { label: i18t('nav.workerRecruitment'), path: '/admin/recruitment', icon: Briefcase },
    { label: i18t('nav.solarInstallations'), path: '/admin/projects', icon: Wrench },
    { label: i18t('nav.installationMap'), path: '/admin/map', icon: MapPin },
    { label: i18t('nav.customers'), path: '/admin/customers', icon: Users },
    { label: i18t('nav.attendanceLeaves'), path: '/admin/attendance', icon: Calendar },
    { label: i18t('nav.workforceReports'), path: '/admin/reports', icon: BarChart3 },
    { label: i18t('nav.excelReports'), path: '/admin/excel-reports', icon: FileSpreadsheet },
    { label: i18t('nav.aiRecognitionHub'), path: '/admin/ai-vision', icon: Eye },
    { label: i18t('nav.aiVisionAnalytics'), path: '/admin/ai-dashboard', icon: Sparkles },
    { label: i18t('nav.productAnalytics'), path: '/admin/analytics', icon: BarChart3 },
    { label: i18t('nav.securityPasswords'), path: '/admin/security-passwords', icon: KeyRound },
    { label: i18t('nav.customerLiveSupport'), path: '/admin#support-monitoring', icon: Headphones },
    { label: i18t('nav.settings'), path: '/admin/settings', icon: Settings }
  ];

  const managerLinks = [
    { label: i18t('nav.managerDashboard'), path: '/manager', icon: LayoutDashboard },
    { label: i18t('nav.salaryPerformance'), path: '/manager?tab=targets', icon: Target },
    { label: i18t('nav.workerRecruitment'), path: '/manager?tab=recruitment', icon: Briefcase },
    { label: i18t('nav.managerCustomers'), path: '/manager?tab=customers', icon: Users },
    { label: i18t('nav.managerWorkers'), path: '/manager?tab=workers', icon: Users },
    { label: i18t('nav.managerTasks'), path: '/manager?tab=tasks', icon: CheckSquare },
    { label: i18t('manager.tabApprovals'), path: '/manager?tab=approvals', icon: CheckCircle },
    { label: i18t('nav.referralApprovals'), path: '/manager?tab=referrals', icon: Sparkles },
    { label: i18t('nav.attendanceLeaves'), path: '/manager?tab=attendance', icon: Calendar },
    { label: i18t('nav.managerMap'), path: '/manager?tab=map', icon: MapPin },
    { label: i18t('nav.managerAccounts'), path: '/manager?tab=accounts', icon: KeyRound },
    { label: i18t('nav.managerSupport'), path: '/manager?tab=support', icon: Headphones },
    { label: i18t('nav.managerWhatsapp'), path: '/manager?tab=whatsapp', icon: MessageCircle },
    { label: i18t('nav.managerInventory'), path: '/manager?tab=inventory', icon: Boxes },
    { label: i18t('nav.managerEmails'), path: '/manager?tab=emails', icon: Mail },
    { label: i18t('nav.managerReports'), path: '/manager?tab=reports', icon: BarChart3 },
    { label: i18t('nav.managerActivity'), path: '/manager?tab=activity', icon: History }
  ];

  const workerLinks = [
    { label: i18t('nav.workerTasks'), path: '/worker/tasks', icon: CheckSquare },
    { label: i18t('nav.workerTargets'), path: '/worker/targets', icon: Target },
    { label: i18t('nav.workerAttendance'), path: '/worker/attendance', icon: Calendar },
    { label: i18t('nav.workerVisits'), path: '/worker/leads', icon: MapPin }
  ];

  const customerLinks = [
    { label: i18t('myDashboard'), path: '/customer', icon: LayoutDashboard },
    { label: i18t('paymentHistory'), path: '/customer/payments', icon: History }
  ];

  const links = user?.role === 'admin' 
    ? adminLinks 
    : user?.role === 'manager' 
    ? managerLinks 
    : user?.role === 'worker' 
    ? workerLinks 
    : customerLinks;

  const mobileLinks = user?.role === 'admin'
    ? [
        { label: t.dashboard, path: '/admin', icon: LayoutDashboard },
        { label: t.employeesTeams || 'Employees', path: '/admin/employees', icon: Users },
        { label: t.leadsCrm || 'CRM', path: '/admin/leads', icon: KanbanSquare },
        { label: t.tasksApprovals || 'Tasks', path: '/admin/tasks', icon: CheckSquare },
        { label: t.moreMenu || 'More', action: () => setSidebarOpen(true), icon: Menu }
      ]
    : user?.role === 'manager'
    ? [
        { label: t.teamDashboard || 'Dashboard', path: '/manager', icon: LayoutDashboard },
        { label: t.tasksApprovals || 'Tasks', path: '/manager/tasks', icon: CheckSquare },
        { label: t.targetManagement || 'Targets', path: '/manager/targets', icon: Target },
        { label: t.moreMenu || 'More', action: () => setSidebarOpen(true), icon: Menu }
      ]
    : user?.role === 'worker'
    ? [
        { label: i18t('myDashboard') || 'Dashboard', path: '/worker', icon: LayoutDashboard },
        { label: t.myTasks || 'My Tasks', path: '/worker/tasks', icon: CheckSquare },
        { label: t.myTargets || 'Targets', path: '/worker/targets', icon: Target },
        { label: t.myAttendance || 'Attendance', path: '/worker/attendance', icon: Calendar }
      ]
    : customerLinks;

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-900 transition-colors duration-300">
      
      {/* MOBILE SIDEBAR COVER */}
      <AnimatePresence>
        {sidebarOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReduced ? 0.01 : 0.18 }}
            className="fixed inset-0 z-40 bg-[#0B132B]/50 backdrop-blur-sm lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}
      </AnimatePresence>

      {/* SIDEBAR COMPONENT */}
      <aside 
        className={`fixed inset-y-0 left-0 z-50 flex flex-col w-64 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B132B] transition-transform duration-300 ease-out lg:translate-x-0 lg:sticky lg:top-0 lg:h-screen lg:shrink-0 lg:z-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        {/* Sidebar Header */}
        <div className="flex items-center justify-between h-16 px-6 border-b border-slate-200 dark:border-slate-800">
          <Link to={user?.role === 'admin' ? '/admin' : user?.role === 'manager' ? '/manager' : user?.role === 'worker' ? '/worker' : '/customer'} className="flex items-center space-x-2">
            <div className="w-8 h-8 bg-[#0B132B] border border-[#FFB703]/60 rounded-lg flex items-center justify-center shadow-md">
              <Sun className="w-5 h-5 text-[#FFB703]" />
            </div>
            <span className="font-bold text-lg text-[#0B132B] dark:text-white">
              MRS <span className="text-amber-500">SOLAR</span>
            </span>
          </Link>
          <button 
            onClick={() => setSidebarOpen(false)}
            className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 lg:hidden text-slate-500"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sidebar Navigation */}
        <nav className="flex-1 px-4 py-6 space-y-1 overflow-y-auto" data-testid="sidebar-nav">
          {links.map((link) => {
            const Icon = link.icon;
            const currentFull = location.pathname + location.search;
            const currentWithHash = currentFull + (location.hash || '');
            const currentTab = new URLSearchParams(location.search).get('tab');
            const isActive =
              (link.path.includes('#') && currentWithHash === link.path) ||
              (link.path.includes('?') && currentFull === link.path) ||
              (!link.path.includes('?') &&
                !link.path.includes('#') &&
                (link.path === '/manager'
                  ? location.pathname === '/manager' && (!currentTab || currentTab === 'dashboard')
                  : link.path === '/admin'
                    ? location.pathname === '/admin' && location.hash !== '#support-monitoring'
                    : link.path === '/admin/settings'
                      ? location.pathname.startsWith('/admin/settings')
                      : link.path === '/worker/tasks'
                        ? location.pathname === '/worker' || location.pathname === '/worker/tasks'
                        : location.pathname === link.path));
            return (
              <motion.div
                key={link.path}
                whileTap={prefersReduced ? undefined : { scale: 0.985 }}
                className="relative"
              >
                <Link
                  to={link.path}
                  onClick={() => setSidebarOpen(false)}
                  className={`relative flex items-center space-x-3 px-4 py-3 rounded-xl text-sm font-semibold transition-colors duration-150 ${
                    isActive
                      ? 'text-[#0B132B] dark:text-[#FFB703]'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-900/70 hover:text-[#0B132B] dark:hover:text-slate-200'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="mrs-sidebar-active-pill"
                      transition={{ duration: prefersReduced ? 0.01 : isMobile ? 0.16 : 0.22, ease }}
                      className="absolute inset-0 rounded-xl bg-amber-50/90 dark:bg-amber-500/15 border border-[#FFB703]/45 shadow-sm -z-0"
                    />
                  )}
                  <Icon className={`w-5 h-5 relative z-10 transition-colors ${isActive ? 'text-amber-600 dark:text-[#FFB703]' : ''}`} />
                  <span className="relative z-10">{link.label}</span>
                </Link>
              </motion.div>
            );
          })}
        </nav>

        {/* Sidebar Footer User Info */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40">
          <div className="flex items-center space-x-3 px-2 py-2">
            <div className="w-10 h-10 rounded-full bg-teal-600 flex items-center justify-center text-white font-bold text-base shadow-sm">
              {user?.fullName?.charAt(0) || user?.role?.charAt(0).toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-slate-800 dark:text-white truncate">
                {user?.fullName || i18t('common.mrsSolarUser')}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {user?.role === 'admin' 
                  ? i18t('common.roleAdminBadge')
                  : user?.role === 'manager' 
                  ? i18t('common.roleManagerBadge', { id: user?.employeeId || '' })
                  : user?.role === 'worker' 
                  ? i18t('common.roleWorkerBadge', { id: user?.employeeId || '' })
                  : i18t('common.roleCustomerBadge', { id: user?.customerId || '' })}
              </p>
            </div>
          </div>

          <div className="mt-3 flex justify-center">
            <AppUpdateModalButton />
          </div>

          <Link
            to="/change-password"
            className="flex items-center justify-center space-x-2 w-full mt-2.5 px-4 py-2 bg-slate-100 hover:bg-teal-50 dark:bg-slate-800/80 dark:hover:bg-teal-950/40 text-slate-700 dark:text-slate-300 hover:text-teal-600 dark:hover:text-teal-400 rounded-xl text-xs font-semibold transition-colors outline-none border border-transparent hover:border-teal-500/20"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{i18t('common.changePassword')}</span>
          </Link>

          <button
            onClick={handleLogout}
            className="flex items-center justify-center space-x-2 w-full mt-2.5 px-4 py-2.5 bg-slate-100 hover:bg-red-50 dark:bg-slate-800/80 dark:hover:bg-red-950/30 text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-xl text-sm font-semibold transition-colors outline-none"
          >
            <LogOut className="w-4 h-4" />
            <span>{i18t('signOut')}</span>
          </button>
        </div>
      </aside>

      {/* MAIN CONTAINER */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        
        {/* HEADER */}
        <header className="h-16 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-950/80 backdrop-blur-md flex items-center justify-between px-3 sm:px-6 z-30">
          
          {/* Hamburger toggle */}
          <div className="flex items-center space-x-2 sm:space-x-4">
            <button
              onClick={() => setSidebarOpen(true)}
              className="p-1.5 sm:p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 lg:hidden"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="hidden md:inline text-xs font-semibold px-2.5 py-1 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-full border border-slate-200/50 dark:border-slate-700/50">
              {user?.role === 'admin' 
                ? i18t('roleAdmin')
                : user?.role === 'manager'
                ? i18t('nav.teamManagerPortal')
                : user?.role === 'worker'
                ? i18t('nav.workforcePortal')
                : i18t('roleCustomer')}
            </span>
          </div>

          {/* Universal Fast Search Bar (Admin Mode) */}
          {user?.role === 'admin' && (
            <div className="relative flex-1 max-w-sm mx-4 hidden md:block">
              <div className="relative flex items-center">
                <Search className="w-3.5 h-3.5 absolute left-3 text-slate-400 pointer-events-none" />
                <input
                  id="global-search-input"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  onFocus={() => searchQuery.trim() && setSearchOpen(true)}
                  placeholder={t.quickSearchPlaceholder}
                  className="w-full pl-8 pr-8 py-1.5 bg-slate-100/80 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 rounded-xl text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500 transition-all"
                />
                <button
                  type="button"
                  onClick={toggleVoiceSearch}
                  className={`absolute right-2 p-1 rounded-lg transition-colors ${
                    isListening ? 'text-red-500 animate-pulse' : 'text-slate-400 hover:text-teal-600 dark:hover:text-teal-400'
                  }`}
                  title={isListening ? i18t('nav.voiceListening') : i18t('nav.voiceSearch')}
                >
                  <Mic className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Floating Live Search Results Dropdown */}
              <SolarDropdown
                isOpen={searchOpen && searchResults.length > 0}
                onClose={() => setSearchOpen(false)}
                className="absolute left-0 right-0 mt-2 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl z-50 overflow-hidden divide-y divide-slate-100 dark:divide-slate-800"
              >
                {searchResults.map((c) => (
                  <button
                    key={c._id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setSearchQuery('');
                      navigate(`/admin/customers/${c._id}`);
                    }}
                    className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-amber-50/70 dark:hover:bg-slate-900/60 transition-colors"
                  >
                    <div className="min-w-0 pr-2">
                      <p className="font-bold text-xs text-slate-800 dark:text-white truncate">{c.fullName}</p>
                      <p className="text-[10px] text-slate-500 font-mono">{c.customerId} • {c.mobileNumber}</p>
                    </div>
                    <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full uppercase border shrink-0 ${
                      c.paymentStatus === 'Paid'
                        ? 'bg-emerald-50 text-emerald-600 border-emerald-200/40'
                        : c.paymentStatus === 'Overdue'
                        ? 'bg-red-50 text-red-600 border-red-200/40'
                        : 'bg-orange-50 text-orange-600 border-orange-200/40'
                    }`}>
                      {c.paymentStatus}
                    </span>
                  </button>
                ))}
              </SolarDropdown>
            </div>
          )}

          {/* Right Header items */}
          <div className="flex items-center space-x-1.5 sm:space-x-3">
            
            {/* Bilingual Language Switcher (EN | தமிழ்) via react-i18next */}
            <LanguageSelector />

            {/* AI Multimodal Vision Scanner Launcher */}
            <button
              type="button"
              onClick={() => setShowAiScanner(true)}
              className="inline-flex items-center space-x-1 px-2 py-1.5 sm:px-2.5 sm:py-1.5 rounded-xl bg-gradient-to-r from-teal-500/10 to-emerald-500/10 hover:from-teal-500/20 hover:to-emerald-500/20 border border-teal-500/30 text-[11px] sm:text-xs font-black text-teal-700 dark:text-teal-300 transition-all active:scale-95 shrink-0"
              title={i18t('nav.aiScannerTooltip')}
            >
              <Sparkles className="w-3.5 h-3.5 text-yellow-500 animate-pulse" />
              <span className="hidden sm:inline">{i18t('nav.aiScannerBtn')}</span>
            </button>

            {/* Install Mobile/Desktop App Button */}
            <InstallAppBanner compact={true} />

            {/* App Update Checker & Installer */}
            <AppUpdateModalButton compact={true} />

            {/* Theme Toggle */}
            <button
              onClick={() => setDarkMode(!darkMode)}
              className="p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="w-4 h-4 sm:w-5 sm:h-5 text-teal-400" /> : <Moon className="w-4 h-4 sm:w-5 sm:h-5 text-slate-500" />}
            </button>

            {/* Notifications Alert Dropdown */}
            <div className="relative shrink-0">
              <motion.button
                whileTap={prefersReduced ? undefined : { scale: 0.94 }}
                onClick={() => setNotificationsOpen(!notificationsOpen)}
                className="p-1.5 sm:p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors relative"
                aria-label="Toggle notifications"
              >
                <Bell className="w-4 h-4 sm:w-5 sm:h-5" />
                <AnimatePresence>
                  {unreadCount > 0 && (
                    <motion.span
                      key={unreadCount}
                      initial={prefersReduced ? false : { scale: 0.6, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0.6, opacity: 0 }}
                      transition={{ duration: prefersReduced ? 0.01 : 0.18, ease }}
                      className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 bg-[#FFB703] text-[10px] font-black text-[#0B132B] rounded-full flex items-center justify-center shadow-sm"
                    >
                      {unreadCount}
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>

              <SolarDropdown
                isOpen={notificationsOpen}
                onClose={() => setNotificationsOpen(false)}
                className="absolute right-0 mt-2 w-80 bg-white dark:bg-[#0B132B] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl z-50 overflow-hidden"
              >
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex justify-between items-center bg-slate-50 dark:bg-slate-900/50">
                  <span className="font-bold text-sm text-[#0B132B] dark:text-white">{t.notificationsTitle}</span>
                  <div className="flex items-center space-x-2.5">
                    {unreadCount > 0 && (
                      <button 
                        type="button"
                        onClick={markAllRead}
                        className="text-xs text-teal-600 dark:text-teal-400 font-semibold hover:underline"
                      >
                        {t.markAllRead}
                      </button>
                    )}
                    {notifications.length > 0 && (
                      <button 
                        type="button"
                        onClick={clearAllNotifications}
                        className="text-xs text-red-500 hover:text-red-600 dark:text-red-400 font-semibold hover:underline flex items-center space-x-1"
                        title={t.clearAllNotifications || 'Clear All'}
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{t.clearAllNotifications || 'Clear All'}</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/60">
                  {notifications.length === 0 ? (
                    <div className="p-6 text-center text-sm text-slate-500">
                      {t.noNotifications}
                    </div>
                  ) : (
                    <AnimatePresence initial={false}>
                      {notifications.map((n, idx) => (
                        <SolarNotificationItem
                          key={n._id || idx}
                          index={idx}
                          onClick={() => handleNotificationClick(n)}
                          title={i18t('notifications.clickToOpen')}
                          className={`p-4 text-xs transition-colors cursor-pointer group hover:bg-amber-50/50 dark:hover:bg-slate-900 ${
                            n.read 
                              ? 'bg-white dark:bg-[#0B132B] text-slate-600 dark:text-slate-400' 
                              : 'bg-teal-50/30 dark:bg-teal-950/20 text-slate-800 dark:text-slate-200 font-medium'
                          }`}
                        >
                          <div className="flex items-start space-x-2.5">
                            {n.type?.includes('Overdue') ? (
                              <ShieldAlert className="w-4 h-4 text-red-500 mt-0.5 flex-shrink-0" />
                            ) : n.type?.includes('Payment') ? (
                              <CheckCircle className="w-4 h-4 text-emerald-500 mt-0.5 flex-shrink-0" />
                            ) : (
                              <Sun className="w-4 h-4 text-[#FFB703] mt-0.5 flex-shrink-0" />
                            )}
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <p className="font-semibold text-slate-800 dark:text-white group-hover:text-teal-600 dark:group-hover:text-[#FFB703] transition-colors">
                                  {n.title}
                                </p>
                                <div className="flex items-center space-x-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={(e) => deleteSingleNotification(n._id, e)}
                                    className="p-1 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors opacity-70 group-hover:opacity-100"
                                    title={i18t('notifications.clearSingleTitle')}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                  <ChevronRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-600 group-hover:translate-x-0.5 transition-all" />
                                </div>
                              </div>
                              <p className="mt-0.5 leading-relaxed">{n.message}</p>
                              <div className="flex items-center justify-between mt-1.5 pt-1 border-t border-slate-100 dark:border-slate-850">
                                <p className="text-[10px] text-slate-400 dark:text-slate-500">
                                  {formatDateTime(n.createdAt, lang)}
                                </p>
                                <span className="text-[10px] font-bold text-teal-600 dark:text-teal-400 group-hover:underline">
                                  {i18t('openFile')}
                                </span>
                              </div>
                            </div>
                          </div>
                        </SolarNotificationItem>
                      ))}
                    </AnimatePresence>
                  )}
                </div>
              </SolarDropdown>
            </div>

          </div>
        </header>

        {/* PAGE CONTENT CONTAINER */}
        <main className="flex-1 overflow-y-auto p-3.5 sm:p-6 md:p-8 pb-28 sm:pb-24 lg:pb-8">
          <ErrorBoundary scope={`portal:${user?.role || 'guest'}`} inline key={location.pathname}>
            <MotionPage pageKey={location.pathname}>
              {children}
            </MotionPage>
          </ErrorBoundary>
        </main>

        {/* 24/7 BILINGUAL AI SOLAR COPILOT */}
        <AiChatbot />

        {/* MULTIMODAL GEMINI 2.5 FLASH VISION SCANNER MODAL */}
        <AiImageAnalyzerModal 
          isOpen={showAiScanner} 
          onClose={() => setShowAiScanner(false)} 
        />
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR */}
      <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 lg:hidden flex justify-around items-center px-1 sm:px-2 pt-2 pb-5 sm:pb-3 shadow-[0_-4px_20px_rgba(0,0,0,0.08)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.3)]">
        {mobileLinks.map((link) => {
          const Icon = link.icon;
          if (link.action) {
            return (
              <button
                key={link.label}
                type="button"
                onClick={link.action}
                className="flex-1 flex flex-col items-center py-1 px-1 rounded-xl text-slate-500 dark:text-slate-400 font-normal hover:text-slate-700 dark:hover:text-slate-200 transition-all active:scale-95"
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] mt-0.5 truncate max-w-full font-medium">{link.label}</span>
              </button>
            );
          }
          const currentTab = new URLSearchParams(location.search).get('tab');
          const isActive =
            (link.path === '/manager'
              ? location.pathname === '/manager' && (!currentTab || currentTab === 'dashboard')
              : link.path === '/admin'
                ? location.pathname === '/admin' && location.hash !== '#support-monitoring'
                : link.path === '/admin/settings'
                  ? location.pathname.startsWith('/admin/settings')
                  : location.pathname === link.path);
          return (
            <Link
              key={link.path}
              to={link.path}
              className={`flex-1 flex flex-col items-center py-1 px-1 rounded-xl transition-all active:scale-95 ${
                isActive
                  ? 'text-teal-600 dark:text-teal-400 font-bold scale-105'
                  : 'text-slate-500 dark:text-slate-400 font-normal hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5" />
                {isActive && (
                  <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-teal-500"></span>
                )}
              </div>
              <span className="text-[10px] mt-0.5 truncate max-w-full font-medium">{link.label}</span>
            </Link>
          );
        })}
      </div>

    </div>
  );
}
