/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS test harness. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Load the real TypeScript modules with isolated browser storage and mocked I/O.
function fixture(overrides = {}) {
  const values = new Map();
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const context = vm.createContext({
    console, localStorage, crypto: require("node:crypto").webcrypto, URLSearchParams, process: { env: {} },
    window: { location: { search: '' }, addEventListener() {}, removeEventListener() {} },
    document: { addEventListener() {}, removeEventListener() {} },
    setTimeout() {},
    ...overrides.globals,
  });
  const cache = new Map();
  function load(filename) {
    filename = path.resolve(filename);
    if (cache.has(filename)) return cache.get(filename).exports;
    const loadedModule = { exports: {} };
    cache.set(filename, loadedModule);
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2017, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const localRequire = (name) => {
      if (name in (overrides.modules || {})) return overrides.modules[name];
      if (name.startsWith('@/components/')) return new Proxy({}, { get: (_, key) => key });
      if (name.startsWith('@/')) return load(path.resolve('src', name.slice(2)) + '.ts');
      if (name.startsWith('.')) return load(path.resolve(path.dirname(filename), name) + '.ts');
      return require(name);
    };
    vm.runInContext(`(function(require, module, exports) { ${code}\n})`, context)(localRequire, loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  return { load, localStorage };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('paid status and archived expenses survive reload, with fresh status for the next period', () => {
  const { load } = fixture();
  const storage = load('src/lib/storage.ts');
  const { calculateDebtsByMode } = load('src/lib/settlement-algorithm.ts');
  const state = structuredClone(storage.INITIAL_STATE);
  state.expenses = [{ id: 'expense', title: 'Dinner', amount: 400, payerId: state.members[0].id,
    beneficiaryIds: state.members.map((m) => m.id), category: 'FOOD', date: '2026-09-27' }];
  const debt = calculateDebtsByMode(state.members, state.expenses, 'PAIRWISE')[0];
  state.paidDebts = { [debt.id]: { amount: debt.amount, paidAt: '2026-09-27T00:00:00Z' } };
  storage.saveState(state);
  assert.equal(storage.getInitialState().paidDebts[debt.id].amount, debt.amount);
  storage.archiveCurrentPeriod(storage.getInitialState(), 'September');
  const reloaded = storage.getInitialState();
  const archivedName = reloaded.history[0].members[0].name;
  reloaded.members[0].name = 'Renamed member';
  assert.equal(reloaded.history[0].members[0].name, archivedName);
  assert.equal(reloaded.expenses.length, 0);
  assert.equal(reloaded.history[0].expenses.length, 1);
  assert.equal(reloaded.history[0].debts.find((d) => d.fromMemberId === debt.fromMemberId && d.isPaid).isPaid, true);
  assert.equal(Object.keys(reloaded.paidDebts).length, 0);
  state.paidDebts[debt.id].amount += 1;
  assert.ok(storage.archiveCurrentPeriod(state, 'Changed amount').history[0].debts.some((d) => !d.isPaid));
});

test('history renders months newest first, archived member names, old periods and month filtering', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const members = [{ id: 'a', name: 'Current name' }, { id: 'b', name: 'Receiver' }];
  const period = {
    id: 'september', title: 'September archive', startDate: '2026-09-01', endDate: '2026-09-30',
    settledAt: '2026-09-30T10:00:00Z', totalAmount: 100, status: 'COMPLETED',
    members: [{ id: 'a', name: 'Archived name' }, members[1]],
    expenses: [{ id: 'e', title: 'Dinner', amount: 100, payerId: 'a', beneficiaryIds: ['a', 'b'], date: '2026-09-01' }],
    debts: [{ id: 'd', fromMemberId: 'a', toMemberId: 'b', amount: 50, isPaid: true }],
  };
  const oldPeriod = { ...period, id: 'august', title: 'August archive', members: undefined,
    settledAt: undefined, endDate: '2026-08-31', debts: [] };
  const { load } = fixture();
  const History = load('src/components/SettlementHistory.tsx').SettlementHistory;
  const html = renderToStaticMarkup(React.createElement(History, { history: [oldPeriod, period], members }));
  assert.ok(html.indexOf('September archive') < html.indexOf('August archive'));
  assert.ok(html.includes('Archived name'));
  assert.ok(html.includes('Current name'));
  assert.ok(html.includes('Đã trả'));
  assert.ok(html.includes('href="/"'));
  const filtered = fixture({ modules: { react: { ...React, useState: () => ['09/2026', () => {}] } } });
  const FilteredHistory = filtered.load('src/components/SettlementHistory.tsx').SettlementHistory;
  const filteredHtml = renderToStaticMarkup(React.createElement(FilteredHistory, { history: [oldPeriod, period], members }));
  assert.ok(filteredHtml.includes('September archive'));
  assert.ok(!filteredHtml.includes('August archive'));
  const emptyHtml = renderToStaticMarkup(React.createElement(History, { history: [], members }));
  assert.ok(emptyHtml.includes('Chưa có kỳ chốt sổ nào'));
});

test('cloud writes are ordered and a successful API write does not write through the SDK again', async () => {
  const writes = [];
  let finishFirst;
  let sdkCalls = 0;
  const { load, localStorage } = fixture({ modules: {
    '@supabase/supabase-js': { createClient: () => { sdkCalls++; throw new Error('Unexpected SDK fallback'); } },
  }, globals: { fetch: async (_, request) => {
    writes.push(JSON.parse(request.body).state);
    if (writes.length === 1) await new Promise((resolve) => { finishFirst = resolve; });
    return { ok: true, json: async () => ({ success: true, updatedAt: '2026-12-01T00:00:00Z' }) };
  } } });
  localStorage.setItem('EQUIPAY_SUPABASE_CONFIG_V1', JSON.stringify({ url: 'https://example.test', anonKey: 'test' }));
  const { pushCloudState } = load('src/lib/supabase.ts');
  const first = pushCloudState({ version: 1 }, null);
  const second = pushCloudState({ version: 2 }, '2026-12-01T00:00:00Z');
  await flush();
  assert.equal(writes.length, 1);
  finishFirst();
  assert.equal((await first).source, 'server_api');
  assert.equal((await second).success, true);
  assert.deepEqual(writes.map((s) => s.version), [1, 2]);
  assert.equal(sdkCalls, 0);
});

test('individual payments reset only the paid debt and new spending starts from the remaining balance', () => {
  const { load } = fixture();
  const storage = load('src/lib/storage.ts');
  const { calculateDebtsByMode, calculateBalances, recordDebtPayment, getRecordedPayments } = load('src/lib/settlement-algorithm.ts');
  const state = structuredClone(storage.INITIAL_STATE);
  const [a, b, c, d] = state.members;
  state.expenses = [{ id: 'meal', title: 'Meal', amount: 400, payerId: a.id,
    beneficiaryIds: [a.id, b.id, c.id, d.id], category: 'FOOD', date: '2026-10-14' }];
  const debtsOf = (s) => calculateDebtsByMode(s.members, s.expenses, s.settlementMode, getRecordedPayments(s));
  const bDebt = debtsOf(state).find((debt) => debt.fromMemberId === b.id);
  const paid = recordDebtPayment(state, bDebt);
  assert.equal(debtsOf(paid).length, 2);
  assert.ok(!debtsOf(paid).some((debt) => debt.fromMemberId === b.id));
  assert.equal(debtsOf(paid).find((debt) => debt.fromMemberId === c.id).amount, 100);
  assert.equal(recordDebtPayment(paid, bDebt), paid, 'double clicks do not record another transfer');
  storage.saveState(paid);
  assert.equal(debtsOf(storage.getInitialState()).length, 2);
  const next = { ...paid, expenses: [...paid.expenses, { ...state.expenses[0], id: 'new-meal', amount: 80 }] };
  assert.equal(debtsOf(next).find((debt) => debt.fromMemberId === b.id).amount, 20);
  assert.equal(debtsOf(next).find((debt) => debt.fromMemberId === c.id).amount, 120);
  assert.equal(calculateBalances(next.members, next.expenses, next.payments)[b.id].netBalance, -20);
  assert.equal(next.expenses.reduce((sum, expense) => sum + expense.amount, 0), 480);
  const second = recordDebtPayment(next, debtsOf(next).find((debt) => debt.fromMemberId === b.id));
  assert.equal(second.payments.length, 2);
  assert.ok(!debtsOf(second).some((debt) => debt.fromMemberId === b.id));
  const optimal = { ...state, settlementMode: 'OPTIMAL' };
  assert.equal(debtsOf(recordDebtPayment(optimal, debtsOf(optimal)[0])).length, 2);
  const multiple = { ...state, expenses: [...state.expenses, {
    ...state.expenses[0], id: 'other-creditor', payerId: c.id, beneficiaryIds: [b.id], amount: 60,
  }] };
  const onePaid = recordDebtPayment(multiple, debtsOf(multiple).find((debt) => debt.fromMemberId === b.id && debt.toMemberId === a.id));
  assert.equal(debtsOf(onePaid).find((debt) => debt.fromMemberId === b.id).amount, 60);
  const fractional = { ...state, expenses: [{ ...state.expenses[0], amount: 101, beneficiaryIds: [a.id, b.id] }] };
  assert.equal(debtsOf(recordDebtPayment(fractional, debtsOf(fractional)[0])).length, 0);
  const reversed = { ...paid, expenses: [...paid.expenses, {
    ...state.expenses[0], id: 'reverse', payerId: b.id, beneficiaryIds: [a.id], amount: 30,
  }] };
  assert.equal(debtsOf(reversed).find((debt) => debt.fromMemberId === a.id && debt.toMemberId === b.id).amount, 30);
});

test('HTTP failures are reported without an unconditional SDK fallback', async () => {
  let calls = 0;
  const { load, localStorage } = fixture({
    globals: { fetch: async () => ({ ok: false, status: 500 }) },
    modules: { '@supabase/supabase-js': { createClient: () => ({
      from: () => ({ upsert: async () => { calls++; return { error: null }; } }),
    }) } },
  });
  localStorage.setItem('EQUIPAY_SUPABASE_CONFIG_V1', JSON.stringify({ url: 'https://example.test', anonKey: 'test' }));
  const result = await load('src/lib/supabase.ts').pushCloudState({}, null);
  assert.equal(result.success, false);
  assert.match(result.error, /500/);
  assert.equal(calls, 0);
});

test('page persists payments, undo and archive through the common sync path; pending changes survive remount', async () => {
  let hooks = [], index = 0, effects = [], mounted = false;
  const react = {
    useCallback(callback) { return callback; },
    useState(initial) {
      const slot = index++;
      if (!(slot in hooks)) hooks[slot] = initial;
      return [hooks[slot], (value) => { hooks[slot] = typeof value === 'function' ? value(hooks[slot]) : value; }];
    },
    useRef(initial) {
      const slot = index++;
      if (!(slot in hooks)) hooks[slot] = { current: initial };
      return hooks[slot];
    },
    useEffect(effect) { if (!mounted) effects.push(effect); },
  };
  const writes = [];
  let fetchCount = 0;
  let online = false;
  let allowUndo = false;
  const { load } = fixture({ globals: { confirm: () => allowUndo }, modules: {
    react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '@/lib/auth-crypto': { isPasswordHashed: () => true },
    '@/lib/supabase': {
      fetchCloudState: async () => { fetchCount++; return { state: null, error: 'offline' }; },
      pushCloudState: async (state) => { writes.push(state); return { success: online, updatedAt: online ? '2026-12-01T00:00:00Z' : undefined, error: online ? undefined : 'offline' }; },
      subscribeToCloudChanges: () => null,
    },
  } });
  const storage = load('src/lib/storage.ts');
  const initial = structuredClone(storage.INITIAL_STATE);
  initial.expenses = [{ id: 'expense', title: 'Dinner', amount: 400, payerId: initial.members[0].id,
    beneficiaryIds: initial.members.map((m) => m.id), category: 'FOOD', date: '2026-09-27' }];
  storage.persistCopy({ state: initial, version: "2026-11-01T00:00:00Z", pending: false });
  storage.setCurrentUser(initial.users[0]);
  const Home = load('src/components/EquiPayApp.tsx').default;
  const render = () => { index = 0; const tree = Home(); mounted = true; return tree; };
  const find = (tree, name) => {
    if (!tree || typeof tree !== 'object') return;
    if (tree.type === name) return tree.props;
    for (const child of [tree.props?.children].flat()) {
      const found = find(child, name);
      if (found) return found;
    }
  };
  render(); effects.forEach((effect) => effect()); await flush();
  find(render(), 'TabNavigation').onTabChange('PAYMENT');
  const debt = load('src/lib/settlement-algorithm.ts').calculateDebtsByMode(initial.members, initial.expenses, 'PAIRWISE')[0];
  find(render(), 'PaymentTab').onTogglePaid(debt); await flush();
  assert.equal(storage.getInitialState().payments[0].amount, debt.amount);
  assert.equal(writes.at(-1).payments[0].amount, debt.amount);
  assert.equal(storage.hasPendingSync(), true);
  // Simulate reload with the same localStorage and a fresh component instance.
  hooks = []; effects = []; mounted = false;
  render(); effects.forEach((effect) => effect()); await flush();
  assert.equal(fetchCount, 1, 'pending local state is retried before fetching stale cloud state');
  find(render(), 'TabNavigation').onTabChange('PAYMENT');
  assert.equal(find(render(), 'PaymentTab').state.payments[0].amount, debt.amount);
  find(render(), 'PaymentTab').onTogglePaid(debt); await flush();
  assert.equal(storage.getInitialState().payments.length, 1);
  const paymentId = storage.getInitialState().payments[0].id;
  find(render(), 'PaymentHistory').onUndoPayment(paymentId); await flush();
  assert.equal(storage.getInitialState().payments[0].undoneAt, undefined, 'cancel keeps the payment');
  allowUndo = true;
  find(render(), 'PaymentHistory').onUndoPayment(paymentId); await flush();
  assert.ok(storage.getInitialState().payments[0].undoneAt);
  assert.ok(writes.at(-1).payments[0].undoneAt, 'undo is sent to cloud');
  const algorithm = load('src/lib/settlement-algorithm.ts');
  assert.equal(algorithm.getRecordedPayments(storage.getInitialState()).length, 0);
  find(render(), 'PaymentHistory').onUndoPayment(paymentId); await flush();
  assert.equal(storage.getInitialState().payments.length, 1, 'repeated undo is harmless');
  find(render(), 'PaymentTab').onTogglePaid(debt); await flush();
  assert.equal(storage.getInitialState().payments.length, 2, 'paying again preserves the undo record');
  find(render(), 'PaymentTab').onArchivePeriod('September'); await flush();
  assert.equal(writes.at(-1).expenses.length, 0);
  assert.equal(writes.at(-1).history.length, 1);
  assert.equal(writes.at(-1).carriedDebts.length, 2, 'unpaid debts are sent to cloud with the archive');
  assert.equal(storage.getInitialState().carriedDebts.length, 2);
  assert.equal(storage.getInitialState().history[0].title, 'September');
  online = true;
  hooks = []; effects = []; mounted = false;
  render(); effects.forEach((effect) => effect()); await flush();
  assert.equal(writes.at(-1).expenses.length, 0);
  assert.equal(storage.hasPendingSync(), false, 'successful retry clears pending changes');
  assert.equal(fetchCount, 1);
});


test('undo restores only the selected payment after new expenses and preserves other members', () => {
  const { load } = fixture();
  const storage = load('src/lib/storage.ts');
  const { calculateDebtsByMode, getRecordedPayments, recordDebtPayment, undoDebtPayment } = load('src/lib/settlement-algorithm.ts');
  for (const mode of ['PAIRWISE', 'OPTIMAL']) {
    let state = structuredClone(storage.INITIAL_STATE);
    state.settlementMode = mode;
    const [a, b, c] = state.members;
    const expense = { id: 'meal', title: 'Meal', amount: 400, payerId: a.id,
      beneficiaryIds: state.members.map((m) => m.id), category: 'FOOD', date: '2026-10-14' };
    state.expenses = [expense];
    const debts = (s) => calculateDebtsByMode(s.members, s.expenses, s.settlementMode, getRecordedPayments(s));
    state = recordDebtPayment(state, debts(state).find((d) => d.fromMemberId === b.id));
    const firstId = state.payments[0].id;
    state = recordDebtPayment(state, debts(state).find((d) => d.fromMemberId === c.id));
    state = { ...state, expenses: [...state.expenses, { ...expense, id: 'later', amount: 80 }] };
    state = undoDebtPayment(state, firstId);
    assert.equal(debts(state).find((d) => d.fromMemberId === b.id).amount, 120);
    assert.equal(debts(state).find((d) => d.fromMemberId === c.id).amount, 20);
    assert.equal(state.expenses.length, 2);
    assert.equal(getRecordedPayments(state).length, 1);
    assert.equal(undoDebtPayment(state, firstId), state);
    assert.equal(undoDebtPayment(state, 'missing'), state);
    storage.saveState(state);
    assert.equal(debts(storage.getInitialState()).find((d) => d.fromMemberId === b.id).amount, 120);
  }
  const legacy = structuredClone(storage.INITIAL_STATE);
  const [a, b] = legacy.members;
  legacy.paidDebts = { [`debt_${b.id}_${a.id}`]: { amount: 100, paidAt: '2026-10-14' } };
  const undone = undoDebtPayment(legacy, getRecordedPayments(legacy)[0].id);
  assert.equal(getRecordedPayments(undone).length, 0);
  assert.equal(Object.keys(undone.paidDebts).length, 0);
  assert.ok(undone.payments[0].undoneAt);
});

test('payment history renders review, undo actions, timestamps and undone records', () => {
  const { load } = fixture();
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const PaymentHistory = load('src/components/PaymentHistory.tsx').PaymentHistory;
  const members = [{ id: 'a', name: 'An' }, { id: 'b', name: 'Binh' }];
  const payments = [{ id: 'one', fromMemberId: 'a', toMemberId: 'b', amount: 100,
    paidAt: '2026-10-14T10:00:00Z', isPaid: true },
    { id: 'two', fromMemberId: 'a', toMemberId: 'b', amount: 20,
      paidAt: '2026-10-14T11:00:00Z', undoneAt: '2026-10-14T12:00:00Z', isPaid: true }];
  const html = renderToStaticMarkup(React.createElement(PaymentHistory, { members, payments, onUndoPayment() {} }));
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.ok(html.includes('Đã hoàn tác'));
  assert.ok(html.includes('14/10/2026'));
  assert.ok(html.includes('An'));
  assert.ok(html.includes('Binh'));
  const empty = renderToStaticMarkup(React.createElement(PaymentHistory, { members, payments: [] }));
  assert.ok(empty.includes('Chưa có khoản nào'));
});


test('closing carries only unpaid balances across multiple periods without counting them as spending', () => {
  const { load } = fixture();
  const storage = load('src/lib/storage.ts');
  const algo = load('src/lib/settlement-algorithm.ts');
  for (const mode of ['PAIRWISE', 'OPTIMAL']) {
    let state = structuredClone(storage.INITIAL_STATE);
    state.settlementMode = mode;
    const [a, b, c] = state.members;
    const expense = { id: 'oct-meal', title: 'Meal', amount: 400, payerId: a.id,
      beneficiaryIds: state.members.map((m) => m.id), category: 'FOOD', date: '2026-10-14' };
    state.expenses = [expense];
    const debts = (s) => algo.calculateDebtsByMode(s.members, s.expenses, s.settlementMode, algo.getRecordedPayments(s), s.carriedDebts);
    state = algo.recordDebtPayment(state, debts(state).find((debt) => debt.fromMemberId === c.id));
    const closed = storage.archiveCurrentPeriod(state, 'October');
    assert.equal(closed.expenses.length, 0);
    assert.equal(closed.payments.length, 0);
    assert.equal(closed.history[0].totalAmount, 400);
    assert.equal(closed.carriedDebts.reduce((sum, debt) => sum + debt.amount, 0), 200);
    assert.equal(debts(closed).find((debt) => debt.fromMemberId === b.id).amount, 100);
    assert.ok(!debts(closed).some((debt) => debt.fromMemberId === c.id));
    assert.equal(storage.archiveCurrentPeriod(closed, 'Duplicate'), closed);
    assert.equal(debts(storage.getInitialState()).length, 2);
    const historical = JSON.stringify(closed.history);
    state = { ...closed, expenses: [{ ...expense, id: 'nov-meal', amount: 80 }] };
    const nextDebt = debts(state).find((debt) => debt.fromMemberId === b.id);
    assert.equal(nextDebt.amount, 120);
    assert.equal(algo.calculateBalances(state.members, state.expenses, [], state.carriedDebts)[b.id].netBalance, -120);
    if (mode === 'PAIRWISE') {
      const split = algo.splitDebtSources(state, nextDebt);
      assert.equal(split.previousAmount, 100);
      assert.equal(split.currentAmount, 20);
    }
    const paid = algo.recordDebtPayment(state, nextDebt);
    assert.ok(!debts(paid).some((debt) => debt.fromMemberId === b.id));
    const undone = algo.undoDebtPayment(paid, paid.payments[0].id);
    assert.equal(debts(undone).find((debt) => debt.fromMemberId === b.id).amount, 120);
    assert.equal(JSON.stringify(undone.history), historical);
    const november = storage.archiveCurrentPeriod(undone, 'November');
    assert.equal(november.history[0].totalAmount, 80);
    assert.equal(november.history[0].payments.length, 1);
    assert.ok(november.history[0].payments[0].undoneAt);
    assert.equal(debts(november).find((debt) => debt.fromMemberId === b.id).amount, 120);
    if (mode === 'PAIRWISE') {
      const sources = november.carriedDebts.find((debt) => debt.fromMemberId === b.id).sources;
      assert.equal(sources[0].title, 'October');
      assert.equal(sources[0].amount, 100);
      assert.equal(sources[1].title, 'November');
      assert.equal(sources[1].amount, 20);
    }
    state = november;
    for (const debt of debts(november)) state = algo.recordDebtPayment(state, debt);
    const settled = storage.archiveCurrentPeriod(state, 'December');
    assert.equal(settled.history[0].totalAmount, 0);
    assert.equal(debts(settled).length, 0);
    assert.equal(settled.carriedDebts.length, 0);
  }
});

test('carry source allocation offsets old debt first and preserves one-dong optimized debt', () => {
  const { load } = fixture();
  const storage = load('src/lib/storage.ts');
  const algo = load('src/lib/settlement-algorithm.ts');
  let state = structuredClone(storage.INITIAL_STATE);
  const [a, b] = state.members;
  state.expenses = [{ id: 'old', title: 'Old', amount: 100, payerId: a.id, beneficiaryIds: [b.id], category: 'FOOD', date: '2026-10-14' }];
  state = storage.archiveCurrentPeriod(state, 'October');
  state.expenses = [{ id: 'reverse', title: 'Reverse', amount: 40, payerId: b.id, beneficiaryIds: [a.id], category: 'FOOD', date: '2026-11-14' }];
  const closing = algo.getClosingDebts(state, 'nov', 'November');
  assert.equal(closing[0].amount, 60);
  assert.equal(closing[0].sources[0].title, 'October');
  assert.equal(closing[0].sources[0].amount, 60);
  state.expenses[0].amount = 130;
  const reversed = algo.getClosingDebts(state, 'nov', 'November');
  assert.equal(reversed[0].fromMemberId, a.id);
  assert.equal(reversed[0].amount, 30);
  assert.equal(reversed[0].sources[0].title, 'November');
  state.expenses = [];
  state.carriedDebts[0].amount = 1;
  assert.equal(algo.calculateDebtsByMode(state.members, [], 'OPTIMAL', [], state.carriedDebts)[0].amount, 1);
});


test('close-period button previews totals and only archives after explicit confirmation', () => {
  let slots = [], index = 0, archives = 0;
  const react = {
    useState(initial) { const key = index++; if (!(key in slots)) slots[key] = initial;
      return [slots[key], (value) => { slots[key] = value; }]; },
    useRef(initial) { return { current: initial }; },
  };
  const { load } = fixture({ modules: {
    react, 'canvas-confetti': () => {}, 'html-to-image': {},
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
  } });
  const state = structuredClone(load('src/lib/storage.ts').INITIAL_STATE);
  state.expenses = [{ id: 'meal', title: 'Meal', amount: 400, payerId: state.members[0].id,
    beneficiaryIds: state.members.map((m) => m.id), category: 'FOOD', date: '2026-10-14' }];
  const PaymentTab = load('src/components/tabs/PaymentTab.tsx').PaymentTab;
  const render = () => { index = 0; return PaymentTab({ state, currentUser: null, isAdminUnlocked: true,
    onArchivePeriod() { archives++; }, onTogglePaid() {}, onUnlockAdmin() {} }); };
  const textOf = (node) => typeof node === 'string' ? node : [node?.props?.children].flat().map((child) => child && textOf(child)).join('');
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat()) { const found = find(child, predicate); if (found) return found; }
  };
  const button = (tree, label) => find(tree, (node) => node.type === 'button' && textOf(node).includes(label));
  button(render(), 'Chốt sổ &').props.onClick();
  assert.equal(archives, 0);
  assert.ok(find(render(), (node) => node.props?.role === 'dialog'));
  assert.ok(find(render(), (node) => node.type === 'PeriodSummary'));
  button(render(), 'Quay lại').props.onClick();
  assert.equal(archives, 0);
  assert.ok(!find(render(), (node) => node.props?.role === 'dialog'));
  button(render(), 'Chốt sổ &').props.onClick();
  button(render(), 'Xác nhận chốt & chuyển nợ').props.onClick();
  assert.equal(archives, 1);
  state.expenses = [];
  assert.equal(button(render(), 'Chốt sổ &').props.disabled, true);
});

