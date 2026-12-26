'use client';

import React from 'react';
import { CarriedDebt, RecordedPayment, Expense, Member, UserAccount } from '@/types';
import { calculateBalances, calculateDebtsByMode, formatVND } from '@/lib/settlement-algorithm';
import { CATEGORIES_CONFIG } from '@/lib/constants';
import { Plus, QrCode, ArrowUpRight, Receipt, Scale, Users, Wallet, Coffee, Utensils, ShoppingBag, Car, Bed, Ticket, Zap, WashingMachine } from 'lucide-react';

const categoryIcons = {
  FOOD: Utensils, DRINK: Coffee, SHOPPING: ShoppingBag, TRANSPORT: Car,
  ACCOMMODATION: Bed, ENTERTAINMENT: Ticket, UTILITIES: Zap, LAUNDRY: WashingMachine, OTHER: Receipt,
};

interface HomeTabProps {
  members: Member[];
  expenses: Expense[];
  payments?: RecordedPayment[];
  carriedDebts?: CarriedDebt[];
  settlementMode?: 'PAIRWISE' | 'OPTIMAL';
  currentUser: UserAccount | null;
  onOpenAddExpense: () => void;
  onNavigateToTab: (tab: 'OVERVIEW' | 'EXPENSES' | 'DEBTS' | 'PAYMENT') => void;
}

