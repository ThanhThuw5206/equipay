import type { Member, SettlementPeriod } from '@/types';
import { CATEGORIES_CONFIG } from './constants';
import { formatVND } from './settlement-algorithm';

const dateOptions = { timeZone: 'Asia/Ho_Chi_Minh' };
export function monthOf(period: SettlementPeriod) {
  const date = new Date(period.settledAt || period.endDate);
  if (Number.isNaN(date.getTime())) return 'Chưa xác định tháng';
  const parts = new Intl.DateTimeFormat('vi-VN', { ...dateOptions, month: '2-digit', year: 'numeric' }).formatToParts(date);
  return `${parts.find((part) => part.type === 'month')?.value}/${parts.find((part) => part.type === 'year')?.value}`;
}

export function previousMonth(month: string) {
  const [m, y] = month.split('/').map(Number);
  if (!m || !y) return null;
  return m === 1 ? `12/${y - 1}` : `${String(m - 1).padStart(2, '0')}/${y}`;
}

function leaders(scores: Map<string, number>, names: Map<string, string>, unit: (n: number) => string) {
  const max = Math.max(0, ...scores.values());
  const winners = [...scores].filter(([, score]) => score === max);
  return {
    name: winners.map(([id]) => names.get(id) || 'Thành viên cũ').join(' · '),
    detail: (winners.length > 1 ? 'Đồng hạng · Mỗi người ' : '') + unit(max),
  };
}

// Periods arrive newest first. Use the latest archived name within this selection.
export function buildWrapped(periods: SettlementPeriod[], members: Member[], previous: SettlementPeriod[] = []) {
  const names = new Map<string, string>();
  const paid = new Map<string, number>();
  const joined = new Map<string, number>();
  const categories = new Map<string, number>();
  let total = 0;
  let count = 0;
  for (const period of periods) {
    const group = period.members?.length ? period.members : members;
    for (const m of group) if (!names.has(m.id)) names.set(m.id, m.name);
    for (const e of period.expenses) {
      total += e.amount;
      count++;
      paid.set(e.payerId, (paid.get(e.payerId) || 0) + e.amount);
      const label = (CATEGORIES_CONFIG[e.category] || CATEGORIES_CONFIG.OTHER).label;
      categories.set(label, (categories.get(label) || 0) + e.amount);
      const ids = e.beneficiaryIds?.length ? e.beneficiaryIds : group.map(m => m.id);
      for (const id of new Set(ids)) joined.set(id, (joined.get(id) || 0) + 1);
    }
  }
  if (!count) return null;

  const before = previous.flatMap(p => p.expenses).reduce((sum, e) => sum + e.amount, 0);
  const delta = before ? (total - before) / before : null;
  const change = delta === null ? null : delta === 0 ? 'Bằng tháng trước'
    : `${delta > 0 ? 'Tăng' : 'Giảm'} ${Math.abs(delta).toLocaleString('vi-VN', { style: 'percent', maximumFractionDigits: 1 })} so với tháng trước`;
  const max = Math.max(...categories.values());
  const top = [...categories].filter(([, amount]) => amount === max);
  return {
    total, count, change, periods: periods.length,
    awards: [
      { title: 'Người chi nhiều nhất', ...leaders(paid, names, n => `đã chi ${formatVND(n)}`) },
      { title: 'Gương mặt thân quen', ...leaders(joined, names, n => `góp mặt trong ${n} khoản chi`) },
      { title: 'Danh mục chi nhiều nhất', name: top.map(([label]) => label).join(' · '),
        detail: (top.length > 1 ? 'Mỗi danh mục ' : '') + formatVND(max) },
    ],
  };
}

export type WrappedStats = NonNullable<ReturnType<typeof buildWrapped>>;