test('Wrapped groups by Vietnam closing month and compares consecutive months only', () => {
  const { monthOf, previousMonth, buildWrapped } = fixture().load('src/lib/wrapped.ts');
  assert.equal(monthOf({ settledAt: '2026-12-31T17:00:00Z' }), '01/2027');
  assert.equal(previousMonth('01/2027'), '12/2026');
  assert.equal(previousMonth('11/2026'), '10/2026');
  const members = [{ id: 'a', name: 'An' }, { id: 'b', name: 'Bình' }];
  const expense = { payerId: 'a', category: 'LAUNDRY', amount: 50000, beneficiaryIds: ['a', 'b'] };
  const p = { expenses: [expense], members, payments: [{ amount: 80000 }], carriedDebts: [{ amount: 99999 }] };
  const old = { expenses: [{ ...expense, amount: 30000, category: 'FOOD', payerId: 'b' }] };
  const stats = buildWrapped([p, old], members, [p]);
  assert.equal(stats.total, 80000);
  assert.equal(stats.count, 2);
  assert.equal(stats.change, 'Tăng 60% so với tháng trước');
  assert.equal(stats.awards[0].name, 'An');
  assert.equal(stats.awards[1].name, 'An · Bình');
  assert.equal(stats.awards[2].name, 'Giặt sấy');
  assert.equal(buildWrapped([p], [{ id: 'a', name: 'New' }]).awards[0].name, 'An');
  assert.equal(buildWrapped([p], [], [{ expenses: [] }]).change, null);
  assert.equal(buildWrapped([{ ...p, expenses: [] }], members), null);
});

