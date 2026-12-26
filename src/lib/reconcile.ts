import type { GroupState } from '@/types';

// JSONB reorders keys. Do not treat object key order as user edits.
export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  // Optional fields (e.g. note) disappear in transit if their value is undefined.
  const keys = Object.keys(left).filter(k => left[k] !== undefined);
  return keys.length === Object.keys(right).filter(k => right[k] !== undefined).length &&
    keys.every(k => Object.hasOwn(right, k) && equal(left[k], right[k]));
}

export function losesRecords(local: GroupState, remote: GroupState) {
  const ids = new Set([...remote.expenses, ...remote.history.flatMap(p => p.expenses)].map(e => e.id));
  const removed = new Set(remote.deletedExpenseIds);
  return local.expenses.some(e => !ids.has(e.id) && !removed.has(e.id)) ||
    local.history.some(p => !remote.history.some(r => r.id === p.id));
}

// Three-way reconciliation. Never infer deletion from an unversioned list.
// Settlement, payment and membership changes affect how balances are computed.
export function reconcile(base: GroupState | undefined, local: GroupState, remote: GroupState): GroupState | null {
  if (equal(local, remote)) return remote;
  if (!base || losesRecords(base, remote)) return null;
  if (equal(base, remote)) return local;
  if (equal(base, local)) return remote;
  const protectedKeys = ['history', 'carriedDebts', 'payments', 'paidDebts', 'settlementMode'] as const;
  if (protectedKeys.some(key => !equal(base[key], local[key]) || !equal(base[key], remote[key]))) return null;
  if ([local, remote].some(s => !equal(s.members.map(m => m.id), base.members.map(m => m.id)))) return null;

  const merged = { ...remote };
  for (const key of Object.keys(local) as (keyof GroupState)[]) {
    if (key === 'expenses' || key === 'deletedExpenseIds' || equal(local[key], base[key])) continue;
    if (!equal(remote[key], base[key]) && !equal(remote[key], local[key])) return null;
    Object.assign(merged, { [key]: local[key] });
  }

  if (local.deletedExpenseIds || remote.deletedExpenseIds) {
    merged.deletedExpenseIds = [...new Set([...(remote.deletedExpenseIds || []), ...(local.deletedExpenseIds || [])])];
  }

  const byId = (s: GroupState) => new Map(s.expenses.map(e => [e.id, e]));
  const original = byId(base), mine = byId(local), theirs = byId(remote);
  const ids = new Set([...mine.keys(), ...theirs.keys()]);
  merged.expenses = [];
  for (const id of ids) {
    const a = mine.get(id), b = theirs.get(id), before = original.get(id);
    if (!equal(a, before) && !equal(b, before) && !equal(a, b)) return null;
    const chosen = equal(a, before) ? b : a;
    if (chosen) merged.expenses.push(chosen);
  }
  // Keep new remote entries above the older list, without sorting by expense date.
  const remoteOnly = merged.expenses.filter(e => !mine.has(e.id));
  merged.expenses = [...remoteOnly, ...merged.expenses.filter(e => mine.has(e.id))];
  return merged;
}
