import { DEFAULT_ADMIN_USER, DEFAULT_MEMBERS } from './constants';
import { Expense, GroupState, SettlementPeriod, UserAccount } from '@/types';
import { getClosingDebts, getRecordedPayments } from './settlement-algorithm';

const STORAGE_KEY = 'EQUIPAY_STATE_V3';
const AUTH_KEY = 'EQUIPAY_CURRENT_USER_V3';
const PENDING_SYNC_KEY = 'EQUIPAY_PENDING_SYNC_V1';

const INITIAL_EXPENSES: Expense[] = [];

export const INITIAL_STATE: GroupState = {
  groupName: 'Nhóm Chi Tiêu 4 Người 🚀',
  members: DEFAULT_MEMBERS,
  expenses: INITIAL_EXPENSES,
  history: [],
  adminPin: '1234',
  settlementMode: 'PAIRWISE',
  users: [DEFAULT_ADMIN_USER],
};

// State, the base of unsent edits and their version must survive reload together.
// Do not mix sync metadata into exports or the group object sent to Supabase.
export type LocalCopy = {
  state: GroupState;
  version: string | null;
  pending: boolean;
  base?: GroupState;
  token?: string;
};

export const JOURNAL = 'EQUIPAY_SYNC_V4';
export const BACKUP = 'EQUIPAY_BEFORE_SYNC';

export function loadCopy(): LocalCopy {
  const current = localStorage.getItem(JOURNAL);
  if (current !== null) {
    const copy = JSON.parse(current) as LocalCopy;
    if (!copy.token || typeof copy.pending !== 'boolean' ||
        (copy.version !== null && !Number.isFinite(Date.parse(copy.version))) ||
        !Array.isArray(copy.state?.members) || !Array.isArray(copy.state.expenses) ||
        !Array.isArray(copy.state.history) || !Array.isArray(copy.state.users)) {
      throw new Error('Bản đồng bộ trên máy không hợp lệ.');
    }
    return copy;
  }
  const old = localStorage.getItem(STORAGE_KEY);
  const pending = localStorage.getItem(PENDING_SYNC_KEY) === 'true';
  if (!old && pending) throw new Error('Thiếu dữ liệu chờ đồng bộ.');
  const parsed = old ? JSON.parse(old) : INITIAL_STATE;
  if (!Array.isArray(parsed.members) || !Array.isArray(parsed.expenses) || !Array.isArray(parsed.history)) {
    throw new Error('Không đọc được sổ trên máy.');
  }
  return {
    state: { ...INITIAL_STATE, ...parsed, users: parsed.users?.length ? parsed.users : INITIAL_STATE.users },
    version: null, pending,
  };
}

export function persistCopy(copy: LocalCopy): LocalCopy {
  const saved = { ...copy, token: crypto.randomUUID() };
  localStorage.setItem(JOURNAL, JSON.stringify(saved));
  return saved;
}

export function getInitialState(): GroupState {
  return typeof window === 'undefined' ? INITIAL_STATE : loadCopy().state;
}

export function hasPendingSync(): boolean {
  return typeof window !== 'undefined' && loadCopy().pending;
}

export function saveState(state: GroupState): void {
  const copy = loadCopy();
  persistCopy({ ...copy, state, pending: true, base: copy.base ?? copy.state });
}

export function getCurrentUser(): UserAccount | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // Ignore
  }
  return null;
}

export function setCurrentUser(user: UserAccount | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (user) {
      localStorage.setItem(AUTH_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(AUTH_KEY);
    }
  } catch {
    // Ignore
  }
}

/**
 * Đóng kỳ hiện tại và lưu vào lịch sử
 */
export function archiveCurrentPeriod(
  state: GroupState,
  title: string,
  persist = true
): GroupState {
  const totalAmount = state.expenses.reduce((sum, e) => sum + e.amount, 0);
  // A repeated click after closing must not create another empty period.
  if (state.expenses.length === 0 && getRecordedPayments(state, true).length === 0) return state;
  const periodId = `period_${crypto.randomUUID()}`;
  const periodTitle = title.trim() || `Kỳ kết toán ${new Date().toLocaleDateString('vi-VN')}`;
  const debts = getClosingDebts(state, periodId, periodTitle);

  const newPeriod: SettlementPeriod = {
    members: state.members.map((member) => ({ ...member })),
    id: periodId,
    title: periodTitle,
    openingDebts: state.carriedDebts || [],
    carriedDebts: debts,
    payments: getRecordedPayments(state, true),
    startDate:
      state.expenses.length > 0
        ? state.expenses[state.expenses.length - 1].date
        : new Date().toISOString(),
    endDate: new Date().toISOString(),
    totalAmount,
    expenses: [...state.expenses],
    debts: [...getRecordedPayments(state), ...debts],
    status: 'COMPLETED',
    settledAt: new Date().toISOString(),
  };

  const newState: GroupState = {
    ...state,
    expenses: [],
    carriedDebts: debts,
    paidDebts: {},
    payments: [],
    history: [newPeriod, ...state.history],
  };

  if (persist) saveState(newState);
  return newState;
}