const v1 = '2026-01-01T00:00:00.001Z';
const v2 = '2026-01-01T00:00:00.002Z';
const v3 = '2026-01-01T00:00:00.003Z';

function syncFixture(transport) {
  const { load, localStorage } = fixture({
    modules: { '@/lib/supabase': transport },
    globals: { confirm: () => true },
  });
  const storage = load('src/lib/storage.ts');
  const { SyncSession } = load('src/lib/sync-session.ts');
  const base = structuredClone(storage.INITIAL_STATE);
  base.expenses = [{ id: 'old', amount: 10, beneficiaryIds: ['a'] }];
  const notices = [];
  const open = () => new SyncSession(storage.loadCopy(), () => {}, n => notices.push(n), async s => s);
  storage.persistCopy({ state: base, version: v1, pending: false });
  return { base, storage, localStorage, open, notices };
}

test('stale device adds an expense without undoing a newer split or dropping remote additions', async () => {
  const writes = [];
  const { open, base, storage } = syncFixture({
    pushCloudState: async (state, version) => {
      writes.push({ state, version });
      return version === v1 ? { conflict: true } : { success: true, updatedAt: v3 };
    },
    fetchCloudState: async () => ({ updatedAt: v2, state: { ...base, expenses: [
      { id: 'new' }, { ...base.expenses[0], beneficiaryIds: ['a', 'b'] },
    ] } }),
  });
  const tab = open();
  tab.edit({ ...base, expenses: [{ id: 'mine' }, ...base.expenses] });
  await flush();
  assert.deepEqual(writes.map(w => w.version), [v1, v2]);
  const saved = storage.loadCopy();
  assert.equal(saved.version, v3);
  assert.equal(saved.pending, false);
  assert.equal(saved.state.expenses.map(e => e.id).join(), 'new,mine,old');
  assert.equal(saved.state.expenses[2].beneficiaryIds.join(), 'a,b');
});

