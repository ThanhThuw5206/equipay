'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { DebtPayment, Expense, GroupState, Member, UserAccount } from '@/types';
import {
  loadCopy,
  JOURNAL,
  archiveCurrentPeriod,
  getCurrentUser,
  setCurrentUser,
  INITIAL_STATE,

} from '@/lib/storage';
import { subscribeToCloudChanges } from '@/lib/supabase';
import { equal } from '@/lib/reconcile';
import { SyncSession, type SyncNotice } from '@/lib/sync-session';
import { Navbar } from '@/components/Navbar';
import { TabNavigation, AppTab } from '@/components/TabNavigation';
import { HomeTab } from '@/components/tabs/HomeTab';
import { OverviewTab } from '@/components/tabs/OverviewTab';
import { ExpensesTab } from '@/components/tabs/ExpensesTab';
import { DebtsTab } from '@/components/tabs/DebtsTab';
import { PaymentTab } from '@/components/tabs/PaymentTab';
import { AddExpenseModal } from '@/components/AddExpenseModal';
import { MemberSettingsModal } from '@/components/MemberSettingsModal';
import { PaymentHistory } from '@/components/PaymentHistory';
import { PeriodSummary } from '@/components/PeriodSummary';
import { SettlementHistory } from '@/components/SettlementHistory';
import { CloudSyncModal } from '@/components/CloudSyncModal';
import { UserManagerModal } from '@/components/UserManagerModal';
import { LoginScreen } from '@/components/LoginScreen';
import { calculateDebtsByMode, getRecordedPayments, recordDebtPayment, undoDebtPayment, formatVND } from '@/lib/settlement-algorithm';
import { hashPassword, isPasswordHashed } from '@/lib/auth-crypto';