export const HomeTab: React.FC<HomeTabProps> = ({
  members,
  expenses,
  payments = [],
  carriedDebts = [],
  settlementMode,
  currentUser,
  onOpenAddExpense,
  onNavigateToTab,
}) => {
  const totalSpend = expenses.reduce((sum, e) => sum + e.amount, 0);
  const avgPerPerson = totalSpend > 0 ? totalSpend / (members.length || 4) : 0;
  const debts = calculateDebtsByMode(members, expenses, settlementMode, payments, carriedDebts);
  const memberMap = new Map(members.map((m) => [m.id, m]));
  const balances = calculateBalances(members, expenses, payments, carriedDebts);

  const myTransfers = debts.filter(d => currentUser?.memberId &&
    (d.fromMemberId === currentUser.memberId || d.toMemberId === currentUser.memberId));
  const panel = 'rounded-3xl border border-slate-800 bg-slate-900 p-5 sm:p-6 shadow-sm min-w-0';
  const link = 'flex items-center gap-1 text-sm font-semibold text-emerald-400 hover:underline min-h-11';

  return (
    <div className="space-y-5 animate-fadeIn">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl sm:text-2xl font-semibold tracking-tight break-words min-w-0">
          Xin chào, {currentUser?.displayName || 'thành viên'}
        </h2>
        <button onClick={onOpenAddExpense} className="flex items-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold primary-action hover:brightness-110 transition">
          <Plus size={18} /> Thêm khoản chi
        </button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        <section className="balance-card relative overflow-hidden rounded-3xl text-white p-6 sm:p-8 min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-medium text-[#b6f6e1]"><Wallet size={18} /> Tổng chi kỳ này</h3>
          <p className="mt-3 text-3xl sm:text-5xl font-semibold tracking-tight break-words">{formatVND(totalSpend)}</p>
          <div className="relative flex flex-wrap items-center gap-x-5 gap-y-1 mt-6 text-sm">
            <span>{expenses.length} khoản chi</span>
            <span className="text-[#d1f5ee]">Trung bình {formatVND(avgPerPerson)}/người</span>
          </div>
        </section>

        <section className={panel + ' flex flex-col justify-between gap-4'}>
          <div className="flex items-center justify-between">
            <h3 className="font-semibold flex items-center gap-2"><Scale size={19} className="text-amber-400" /> Công nợ nhóm</h3>
            <button onClick={() => onNavigateToTab('DEBTS')} className={link}>Chi tiết <ArrowUpRight size={16} /></button>
          </div>
          <p className="text-sm text-slate-400">{debts.length ? `${debts.length} giao dịch cần thanh toán` : 'Nhóm đã cân bằng công nợ'}</p>
          <button onClick={() => onNavigateToTab('PAYMENT')} className="flex gap-2 items-center justify-center bg-emerald-500/10 text-emerald-400 font-semibold text-sm rounded-xl min-h-11 hover:bg-emerald-500/20 transition">
            <QrCode size={18} /> Thanh toán VietQR
          </button>
        </section>
      </div>

      {myTransfers.length > 0 && (
        <section className={panel}>
          <h3 className="font-semibold mb-3">Thanh toán của bạn</h3>
          {myTransfers.map(d => {
            const pay = d.fromMemberId === currentUser?.memberId;
            const other = memberMap.get(pay ? d.toMemberId : d.fromMemberId);
            return (
              <button key={d.id} onClick={() => onNavigateToTab('PAYMENT')} className="flex w-full gap-3 items-center justify-between text-sm min-h-12 hover:bg-slate-800/50 rounded-lg px-2">
                <span>{pay ? 'Cần trả cho' : 'Sẽ nhận từ'} {other?.name}</span>
                <strong className={pay ? 'text-rose-400' : 'text-emerald-400'}>{formatVND(d.amount)}</strong>
              </button>
            );
          })}
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.55fr_1fr]">
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between mb-2">
            <h3 className="flex items-center gap-2 font-semibold"><Receipt size={19} className="text-emerald-400" /> Khoản chi gần đây</h3>
            <button onClick={() => onNavigateToTab('EXPENSES')} className={link}>Xem tất cả <ArrowUpRight size={16} /></button>
          </div>
          {!expenses.length && (
            <div className="py-10 flex items-center flex-col text-sm text-slate-400">
              <Receipt size={32} className="mb-4" />
              Kỳ này chưa có khoản chi
              <button className={link} onClick={onOpenAddExpense}>Thêm khoản đầu tiên</button>
            </div>
          )}
          <ul className="divide-y divide-slate-800">
            {expenses.slice(0, 5).map(exp => {
              const Icon = categoryIcons[exp.category] || Receipt;
              const category = CATEGORIES_CONFIG[exp.category] || CATEGORIES_CONFIG.OTHER;
              return (
                <li key={exp.id} className="flex gap-3 items-center py-3 text-sm">
                  <span className={`rounded-xl size-10 shrink-0 grid place-items-center ${category.bg} ${category.color}`}><Icon size={19} /></span>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate">{exp.title}</p>
                    <p className="text-xs text-slate-400 truncate">{memberMap.get(exp.payerId)?.name} · {new Date(exp.date).toLocaleDateString('vi-VN')}</p>
                  </div>
                  <strong className="font-semibold">{formatVND(exp.amount)}</strong>
                </li>
              );
            })}
          </ul>
        </section>
        <section className={panel}>
          <div className="flex flex-wrap items-center justify-between mb-2">
            <h3 className="flex items-center gap-2 font-semibold"><Users size={19} className="text-emerald-400" /> Số dư thành viên</h3>
            <button className={link} onClick={() => onNavigateToTab('OVERVIEW')}>Tổng quan <ArrowUpRight size={16} /></button>
          </div>
          <ul className="divide-y divide-slate-800">
            {members.map(member => {
              const net = balances[member.id].netBalance;
              return (
                <li key={member.id} className="flex items-center gap-3 py-3 text-sm">
                  <span className="grid place-items-center size-10 rounded-full bg-slate-950 text-xl shrink-0">{member.avatar}</span>
                  <span className="truncate flex-1 font-medium">{member.name}</span>
                  <div className="text-right">
                    <p className={`font-semibold ${net > 0 ? 'text-emerald-400' : net < 0 ? 'text-rose-400' : 'text-slate-400'}`}>{formatVND(Math.abs(net))}</p>
                    <p className="text-xs text-slate-400">{net > 0 ? 'Được nhận' : net < 0 ? 'Cần trả' : 'Cân bằng'}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
};