test('concurrent edits to one expense stay local across reload until explicit backed-up resolution', async () => {
  const { open, base, storage, localStorage, notices } = syncFixture({
    pushCloudState: async () => ({ conflict: true }),
    fetchCloudState: async () => ({ updatedAt: v2, state: { ...base, expenses: [{ id: 'old', amount: 20 }] } }),
  });
  const tab = open();
  tab.edit({ ...base, expenses: [{ id: 'old', amount: 30 }] });
  await flush();
  tab.stop();
  const next = open();
  await next.refresh();
  assert.ok(notices.at(-1).conflict);
  assert.ok(storage.hasPendingSync());
  assert.equal(storage.getInitialState().expenses[0].amount, 30);
  await next.useCloud();
  assert.equal(storage.getInitialState().expenses[0].amount, 20);
  assert.equal(JSON.parse(localStorage.getItem('EQUIPAY_BEFORE_SYNC')).expenses[0].amount, 30);
});

test('a late GET cannot erase an edit, even when its POST is offline', async () => {
  let finish;
  const { open, base, storage } = syncFixture({
    fetchCloudState: () => new Promise(resolve => { finish = resolve; }),
    pushCloudState: async () => ({ success: false }),
  });
  const tab = open();
  const running = tab.refresh();
  tab.edit({ ...base, expenses: [{ id: 'draft' }, ...base.expenses] });
  finish({ updatedAt: v2, state: base });
  await running;
  assert.ok(storage.hasPendingSync());
  assert.equal(storage.getInitialState().expenses[0].id, 'draft');
});

