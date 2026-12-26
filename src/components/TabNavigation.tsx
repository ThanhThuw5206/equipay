'use client';

import React from 'react';
import { Home, BarChart3, Receipt, Scale, QrCode } from 'lucide-react';

export type AppTab = 'HOME' | 'OVERVIEW' | 'EXPENSES' | 'DEBTS' | 'PAYMENT';

interface TabNavigationProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  expenseCount: number;
  debtCount: number;
}

export const TabNavigation: React.FC<TabNavigationProps> = ({
  activeTab,
  onTabChange,
  expenseCount,
  debtCount,
}) => {
  const tabs: { id: AppTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'HOME', label: 'Trang chủ', icon: <Home className="w-4 h-4" /> },
    { id: 'OVERVIEW', label: 'Tổng quan', icon: <BarChart3 className="w-4 h-4" /> },
    {
      id: 'EXPENSES',
      label: 'Khoản chi',
      icon: <Receipt className="w-4 h-4" />,
      badge: expenseCount,
    },
    {
      id: 'DEBTS',
      label: 'Công nợ',
      icon: <Scale className="w-4 h-4" />,
      badge: debtCount > 0 ? debtCount : undefined,
    },
    {
      id: 'PAYMENT',
      label: 'VietQR',
      icon: <QrCode className="w-4 h-4" />,
    },
  ];

  return (
    <nav aria-label="Điều hướng chính" className="app-tabs fixed inset-x-0 bottom-0 z-30 sm:static bg-slate-900 border border-slate-800 sm:rounded-2xl p-1.5 shadow-sm">
      <div className="grid grid-cols-5 gap-1">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => { onTabChange(tab.id); window.scrollTo(0, 0); }}
              className={`min-w-0 min-h-11 py-2 px-0 sm:px-2 rounded-xl flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 text-xs font-bold transition relative ${
                isActive
                  ? 'bg-emerald-500/15 text-emerald-400'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
              }`}
            >
              <span className={isActive ? 'text-emerald-400' : 'text-slate-400'}>
                {tab.icon}
              </span>
              <span className="text-[10px] sm:text-xs lg:text-sm">{tab.label}</span>

              {tab.badge !== undefined && tab.badge > 0 && (
                <span
                  className={`max-sm:absolute max-sm:top-0 max-sm:right-0 text-[10px] px-1.5 py-0.2 rounded-full font-bold leading-tight ${
                    isActive
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
};
