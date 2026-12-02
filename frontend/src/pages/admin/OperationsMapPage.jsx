import React from 'react';
import { useTranslation } from 'react-i18next';
import OperationsMapPanel from '../../components/OperationsMapPanel.jsx';

export default function OperationsMapPage() {
  const { t } = useTranslation();
  return (
    <div className="space-y-6 pb-16">
      <OperationsMapPanel
        roleMode="owner"
        title={t('map.pageTitle')}
        subtitle={t('map.ownerSubtitle')}
      />
    </div>
  );
}