test('a second edit during POST uses the acknowledged version, not the previous base', async () => {
  let finish;
  const versions = [];
  const { open, base, storage } = syncFixture({
    pushCloudState: async (_, version) => {
      versions.push(version);
      if (version === v1) return new Promise(resolve => { finish = resolve; });
      return { success: true, updatedAt: v3 };
    },
  });
  const tab = open();
  tab.edit({ ...base, groupName: 'one' });
  tab.edit({ ...base, groupName: 'two' });
  finish({ success: true, updatedAt: v2 });
  await flush();
  assert.deepEqual(versions, [v1, v2]);
  assert.equal(storage.loadCopy().state.groupName, 'two');
  assert.equal(storage.loadCopy().version, v3);
});

test('stale or truncated snapshots are refused; explicit deletion and archiving are respected', async () => {
  let remote;
  const { open, base, storage, notices } = syncFixture({ fetchCloudState: async () => remote });
  const tab = open();
  remote = { state: { ...base, groupName: 'obsolete' }, updatedAt: '2025-01-01T00:00:00Z' };
  await tab.refresh();
  assert.equal(storage.getInitialState().groupName, base.groupName);
  remote = { state: { ...base, expenses: [] }, updatedAt: v2 };
  await tab.refresh();
  assert.ok(notices.at(-1).conflict);
  assert.equal(storage.getInitialState().expenses.length, 1);
  remote.state.deletedExpenseIds = ['old'];
  await tab.refresh();
  assert.equal(storage.getInitialState().expenses.length, 0);
  const { losesRecords, reconcile } = fixture().load('src/lib/reconcile.ts');
  const closed = { ...base, expenses: [], history: [{ id: 'closed', expenses: base.expenses }] };
  assert.equal(losesRecords(base, closed), false);
  assert.equal(reconcile(base, { ...base, expenses: [...base.expenses, { id: 'extra' }] }, closed), null);
});

