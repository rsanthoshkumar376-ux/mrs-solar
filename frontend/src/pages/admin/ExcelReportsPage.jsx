import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, FileSpreadsheet, BarChart3 } from 'lucide-react';
import ExcelReportsCenter from '../../components/ExcelReportsCenter.jsx';

export default function ExcelReportsPage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center space-x-2 text-xs font-bold text-slate-500 mb-1">
            <Link to="/admin" className="hover:text-amber-600 flex items-center space-x-1">
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{t('excel.backToOwner')}</span>
            </Link>
            <span>/</span>
            <span className="text-amber-600">{t('excel.breadcrumbCurrent')}</span>
          </div>
          <h1 className="text-2xl font-black text-slate-900 dark:text-white flex items-center space-x-2">
            <FileSpreadsheet className="w-6 h-6 text-amber-500" />
            <span>{t('excel.pageTitle')}</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {t('excel.pageSubtitle')}
          </p>
        </div>

        <Link
          to="/admin/reports"
          className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center space-x-2 self-start sm:self-auto"
        >
          <BarChart3 className="w-4 h-4 text-purple-500" />
          <span>{t('excel.viewWorkforceRankings')}</span>
        </Link>
      </div>

      <ExcelReportsCenter />
    </div>
  );
}