export default function EquiPayApp({ view = 'dashboard' }: { view?: 'dashboard' | 'history' } = {}) {
  const [state, setState] = useState<GroupState>(INITIAL_STATE);
  const [isLoaded, setIsLoaded] = useState(false);
  const [currentUser, setCurrentUserState] = useState<UserAccount | null>(null);
  const stateRef = useRef(INITIAL_STATE);
  const session = useRef<SyncSession | null>(null);
  const [syncNotice, setSyncNotice] = useState<SyncNotice | null>(null);
  const [storageError, setStorageError] = useState(false);

  // Active Tab state
  const [activeTab, setActiveTab] = useState<AppTab>('HOME');

  // Modals state
  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [editExpense, setEditExpense] = useState<Expense | null>(null);
  const [isMembersOpen, setIsMembersOpen] = useState(false);
  const [selectedMemberForEdit, setSelectedMemberForEdit] = useState<string | null>(null);
  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [isUserManagerOpen, setIsUserManagerOpen] = useState(false);

  // Admin permission
  const [isAdminUnlocked, setIsAdminUnlocked] = useState(false);

  // Toast notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  }, []);

  // Tự động kiểm tra và nâng cấp băm mật khẩu SHA-256 cho các tài khoản cũ (tránh lưu text)
  const ensureHashedUsers = useCallback(async (targetState: GroupState): Promise<GroupState> => {
    if (!targetState.users || targetState.users.length === 0) return targetState;
    let hasUnhashed = false;
    const upgradedUsers = await Promise.all(
      targetState.users.map(async (u) => {
        if (!isPasswordHashed(u.password)) {
          hasUnhashed = true;
          const hashed = await hashPassword(u.password);
          return { ...u, password: hashed };
        }
        return u;
      })
    );
    if (hasUnhashed) {
      const nextState = { ...targetState, users: upgradedUsers };
      return nextState;
    }
    return targetState;
  }, []);

  const updateState = useCallback((next: GroupState) => session.current?.edit(next) ?? false, []);
  const refreshCloud = useCallback(async () => { await session.current?.refresh(); }, []);

  useEffect(() => {
    const display = (next: GroupState) => {
      stateRef.current = next;
      setState(next);
    };
    try {
      const copy = loadCopy();
      display(copy.state);
      const user = getCurrentUser();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate browser-only session after SSR
      setCurrentUserState(user);
      if (user?.role === 'ADMIN') setIsAdminUnlocked(true);
      session.current = new SyncSession(copy, display, setSyncNotice, ensureHashedUsers);
      setIsLoaded(true);
    } catch {
      setStorageError(true);
      return;
    }
    const active = session.current;
    const refresh = () => { void active.refresh(); };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    const onStorage = (event: StorageEvent) => { if (event.key === JOURNAL) refresh(); };
    refresh();
    const unsubscribe = subscribeToCloudChanges(refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', visible);
    return () => {
      active.stop();
      unsubscribe?.();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [ensureHashedUsers]);

  // Auth Handlers
  const handleLoginSuccess = (user: UserAccount) => {
    setCurrentUserState(user);
    setCurrentUser(user);
    if (user.role === 'ADMIN') {
      setIsAdminUnlocked(true);
    }
    showToast(`Xin chào, ${user.displayName}! 🎉`);
  };

  const handleLogout = () => {
    setCurrentUserState(null);
    setCurrentUser(null);
    setIsAdminUnlocked(false);
    showToast('Đã đăng xuất tài khoản an toàn.');
  };

  const handleSaveUsers = (updatedUsers: UserAccount[]) => {
    if (!equal(state.users, stateRef.current.users) ||
        !updateState({ ...stateRef.current, users: updatedUsers })) return false;
    showToast('Đã cập nhật danh sách tài khoản trên máy.');
    return true;
  };

  // Expense Handlers
  const handleSaveExpense = (
    expenseData: Omit<Expense, 'id'>,
    editId?: string
  ) => {
    if (editId) {
      const current = stateRef.current;
      if (!editExpense || !equal(editExpense, current.expenses.find(e => e.id === editId))) {
        return 'Khoản chi đã thay đổi trên máy khác. Hãy mở lại khoản chi để kiểm tra trước khi sửa.';
      }
      const updated = current.expenses.map((e) =>
        e.id === editId ? { ...expenseData, id: editId } : e
      );
      if (!updateState({ ...current, expenses: updated })) return 'Chưa lưu được khoản chi. Hãy kiểm tra đồng bộ.';
      showToast('Đã cập nhật khoản chi thành công! ✨');
    } else {
      const newExp: Expense = {
        ...expenseData,
        id: `exp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        createdBy: currentUser?.displayName || undefined,
      };
      if (!updateState({ ...stateRef.current, expenses: [newExp, ...stateRef.current.expenses] })) return 'Chưa lưu được khoản chi. Hãy kiểm tra đồng bộ.';
      showToast('Đã thêm khoản chi mới! 🎉');
    }
  };

  const handleDeleteExpense = (expenseId: string) => {
    if (confirm('Bạn có chắc chắn muốn xóa khoản chi này?')) {
      const filtered = state.expenses.filter((e) => e.id !== expenseId);
      if (!updateState({
        ...state, expenses: filtered,
        deletedExpenseIds: [...(state.deletedExpenseIds || []), expenseId],
      })) return;
      showToast('Đã xóa khoản chi.');
    }
  };

  const handleEditExpense = (expense: Expense) => {
    setEditExpense(expense);
    setIsAddExpenseOpen(true);
  };

  const handleAddNewExpenseClick = () => {
    setEditExpense(null);
    setIsAddExpenseOpen(true);
  };

  // Member Handlers
  const handleSaveMembers = (updatedMembers: Member[], newPin?: string) => {
    if (!updateState({
      ...stateRef.current,
      members: updatedMembers,
      adminPin: newPin || stateRef.current.adminPin,
    })) return false;
    showToast('Đã lưu thông tin thành viên trên máy.');
    return true;
  };

  const handleEditMemberClick = (member: Member) => {
    if (!isAdmin && currentUser?.memberId && member.id !== currentUser.memberId) {
      showToast('🔒 Bạn chỉ có quyền chỉnh sửa thông tin của chính mình!');
      setSelectedMemberForEdit(currentUser.memberId);
    } else {
      setSelectedMemberForEdit(member.id);
    }
    setIsMembersOpen(true);
  };

  // Settlement Finalize
  const handleArchivePeriod = (title: string) => {
    const nextState = archiveCurrentPeriod(stateRef.current, title, false);
    if (nextState === stateRef.current) {
      showToast('Chưa có chi tiêu hoặc thanh toán mới để chốt kỳ.');
      return;
    }
    if (!updateState(nextState)) return;
    showToast(`Đã chốt sổ "${title}" và lưu vào lịch sử! 🚀`);
    setActiveTab('HOME');
  };

  const handleTogglePaid = (debt: DebtPayment) => {
    const current = stateRef.current;
    const next = recordDebtPayment(current, debt);
    if (next === current) {
      showToast('Khoản nợ đã thay đổi hoặc đã trả. Vui lòng kiểm tra lại.');
      return;
    }
    if (!updateState(next)) return;
    showToast('Đã ghi nhận thanh toán. Khoản chi mới sẽ được tính tiếp riêng.');
  };

  const handleUndoPayment = (paymentId: string) => {
    const payment = getRecordedPayments(stateRef.current).find((item) => item.id === paymentId);
    if (!payment) {
      showToast('Khoản này đã được hoàn tác hoặc đã chuyển vào kỳ chốt sổ.');
      return;
    }
    const nameOf = (id: string) => stateRef.current.members.find((member) => member.id === id)?.name || 'Thành viên';
    if (!confirm(`Hoàn tác ${nameOf(payment.fromMemberId)} đã trả ${nameOf(payment.toMemberId)} ${formatVND(payment.amount)}? Công nợ sẽ được tính lại.`)) return;
    const next = undoDebtPayment(stateRef.current, paymentId);
    if (next === stateRef.current) return;
    if (!updateState(next)) return;
    showToast('Đã hoàn tác thanh toán và cập nhật lại công nợ.');
  };

  // Import Backup
  const handleImportState = (imported: GroupState) => {
    if (!updateState(imported)) return;
    showToast('Đã nhập dữ liệu thành công!');
  };

  const isAdmin = currentUser?.role === 'ADMIN' || isAdminUnlocked;
  const payments = getRecordedPayments(state);
  const debts = calculateDebtsByMode(state.members, state.expenses, state.settlementMode, payments, state.carriedDebts);

  if (storageError) return <p role="alert" className="p-8">Không đọc được dữ liệu trên máy. Đã dừng đồng bộ để bảo vệ sổ. Đừng xóa dữ liệu trình duyệt.</p>;
  if (!isLoaded) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-400">
        <div className="text-center space-y-2">
          <div className="w-10 h-10 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-xs">Đang tải EquiPay...</p>
        </div>
      </div>
    );
  }

  // BẮT BUỘC ĐĂNG NHẬP: Nếu chưa đăng nhập, hiển thị màn hình LoginScreen toàn trang
  if (!currentUser) {
    return (
      <LoginScreen
        users={state.users || []}
        onLoginSuccess={handleLoginSuccess}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-slate-100 font-sans">
      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-4 right-4 z-50 bg-emerald-500 text-slate-950 font-bold px-4 py-2.5 rounded-2xl shadow-xl animate-fadeIn text-xs sm:text-sm flex items-center gap-2">
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Top Navigation */}
      <Navbar
        state={state}
        onUpdateState={updateState}
        onOpenMembers={() => {
          setSelectedMemberForEdit(null);
          setIsMembersOpen(true);
        }}
        onOpenSync={() => setIsSyncOpen(true)}
        onOpenUserManager={() => setIsUserManagerOpen(true)}
        onOpenLogin={() => {}}
        currentUser={currentUser}
        onLogout={handleLogout}
        isAdminUnlocked={isAdmin}
        setIsAdminUnlocked={setIsAdminUnlocked}
      />

      {/* Main Container Full Width */}
      <main className="flex-1 w-full max-w-[1344px] mx-auto px-4 sm:px-8 lg:px-12 py-5 sm:py-7 space-y-6">
        {syncNotice && (
          <aside role="alert" className="p-4 rounded-xl bg-amber-500/10 text-amber-400 text-sm space-y-2">
            <p>{syncNotice.message}</p>
            <div className="flex flex-wrap gap-4 font-semibold underline">
              <button onClick={refreshCloud}>Thử lại</button>
              <button onClick={() => setIsSyncOpen(true)}>Sao lưu và đồng bộ</button>
              {syncNotice.conflict && <button onClick={() => session.current?.useCloud()}>Dùng bản nhóm</button>}
            </div>
          </aside>
        )}
        {view === 'history' ? (
          <SettlementHistory history={state.history} members={state.members} payments={getRecordedPayments(state, true)} onUndoPayment={handleUndoPayment} />
        ) : (
          <>
            {/* 5 Tab Navigation Bar */}
            <TabNavigation
              activeTab={activeTab}
              onTabChange={setActiveTab}
              expenseCount={state.expenses.length}
              debtCount={debts.length}
            />

            {(activeTab === 'DEBTS' || activeTab === 'PAYMENT') && (
              <PeriodSummary state={state} />
            )}
            {(activeTab === 'DEBTS' || activeTab === 'PAYMENT') && (
              <PaymentHistory payments={getRecordedPayments(state, true)} members={state.members} onUndoPayment={handleUndoPayment} />
            )}
            {/* Tab Content Display */}
            {activeTab === 'HOME' && (
              <HomeTab
                payments={payments}
                carriedDebts={state.carriedDebts}
                settlementMode={state.settlementMode}
                members={state.members}
                expenses={state.expenses}
                currentUser={currentUser}
                onOpenAddExpense={handleAddNewExpenseClick}
                onNavigateToTab={(tab) => setActiveTab(tab)}
              />
            )}

            {activeTab === 'OVERVIEW' && (
              <OverviewTab
                payments={payments}
                carriedDebts={state.carriedDebts}
                settlementMode={state.settlementMode}
                members={state.members}
                expenses={state.expenses}
                onEditMember={handleEditMemberClick}
                onNavigateToDebts={() => setActiveTab('DEBTS')}
              />
            )}

            {activeTab === 'EXPENSES' && (
              <ExpensesTab
                expenses={state.expenses}
                members={state.members}
                onEditExpense={handleEditExpense}
                onDeleteExpense={handleDeleteExpense}
                onOpenAddExpense={handleAddNewExpenseClick}
              />
            )}

            {activeTab === 'DEBTS' && (
              <DebtsTab
                onMarkPaid={handleTogglePaid}
                payments={payments}
                carriedDebts={state.carriedDebts}
                settlementMode={state.settlementMode}
                members={state.members}
                expenses={state.expenses}
                currentUser={currentUser}
                onNavigateToPayment={() => setActiveTab('PAYMENT')}
              />
            )}

            {activeTab === 'PAYMENT' && (
              <PaymentTab
                state={state}
                currentUser={currentUser}
                onArchivePeriod={handleArchivePeriod}
                onTogglePaid={handleTogglePaid}
                isAdminUnlocked={isAdmin}
                onUnlockAdmin={() => {
                  setIsAdminUnlocked(true);
                }}
              />
            )}
          </>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-900 bg-slate-950/80 pt-4 pb-24 sm:pb-4 text-center text-xs text-slate-500">
        <p>
          EquiPay · Chi tiêu nhóm &amp; thanh toán VietQR
        </p>
      </footer>

      {/* Modals */}
      <UserManagerModal
        isOpen={isUserManagerOpen}
        onClose={() => setIsUserManagerOpen(false)}
        users={state.users || []}
        members={state.members}
        onSaveUsers={handleSaveUsers}
        currentUser={currentUser}
      />

      {isAddExpenseOpen && <AddExpenseModal
        isOpen={isAddExpenseOpen}
        onClose={() => {
          setIsAddExpenseOpen(false);
          setEditExpense(null);
        }}
        onSave={handleSaveExpense}
        members={state.members}
        editExpense={editExpense}
      />}

      {isMembersOpen && <MemberSettingsModal
        isOpen={isMembersOpen}
        onClose={() => {
          setIsMembersOpen(false);
          setSelectedMemberForEdit(null);
        }}
        members={state.members}
        onSaveMembers={handleSaveMembers}
        adminPin={state.adminPin}
        selectedMemberId={selectedMemberForEdit}
        currentUser={currentUser}
      />}

      <CloudSyncModal
        isOpen={isSyncOpen}
        onClose={() => setIsSyncOpen(false)}
        state={state}
        onImportState={handleImportState}
        onSync={refreshCloud}
        syncNotice={syncNotice}
      />
    </div>
  );
}