test('a lost POST response is acknowledged on retry without duplicating an expense', async () => {
  let saved, n = 0;
  const { base, open, storage } = syncFixture({
    pushCloudState: async state => { saved = state; return ++n === 1 ? { success: false } : { conflict: true }; },
    fetchCloudState: async () => ({ updatedAt: v2, state: saved }),
  });
  const tab = open();
  tab.edit({ ...base, expenses: [...base.expenses, { id: 'new' }] });
  await flush();
  assert.ok(storage.hasPendingSync());
  await open().refresh();
  assert.equal(storage.getInitialState().expenses.length, 2);
  assert.equal(storage.hasPendingSync(), false);
  assert.equal(n, 2);
});

test('sync route requires a version, inserts only if absent, and rejects a stale writer before mirrors', async () => {
  let current = null, mirrored = 0;
  const table = {
    insert(row) { return this.request(row, true); },
    update(row) { return this.request(row, false); },
    request(row, create) {
      const filters = {};
      return {
        eq(key, value) { filters[key] = value; return this; },
        select(column) { assert.equal(column, 'updated_at'); return this; },
        async maybeSingle() {
          if (create && current) return { error: { code: '23505' } };
          if (!create) {
            assert.equal(filters.id, 'default_group');
            if (filters.updated_at !== current?.updated_at) return { data: null, error: null };
          }
          current = row;
          return { data: { updated_at: row.updated_at } };
        },
      };
    },
  };
  const client = { from(name) {
    if (name === 'equipay_group_data') return table;
    return { upsert: async () => { mirrored++; return { error: null }; } };
  } };
  const { load } = fixture({ modules: {
    '@supabase/supabase-js': { createClient: () => client },
    'next/server': { NextResponse: { json: (body, options) => ({ body, status: options?.status || 200 }) } },
  } });
  const { POST } = load('src/app/api/sync/route.ts');
  const state = load('src/lib/storage.ts').INITIAL_STATE;
  const post = (expectedUpdatedAt, groupName) => POST({
    headers: { get: () => 'demo' },
    json: async () => ({ state: { ...state, groupName }, expectedUpdatedAt }),
  });
  assert.equal((await post(undefined, 'legacy')).status, 428);
  const initial = await post(null, 'new');
  assert.equal(initial.status, 200);
  assert.equal((await post(null, 'duplicate')).status, 409);
  const results = await Promise.all([post(initial.body.updatedAt, 'A'), post(initial.body.updatedAt, 'B')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(current.state_data.groupName, 'A');
  assert.ok(Date.parse(current.updated_at) > Date.parse(initial.body.updatedAt));
  assert.equal(mirrored, 4, 'only the two accepted writes update members and accounts');
});

test('legacy offline copy without a known base cannot replace an existing group on startup', async () => {
  const { load, localStorage } = fixture({ modules: { '@/lib/supabase': {
    pushCloudState: async (_, expected) => { assert.equal(expected, null); return { conflict: true }; },
    fetchCloudState: async () => ({ updatedAt: v2, state: { ...state, expenses: [{ id: 'remote' }] } }),
  } } });
  const storage = load('src/lib/storage.ts');
  const state = { ...storage.INITIAL_STATE, expenses: [{ id: 'local' }] };
  localStorage.setItem('EQUIPAY_STATE_V3', JSON.stringify(state));
  localStorage.setItem('EQUIPAY_PENDING_SYNC_V1', 'true');
  const { SyncSession } = load('src/lib/sync-session.ts');
  let notice;
  await new SyncSession(storage.loadCopy(), () => {}, n => { notice = n; }, async s => s).refresh();
  assert.equal(notice.conflict, true);
  assert.equal(storage.getInitialState().expenses[0].id, 'local');
  assert.ok(storage.hasPendingSync());
});
