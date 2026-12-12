'use strict';
(() => {
  /* =========================================================
     Hostel Ledger - application script
     Model (same as the Excel tracker):
       meal rate        = total expense / total meals
       member meal cost = member meals x meal rate
       member net paid  = member deposits - cash taken by that member
       member balance   = member net paid - member meal cost
       cash in hand     = all deposits (incl. Extra) - kitchen expense - cash taken out
     ========================================================= */
  const STORAGE_KEY = 'hostelLedgerState_v1';
  const PLACEHOLDER_ID = 'member_user';
  const PLACEHOLDER_NAME = 'User';
  const BACKUP_REMINDER_DAYS = 7;
  const $ = (sel, scope = document) => scope.querySelector(sel);
  const root = $('#page-root');
  const periodPicker = $('#period-picker');
  const entryDialog = $('#entry-dialog');
  const entryForm = $('#entry-form');
  const memberDialog = $('#member-dialog');
  const confirmDialog = $('#confirm-dialog');

  const ICONS = {
    overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
    log: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    members: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.8a3.4 3.4 0 0 1 0 6.4M18 14.8c1.9.7 3.2 2.4 3.5 5.2"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    upload: '<path d="M12 16V5M7 9l5-5 5 5M5 20h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    print: '<path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2"/><rect x="7" y="14" width="10" height="6"/>',
    chevL: '<path d="M15 5l-7 7 7 7"/>',
    chevR: '<path d="M9 5l7 7-7 7"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
    trash: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>'
  };
  const icon = (name) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;

  /* ---------------- State ---------------- */
  let activePage = 'overview';
  let logFilter = 'all';
  let memberFilter = 'all';
  let activeChartDate = null;
  let editingMemberId = null;
  let entryDate = null;
  let storageOK = true;
  let storageLoadError = false;
  let rawSavedData = null;
  let toastTimer = null;
  let gridToastTimer = null;
  let pageEnterTimer = null;
  let pageLeaveTimer = null;
  let pageNavSeq = 0;
  let logFilterTimer = null;
  let logFilterSeq = 0;
  let memberFilterTimer = null;
  let memberFilterSeq = 0;
  let chartObserver = null;
  let chartRevealRaf = 0;
  let undoFn = null;
  const prefersReducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const makeId = () => `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const round3 = (v) => Math.round((Number(v) + Number.EPSILON) * 1000) / 1000;
  const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

  function toNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    const cleaned = String(value ?? '').replace(/[০-৯]/g, (d) => BN_DIGITS.indexOf(d)).replace(/[৳,\s]/g, '').trim();
    if (!cleaned) return 0;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : 0;
  }
  const nonNegative = (value) => { const n = toNumber(value); return n > 0 ? round3(n) : 0; };
  function normalizeWithdrawals(item, members) {
    const source = Array.isArray(item && item.withdrawals)
      ? item.withdrawals
      : nonNegative(item && item.cashTaken) > 0
        ? [{ amount: item.cashTaken, takenBy: item.takenBy }]
        : [];
    return source.map((w) => {
      const amount = nonNegative(w && (w.amount ?? w.value));
      const candidate = String((w && (w.takenBy ?? w.memberId)) || '');
      const takenBy = amount && members.some((m) => m.id === candidate) ? candidate : '';
      return { id: String((w && w.id) || makeId()), amount, takenBy };
    }).filter((w) => w.amount > 0);
  }
  const sumWithdrawals = (withdrawals) => round3((withdrawals || []).reduce((sum, w) => sum + nonNegative(w.amount), 0));
  function cleanTyped(text) {
    if (/^\s*[-\u2212\u2013]/.test(String(text))) return '';
    let s = String(text).replace(/[০-৯]/g, (d) => BN_DIGITS.indexOf(d)).replace(/[^0-9.]/g, '');
    const dot = s.indexOf('.');
    if (dot >= 0) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '').slice(0, 3);
    return s.slice(0, 12);
  }

  function dateFromKey(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); }
  function dateKey(date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
  function addDays(key, n) { const d = dateFromKey(key); return dateKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); }
  function addMonths(key, n) {
    const d = dateFromKey(key);
    const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(d.getDate(), last));
    return dateKey(target);
  }
  const DATE_FMT_CACHE = new Map();
  function fmtDate(key, opts = { day: 'numeric', month: 'short' }) {
    const cacheKey = JSON.stringify(opts);
    let fmt = DATE_FMT_CACHE.get(cacheKey);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-GB', opts);
      DATE_FMT_CACHE.set(cacheKey, fmt);
    }
    return fmt.format(dateFromKey(key));
  }
  const todayKey = () => dateKey(new Date());
  const thisMonthKey = () => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-01`; };

  function initialState() {
    const now = new Date();
    return {
      version: 1,
      currentPeriod: dateKey(new Date(now.getFullYear(), now.getMonth(), 1)),
      lastBackup: null,
      members: [{ id: PLACEHOLDER_ID, name: PLACEHOLDER_NAME }],
      periods: {}
    };
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.members)) throw new Error('This file is not a Hostel Ledger backup.');
    const seen = new Set();
    const members = raw.members
      .filter((m) => m && typeof m.name === 'string' && m.name.trim())
      .map((m) => ({ id: String(m.id || makeId()), name: m.name.trim().slice(0, 32) }))
      .filter((m) => (seen.has(m.id) ? false : seen.add(m.id)));
    if (!members.length) throw new Error('The backup has no members.');
    const periods = {};
    for (const [rawKey, data] of Object.entries(raw.periods || raw.months || {})) {
      const key = /^\d{4}-\d{2}-\d{2}$/.test(rawKey) ? rawKey : /^\d{4}-\d{2}$/.test(rawKey) ? `${rawKey}-01` : null;
      if (!key) continue;
      const entries = {};
      for (const [date, item] of Object.entries((data && data.entries) || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !item || typeof item !== 'object') continue;
        const withdrawals = normalizeWithdrawals(item, members);
        const e = { meals: {}, deposits: {}, extra: nonNegative(item.extra), expense: nonNegative(item.expense), withdrawals };
        for (const m of members) {
          const meal = nonNegative(item.meals && item.meals[m.id]);
          const dep = nonNegative(item.deposits && item.deposits[m.id]);
          if (meal) e.meals[m.id] = meal;
          if (dep) e.deposits[m.id] = dep;
        }
        if (Object.keys(e.meals).length || Object.keys(e.deposits).length || e.extra || e.expense || e.withdrawals.length) entries[date] = e;
      }
      periods[key] = { entries };
    }
    let current = /^\d{4}-\d{2}-\d{2}$/.test(raw.currentPeriod || '') ? raw.currentPeriod : /^\d{4}-\d{2}$/.test(raw.currentMonth || '') ? `${raw.currentMonth}-01` : initialState().currentPeriod;
    return {
      version: 1, currentPeriod: current,
      lastBackup: typeof raw.lastBackup === 'string' ? raw.lastBackup : null,
      members, periods
    };
  }

  function loadState() {
    let saved = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
      return saved ? normalizeState(JSON.parse(saved)) : initialState();
    } catch (err) {
      console.warn('Could not load saved data', err);
      storageOK = false;
      if (typeof saved === 'string' && saved.length) {
        storageLoadError = true;
        rawSavedData = saved;
      }
      return initialState();
    }
  }

  let state = loadState();
  ensurePeriod(state.currentPeriod);


  let pushStatus = null;
  let pushBusy = false;
  async function refreshPushStatus(rerenderIfSettings = false) {
    if (!window.HLPush) return null;
    pushStatus = await window.HLPush.getStatus();
    if (rerenderIfSettings && activePage === 'settings') renderCurrentPage();
    return pushStatus;
  }

  let cloudStatus = { text: '', cls: '' };
  const cloudAdapter = {
    getState: () => state,
    applyRemote: (newState) => {
      state = normalizeState(newState);
      ensurePeriod(state.currentPeriod);
      saveState();
      renderCurrentPage();
    },
    isBusy: () => entryDialog.open || memberDialog.open || confirmDialog.open || !!(document.activeElement && root.contains(document.activeElement) && document.activeElement.matches('input.cell')),
    canSync: () => !storageLoadError,   /* never sync while the saved data is unreadable */
    onStatus: (text, cls) => {
      cloudStatus = { text: text || '', cls: cls || '' };
      updateSaveChip();
    },
    onSyncedToast: (msg) => showToast(msg, { duration: 6000 }),
    resolveFirstConnect: async ({ days }) => {
      if (confirmDialog.open || entryDialog.open || memberDialog.open) return null;
      const sample = days.slice(0, 4).map((d) => `${fmtDate(d.date)}: ` + d.items.map((i) => `${i.label} you ${i.mine}, cloud ${i.theirs}`).join(', ')).join(' · ');
      const more = days.length > 4 ? ` …and ${days.length - 4} more day${days.length - 4 === 1 ? '' : 's'}` : '';
      const r = await askConfirm({ title: `${days.length} day${days.length === 1 ? ' differs' : 's differ'} from the cloud`, message: `This phone already has figures that differ from the shared copy. Everything that doesn’t clash is combined. ${sample}${more}. For the clashing figures, which do you want?`, confirmLabel: 'Use cloud figures', altLabel: 'Keep this phone’s' });
      return r === 'alt' ? 'mine' : r ? 'theirs' : null;
    },
    resolveConflict: async ({ date, by, items }) => {
      if (confirmDialog.open || entryDialog.open) return null;
      const lines = items.map((i) => `${i.label}: you ${i.mine}, ${by} ${i.theirs}`).join(' · ');
      return askConfirm({ title: `Different figures for ${fmtDate(date)}`, message: `${lines}. “Keep mine” overwrites theirs. Cancel keeps theirs.`, confirmLabel: 'Keep mine' });
    }
  };
  if (window.HLCloud) window.HLCloud.attach(cloudAdapter);

  function saveState(skipCloud = false) {
    if (storageLoadError) {
      storageOK = false;
      updateSaveChip();
      return false;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      storageOK = true;
      if (!skipCloud && window.HLCloud) window.HLCloud.notifyChanged();
    } catch (err) {
      storageOK = false;
      console.error(err);
    }
    updateSaveChip();
    return storageOK;
  }

  function saveText() {
    if (storageLoadError) return 'Saved data needs recovery';
    if (!storageOK) return 'Not saved - download a backup';
    if (window.HLCloud && window.HLCloud.isConnected() && cloudStatus.text) return cloudStatus.text;
    return 'Saved on this device';
  }
  function blockIfRecoveryNeeded() {
    if (!storageLoadError) return false;
    showToast('Saved data could not be read. Download the original data and restore a valid backup before editing.', { error: true });
    return true;
  }
  function backupText() {
    if (!state.lastBackup) return 'Last backup: never';
    const days = Math.floor((Date.now() - new Date(state.lastBackup).getTime()) / 864e5);
    return `Last backup: ${days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago'}`;
  }
  function cloudStatusValClass(cls) {
    if (cls === 'error') return 'val-bad';
    if (cls === 'offline' || cls === 'syncing') return 'val-warn';
    return 'val-ok';
  }
  function updateSaveChip() {
    const cloudOn = !!(window.HLCloud && window.HLCloud.isConnected());
    document.querySelectorAll('.js-dot').forEach((e) => {
      e.classList.remove('offline', 'online', 'syncing', 'error', 'bad');
      if (!storageOK || storageLoadError) e.classList.add('bad');
      else if (cloudOn && cloudStatus.cls) e.classList.add(cloudStatus.cls);
    });
    document.querySelectorAll('.js-save').forEach((e) => { e.textContent = saveText(); });
    document.querySelectorAll('.js-backup').forEach((e) => { e.textContent = backupText(); });
    document.querySelectorAll('.js-cloud-status-text').forEach((e) => {
      e.textContent = cloudOn && cloudStatus.text ? cloudStatus.text : 'Connected';
    });
    document.querySelectorAll('.js-cloud-status').forEach((e) => {
      e.classList.remove('val-ok', 'val-warn', 'val-bad');
      e.classList.add(cloudStatusValClass(cloudStatus.cls));
    });
  }

  function ensurePeriod(key) {
    if (!state.periods[key]) state.periods[key] = { entries: {} };
    if (!state.periods[key].entries) state.periods[key].entries = {};
    return state.periods[key];
  }
  /* A period is one full calendar month: from the start date up to the day before the same date next month
     (e.g. 1 Feb – 28 Feb, 15 Jan – 14 Feb), so its length is 28, 29, 30 or 31 automatically. */
  const periodLen = (key = state.currentPeriod) => Math.round((dateFromKey(addMonths(key, 1)) - dateFromKey(key)) / 864e5);
  const periodDays = (key = state.currentPeriod) => {
    const len = periodLen(key);
    const [y, m, d] = key.split('-').map(Number);
    return Array.from({ length: len }, (_, i) => dateKey(new Date(y, m - 1, d + i)));
  };
  const periodEnd = (key = state.currentPeriod) => addDays(key, periodLen(key) - 1);
  function periodLabel(key = state.currentPeriod) {
    return `${fmtDate(key)} – ${fmtDate(periodEnd(key), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }

  function getEntry(date, key = state.currentPeriod) {
    const e = ensurePeriod(key).entries[date] || {};
    const withdrawals = normalizeWithdrawals(e, state.members);
    return {
      meals: e.meals || {}, deposits: e.deposits || {}, extra: nonNegative(e.extra),
      expense: nonNegative(e.expense), withdrawals, cashTaken: sumWithdrawals(withdrawals)
    };
  }

  function entryHasActivity(entry) {
    return Object.keys(entry.meals || {}).length || Object.keys(entry.deposits || {}).length ||
      nonNegative(entry.extra) > 0 || nonNegative(entry.expense) > 0 ||
      (Array.isArray(entry.withdrawals) && entry.withdrawals.some((w) => nonNegative(w.amount) > 0));
  }

  function setEntryValue(date, kind, memberId, value) {
    if (storageLoadError) return;
    const period = ensurePeriod(state.currentPeriod);
    if (!period.entries[date]) period.entries[date] = { meals: {}, deposits: {}, extra: 0, expense: 0, withdrawals: [] };
    const entry = period.entries[date];
    const n = nonNegative(value);
    if (kind === 'meal' || kind === 'deposit') {
      const bag = kind === 'meal' ? 'meals' : 'deposits';
      if (!entry[bag]) entry[bag] = {};
      if (n) entry[bag][memberId] = n; else delete entry[bag][memberId];
    } else if (kind === 'extra' || kind === 'expense') {
      entry[kind] = n;
    }
    if (!entryHasActivity(entry)) delete period.entries[date];
  }

  function setEntryWithdrawals(date, withdrawals) {
    if (storageLoadError) return;
    const period = ensurePeriod(state.currentPeriod);
    if (!period.entries[date]) period.entries[date] = { meals: {}, deposits: {}, extra: 0, expense: 0, withdrawals: [] };
    const entry = period.entries[date];
    entry.withdrawals = normalizeWithdrawals({ withdrawals }, state.members);
    if (!entryHasActivity(entry)) delete period.entries[date];
  }

  function calc(key = state.currentPeriod) {
    const days = periodDays(key);
    const periodEntries = ensurePeriod(key).entries;
    const memberTotals = Object.fromEntries(state.members.map((m) => [m.id, { meals: 0, deposits: 0, cashTaken: 0, netPaid: 0, cost: 0, balance: 0 }]));
    const daily = [];
    let totalMeals = 0, totalDeposits = 0, totalExtra = 0, totalExpense = 0, totalCashTaken = 0, running = 0;
    for (const date of days) {
      const raw = periodEntries[date];
      if (!raw) {
        daily.push({ date, meals: 0, deposits: 0, extra: 0, expense: 0, cashTaken: 0, withdrawals: [], balance: running, hasActivity: false });
        continue;
      }
      const e = getEntry(date, key);
      let meals = 0, memberDep = 0;
      for (const m of state.members) {
        const meal = nonNegative(e.meals[m.id]);
        const dep = nonNegative(e.deposits[m.id]);
        meals += meal; memberDep += dep;
        memberTotals[m.id].meals += meal;
        memberTotals[m.id].deposits += dep;
      }
      meals = round3(meals);
      const deposits = round3(memberDep + e.extra);
      totalMeals += meals; totalDeposits += deposits; totalExtra += e.extra; totalExpense += e.expense; totalCashTaken += e.cashTaken;
      for (const withdrawal of e.withdrawals) {
        if (withdrawal.takenBy && memberTotals[withdrawal.takenBy]) memberTotals[withdrawal.takenBy].cashTaken += withdrawal.amount;
      }
      running = round3(running + deposits - e.expense - e.cashTaken);
      daily.push({ date, meals, deposits, extra: e.extra, expense: e.expense, cashTaken: e.cashTaken, withdrawals: e.withdrawals, balance: running, hasActivity: meals > 0 || deposits > 0 || e.expense > 0 || e.cashTaken > 0 });
    }
    totalMeals = round3(totalMeals); totalDeposits = round3(totalDeposits);
    totalExtra = round3(totalExtra); totalExpense = round3(totalExpense); totalCashTaken = round3(totalCashTaken);
    let totalMemberCashTaken = 0;
    for (const m of state.members) {
      memberTotals[m.id].meals = round3(memberTotals[m.id].meals);
      memberTotals[m.id].deposits = round3(memberTotals[m.id].deposits);
      memberTotals[m.id].cashTaken = round3(memberTotals[m.id].cashTaken);
      totalMemberCashTaken += memberTotals[m.id].cashTaken;
    }
    const sharedCashTaken = round3(Math.max(0, totalCashTaken - totalMemberCashTaken));
    const mealRate = totalMeals > 0 ? totalExpense / totalMeals : 0;
    let owingCount = 0, creditCount = 0, owingTotal = 0, creditTotal = 0, totalCost = 0;
    for (const m of state.members) {
      const t = memberTotals[m.id];
      t.netPaid = round3(t.deposits - t.cashTaken);
      t.cost = t.meals * mealRate;
      t.balance = t.netPaid - t.cost;
      totalCost += t.cost;
      t.balance = round3(t.balance);
      const b = round3(t.balance);
      if (b < 0) { owingCount++; owingTotal += -b; } else if (b > 0) { creditCount++; creditTotal += b; }
    }
    return {
      days, daily, memberTotals, totalMeals, totalDeposits, totalExtra, totalExpense, totalCashTaken, sharedCashTaken, totalCost: round3(totalCost), mealRate,
      balanceInHand: round3(totalDeposits - totalExpense - totalCashTaken),
      activeDays: daily.filter((d) => d.hasActivity).length,
      owingCount, creditCount, owingTotal, creditTotal,
      settledCount: state.members.length - owingCount - creditCount
    };
  }

  const countEntries = () => Object.values(state.periods).reduce((n, p) => n + Object.keys(p.entries || {}).length, 0);

  /* ---------------- Formatting ---------------- */
  const round2 = (v) => {
    const n = Math.round((Number(v) + Number.EPSILON) * 100) / 100;
    return Math.abs(n) < 0.005 ? 0 : n;
  };
  const MONEY_FMT_PLAIN = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  const MONEY_FMT_FIXED = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const NUM_FMT = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
  function money(value, fixed = false) {
    const n = round2(value);
    const s = (fixed ? MONEY_FMT_FIXED : MONEY_FMT_PLAIN).format(Math.abs(n));
    return `${n < 0 ? '−' : ''}৳${s}`;
  }
  const num = (v) => NUM_FMT.format(Number(v || 0));
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const balClass = (b) => { const r = round2(b); return r < 0 ? 'neg' : r > 0 ? 'pos' : 'zero'; };
  function statusFor(balance) {
    const b = round2(balance);
    if (b < 0) return { label: 'Due to mess', cls: 'owing' };
    if (b > 0) return { label: 'Credit with mess', cls: 'credit' };
    return { label: 'Settled', cls: 'settled' };
  }
  const dayLabel = (date) => fmtDate(date, { weekday: 'short', day: 'numeric', month: 'short' });

  /* ---------------- Toast / confirm ---------------- */
  function showToast(message, opts = {}) {
    const t = $('#toast'), btn = $('#toast-action');
    $('#toast-text').textContent = message;
    t.classList.toggle('error', !!opts.error);
    undoFn = opts.action ? opts.action.fn : null;
    btn.hidden = !opts.action;
    if (opts.action) btn.textContent = opts.action.label;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), opts.duration || (opts.action ? 8000 : opts.error ? 5000 : 2800));
  }
  $('#toast-action').addEventListener('click', () => { const fn = undoFn; undoFn = null; $('#toast').classList.remove('show'); if (fn) fn(); });

  function resetDialogState(dialog) {
    if (!dialog) return;
    dialog.classList.remove('is-closing');
    delete dialog.dataset.closing;
  }

  function closeDialogSmooth(dialog, returnValue) {
    if (!dialog || !dialog.open) return;
    if (prefersReducedMotion()) {
      dialog.close(returnValue);
      return;
    }
    if (dialog.dataset.closing === '1') return;
    dialog.dataset.closing = '1';
    dialog.classList.add('is-closing');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resetDialogState(dialog);
      if (dialog.open) dialog.close(returnValue);
    };
    dialog.addEventListener('animationend', (ev) => {
      if (ev.target === dialog) finish();
    }, { once: true });
    setTimeout(finish, 230);
  }

  function askConfirm({ title, message, confirmLabel = 'Confirm', confirmIcon = '', iconOnlyConfirm = false, danger = false, confirmationText = '', confirmationPrompt = 'Type the requested text to confirm.', extraAction = null, altLabel = '' }) {
    return new Promise((resolve) => {
      $('#confirm-title').textContent = title;
      $('#confirm-text').textContent = message;
      const ok = $('#confirm-ok');
      const extra = $('#confirm-extra');
      const typeWrap = $('#confirm-type-wrap');
      const typeInput = $('#confirm-type-input');
      const requiredText = String(confirmationText || '').trim();
      const normalizeConfirmation = (value) => String(value || '').trim().toLocaleLowerCase();
      const matches = () => !requiredText || normalizeConfirmation(typeInput.value) === normalizeConfirmation(requiredText);

      if (iconOnlyConfirm && confirmIcon) {
        ok.innerHTML = icon(confirmIcon);
        ok.setAttribute('aria-label', confirmLabel);
        ok.setAttribute('title', confirmLabel);
        ok.className = `btn btn-icon ${danger ? 'btn-danger' : 'btn-primary'}`;
      } else {
        ok.innerHTML = `${confirmIcon ? icon(confirmIcon) : ''}${esc(confirmLabel)}`;
        ok.removeAttribute('aria-label');
        ok.removeAttribute('title');
        ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
      }

      if (extra) {
        if (altLabel) {
          extra.hidden = false; extra.innerHTML = esc(altLabel);
          extra.onclick = () => closeDialogSmooth(confirmDialog, 'alt');
        } else if (extraAction && extraAction.label && typeof extraAction.fn === 'function') {
          const defaultHtml = `${extraAction.icon ? icon(extraAction.icon) : ''}${esc(extraAction.label)}`;
          extra.hidden = false;
          extra.innerHTML = defaultHtml;
          extra.onclick = () => {
            extraAction.fn();
            extra.innerHTML = `${extraAction.icon ? icon(extraAction.icon) : ''}Backup saved`;
            setTimeout(() => { if (confirmDialog.open) extra.innerHTML = defaultHtml; }, 2000);
          };
        } else {
          extra.hidden = true;
          extra.innerHTML = '';
          extra.onclick = null;
        }
      }

      typeWrap.hidden = !requiredText;
      typeInput.value = '';
      $('#confirm-type-label').textContent = confirmationPrompt;
      ok.disabled = !!requiredText;
      typeInput.oninput = () => { ok.disabled = !matches(); };
      typeInput.onkeydown = (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (matches() && !ok.disabled) ok.click();
      };

      confirmDialog.returnValue = '';
      confirmDialog.addEventListener('close', () => {
        const accepted = confirmDialog.returnValue === 'ok' && matches();
        typeInput.oninput = null;
        typeInput.onkeydown = null;
        typeInput.value = '';
        if (extra) extra.onclick = null;
        resolve(confirmDialog.returnValue === 'alt' ? 'alt' : accepted);
      }, { once: true });
      resetDialogState(confirmDialog);
      confirmDialog.showModal();
      if (requiredText) requestAnimationFrame(() => typeInput.focus());
    });
  }

  /* ---------------- Overview ---------------- */
  function niceMax(max) {
    const raw = max / 4;
    const pow = 10 ** Math.floor(Math.log10(raw));
    return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * pow >= raw) || 10) * pow * 4;
  }
  const compact = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(1)}k` : String(Math.round(v)));
  const responsiveLabel = (full, short) => `<span class="label-full">${full}</span><span class="label-short">${short}</span>`;

  function chartBarClass(value, max) {
    const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
    return `bar-height-${pct}`;
  }

  function chartReadoutHtml(d, idx = 0, total = 0) {
    if (!d) return '<div class="chart-readout-empty">Select a day to inspect daily cash flow</div>';
    const isToday = d.date === todayKey();
    return `<div class="chart-readout-main"><strong class="chart-readout-date" data-chart-field="date">${esc(fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short' }))}</strong><div class="chart-readout-metrics"><span class="chart-readout-metric"><span class="crm-label">Deposits</span><b data-chart-field="deposits">${money(d.deposits)}</b></span><span class="chart-readout-metric"><span class="crm-label">Expense</span><b data-chart-field="expense">${money(d.expense)}</b></span><span class="chart-readout-metric"><span class="crm-label">Withdrawals</span><b data-chart-field="cashTaken">${money(d.cashTaken)}</b></span></div></div><div class="chart-readout-actions"><button type="button" class="icon-btn chart-step-btn" data-chart-step="-1" aria-label="Previous day" ${idx <= 0 ? 'disabled' : ''}>${icon('chevL')}</button><button type="button" class="btn btn-quiet btn-sm chart-today-btn${isToday ? ' is-active' : ''}" data-action="chart-today" aria-pressed="${isToday}" title="Jump to today on the cash flow chart">Today</button><button type="button" class="icon-btn chart-step-btn" data-chart-step="1" aria-label="Next day" ${idx >= total - 1 ? 'disabled' : ''}>${icon('chevR')}</button><button type="button" class="btn btn-quiet btn-sm chart-edit-btn" data-action="edit-day" data-date="${d.date}">Edit day</button></div>`;
  }

  function chartHtml(s) {
    const has = s.totalDeposits > 0 || s.totalExpense > 0 || s.totalCashTaken > 0;
    const activeDay = (activeChartDate && s.daily.find((d) => d.date === activeChartDate))
      || [...s.daily].reverse().find((d) => d.hasActivity)
      || s.daily[0];
    activeChartDate = activeDay ? activeDay.date : null;
    const activeIdx = activeDay ? s.daily.indexOf(activeDay) : 0;
    const hasToday = s.days.includes(todayKey());
    const max = niceMax(Math.max(100, ...s.daily.map((d) => Math.max(d.deposits, d.expense, d.cashTaken))));
    const lines = [0, 1, 2, 3, 4].map((i) => `<div class="gridline gridline-${i}"><span>${compact(max * (1 - i / 4))}</span></div>`).join('');
    const cols = s.daily.map((d, i) => {
      const label = i % 5 === 0 || i === s.daily.length - 1 ? `<em>${Number(d.date.slice(8))}</em>` : '';
      const activeCls = d.date === activeChartDate ? ' is-active' : '';
      return `<div class="col${activeCls}" data-chart-date="${d.date}"><i class="${chartBarClass(d.deposits, max)}"></i><i class="exp ${chartBarClass(d.expense, max)}"></i><i class="taken ${chartBarClass(d.cashTaken, max)}"></i>${label}</div>`;
    }).join('');
    const instantChart = !has || prefersReducedMotion() || typeof IntersectionObserver === 'undefined';
    const emptyReadout = `<div class="chart-readout-empty">No deposits, expenses, or withdrawals recorded yet</div>${hasToday ? '' : '<div class="chart-readout-actions"><button type="button" class="btn btn-quiet btn-sm chart-today-btn" data-action="chart-today" aria-pressed="false" title="Jump to today on the cash flow chart">Today</button></div>'}`;
    return `<div class="chart${instantChart ? ' is-inview' : ''}" id="cash-flow-chart"><div class="chart-lines">${lines}</div><div class="bars">${cols}</div>${has ? '' : '<div class="chart-empty">No cash flow recorded for this period</div>'}</div><div class="chart-readout" id="chart-readout" aria-live="polite">${has ? chartReadoutHtml(activeDay, activeIdx, s.daily.length) : emptyReadout}</div>`;
  }

  function hasMealsForDate(date) {
    for (const p of Object.values(state.periods || {})) {
      const entry = p && p.entries && p.entries[date];
      if (entry && entry.meals && Object.values(entry.meals).some((v) => nonNegative(v) > 0)) return true;
    }
    return false;
  }

  function needsLateMealReminder() {
    return new Date().getHours() >= 23 && !hasMealsForDate(todayKey());
  }

  function renderOverview() {
    const s = calc();
    const entriesHere = Object.keys(ensurePeriod(state.currentPeriod).entries).length;
    const alerts = [];
    if (storageLoadError) alerts.push(`<div class="alert bad">${icon('alert')}<div class="grow"><b>Saved data could not be read.</b> The original data has been left untouched. Download a copy before restoring a valid backup or erasing the ledger.</div><button class="btn btn-sm btn-quiet" data-action="download-recovery-copy">Download original data</button></div>`);
    else if (!storageOK) alerts.push(`<div class="alert bad">${icon('alert')}<div class="grow"><b>Changes can’t be saved in this browser.</b> Download a backup now so you don’t lose work.</div><button class="btn btn-sm btn-quiet" data-action="export-backup">Download backup</button></div>`);
    if (s.totalExpense > 0 && s.totalMeals === 0) alerts.push(`<div class="alert warn">${icon('alert')}<div class="grow"><b>Expenses are recorded but no meals are.</b> Enter meal counts so the meal rate and member costs can be calculated.</div><button class="btn btn-sm btn-quiet" data-action="go-log">Open daily log</button></div>`);
    const days = state.lastBackup ? (Date.now() - new Date(state.lastBackup).getTime()) / 864e5 : Infinity;
    const cloudOnNow = !!(window.HLCloud && window.HLCloud.isConnected());
    if (cloudOnNow) {
      const pending = window.HLCloud.pendingCount();
      if (pending > 0 && (cloudStatus.cls === 'error' || cloudStatus.cls === 'offline')) alerts.push(`<div class="alert info">${icon('info')}<div class="grow"><b>${pending} change${pending === 1 ? '' : 's'} not in the cloud yet.</b> They’re safe on this device and will upload when the connection is back.</div><button class="btn btn-sm btn-quiet" data-action="supabase-sync">Sync now</button></div>`);
    } else if (countEntries() > 0 && days >= BACKUP_REMINDER_DAYS) alerts.push(`<div class="alert info">${icon('info')}<div class="grow">${state.lastBackup ? 'It’s been over a week since your last backup.' : 'You haven’t downloaded a backup yet.'} Data lives only in this browser.</div><button class="btn btn-sm btn-quiet" data-action="export-backup">Download backup</button></div>`);

    if (needsLateMealReminder()) {
      alerts.unshift(`<div class="alert bad" id="meal-reminder-alert">${icon('alert')}<div class="grow"><b>11 PM Meal Reminder:</b> Meals for today have not been added yet! Please record today's entry before midnight.</div><button class="btn btn-sm btn-quiet" data-action="add-today-meals">Record today</button></div>`);
    }

    const rows = state.members.map((m) => {
      const t = s.memberTotals[m.id], st = statusFor(t.balance);
      return `<tr><td>${esc(m.name)}</td><td class="num" data-label="Meals">${num(t.meals)}</td><td class="num" data-label="Gross deposited">${money(t.deposits)}</td><td class="num" data-label="Cash withdrawn">${money(t.cashTaken)}</td><td class="num ${balClass(t.netPaid)}" data-label="Net paid"><strong>${money(t.netPaid, true)}</strong></td><td class="num" data-label="Meal cost">${money(t.cost, true)}</td><td class="num ${balClass(t.balance)}" data-label="After meal cost">${money(t.balance, true)}</td><td data-label="Status"><span class="pill ${st.cls}">${st.label}</span></td></tr>`;
    }).join('');
    const totalNetPaid = round3(s.totalDeposits - s.totalCashTaken);
    const totalNet = s.totalDeposits - s.totalCost - s.totalCashTaken;

    const recent = s.daily.filter((d) => d.hasActivity).slice(-5).reverse();
    const activity = recent.length ? recent.map((d) => {
      const parts = [];
      if (d.deposits > 0) parts.push(`${money(d.deposits)} in`);
      if (d.expense > 0) parts.push(`${money(d.expense)} spent`);
      if (d.cashTaken > 0) parts.push(`${money(d.cashTaken)} withdrawn`);
      const detail = parts.length ? parts.join(' · ') : 'Meals recorded';
      return `<button class="act-row" data-action="edit-day" data-date="${d.date}"><div class="act-date"><b>${Number(d.date.slice(8))}</b><small>${fmtDate(d.date, { month: 'short' })}</small></div><div class="act-main"><strong>${num(d.meals)} meals</strong><span>${detail}</span></div><div class="act-bal ${balClass(d.balance)}">${money(d.balance)}</div></button>`;
    }).join('')
      : `<div class="empty"><strong>No activity yet</strong>Record meals, gross deposits, kitchen expenses or withdrawals to see them here.</div>`;

    const starter = entriesHere === 0 ? `<section class="panel"><div class="panel-head"><div><h2>Get started</h2><p>Three quick steps to set up this period.</p></div></div><div class="start-steps">
      <div class="start-step"><b>1. Check your members</b><p>${state.members.length} members are set up. Rename, add or remove anyone.</p><button class="btn btn-quiet btn-sm" data-action="go-members">Review members</button></div>
      <div class="start-step"><b>2. Restore a saved backup</b><p>Already downloaded a backup (.json)? Restore your members and records here.</p><button class="btn btn-quiet btn-sm" data-action="import-backup">Restore from backup</button></div>
      <div class="start-step"><b>3. Record the first day</b><p>Enter meals, deposits and the kitchen expense for ${esc(fmtDate(defaultEntryDate()))}.</p><button class="btn btn-primary btn-sm" data-action="quick-add">Record entry</button></div></div></section>` : '';

    root.innerHTML = `
      <section class="page-heading"><div><h1>Overview</h1><p>${periodLabel()}. Who owes what, where the money went, and what’s left in hand.</p></div>
        <div class="heading-actions"><button class="btn btn-quiet" data-action="copy-summary">${icon('copy')}Copy summary</button><button class="btn btn-quiet" data-action="export-pdf">${icon('download')}Download PDF</button></div></section>
      ${alerts.join('')}
      <section class="overview-status card" aria-label="Storage and backup status">
        <div class="overview-status-main">
          <div class="row"><span class="dot js-dot${storageOK ? '' : ' bad'}" aria-hidden="true"></span><strong class="js-save">${saveText()}</strong></div>
          <div class="js-backup">${backupText()}</div>
        </div>
        <button type="button" class="btn btn-quiet btn-sm" data-action="export-backup">${icon('download')}Download backup</button>
      </section>
      <section class="summary-strip balance-summary card balance-${s.balanceInHand < 0 ? 'negative' : s.balanceInHand > 0 ? 'positive' : 'zero'}" aria-label="Balance in hand">
        <div class="summary-strip-copy"><strong>Balance in hand</strong><span>${responsiveLabel('Gross deposits', 'Deposits')} − expense − withdrawals</span>${s.balanceInHand < 0 ? `<span class="balance-warning">${icon('alert')}Cash in hand is below zero</span>` : ''}</div>
        <strong class="summary-strip-value ${s.balanceInHand < 0 ? 'neg' : ''}">${money(s.balanceInHand)}</strong>
      </section>
      <section class="kpi-grid" aria-label="Period financial summary">
        <article class="kpi"><div class="kpi-label">Meal rate</div><div class="kpi-value">${money(s.mealRate, true)}</div><div class="kpi-foot">${num(s.totalMeals)} meals · ${state.members.length} members</div></article>
        <article class="kpi"><div class="kpi-label">Total expense</div><div class="kpi-value">${money(s.totalExpense)}</div><div class="kpi-foot">${money(s.totalExpense / s.days.length)} per day</div></article>
        <article class="kpi"><div class="kpi-label">${responsiveLabel('Gross deposits', 'Deposits')}</div><div class="kpi-value">${money(s.totalDeposits)}</div><div class="kpi-foot">Before withdrawals</div></article>
        <article class="kpi"><div class="kpi-label">Cash withdrawn</div><div class="kpi-value">${money(s.totalCashTaken)}</div><div class="kpi-foot">${money(s.sharedCashTaken)} shared / other</div></article>
      </section>
      ${starter}
      <section class="panel">
        <div class="panel-head stmt-panel-head"><h2>Member statement</h2><button class="link-btn" data-action="go-members">Manage members</button><p class="stmt-formula"><span>Net paid = ${responsiveLabel('gross deposits', 'deposits')} − personal withdrawals.</span> <span>Remaining balance = net paid − meal cost.</span></p></div>
        <div class="table-scroll"><table class="stmt">
          <thead><tr><th>Member</th><th class="num">Meals</th><th class="num">Gross deposits</th><th class="num">Cash withdrawn</th><th class="num">Net paid</th><th class="num">Meal cost</th><th class="num">After meal cost</th><th>Status</th></tr></thead>
          <tbody>${rows}<tr><td>Extra (shared pool)</td><td class="num" data-label="Meals">—</td><td class="num" data-label="Gross deposits">${money(s.totalExtra)}</td><td class="num" data-label="Cash withdrawn">${money(s.sharedCashTaken)}</td><td class="num ${balClass(s.totalExtra - s.sharedCashTaken)}" data-label="Net paid"><strong>${money(s.totalExtra - s.sharedCashTaken, true)}</strong></td><td class="num" data-label="Meal cost">${money(0)}</td><td class="num ${balClass(s.totalExtra - s.sharedCashTaken)}" data-label="After meal cost">${money(s.totalExtra - s.sharedCashTaken, true)}</td><td data-label="Status"><span class="pill shared">Shared pool</span></td></tr></tbody>
          <tfoot><tr><td>Total</td><td class="num" data-label="Meals">${num(s.totalMeals)}</td><td class="num" data-label="Gross deposits">${money(s.totalDeposits)}</td><td class="num" data-label="Cash withdrawn">${money(s.totalCashTaken)}</td><td class="num ${balClass(totalNetPaid)}" data-label="Net paid"><strong>${money(totalNetPaid, true)}</strong></td><td class="num" data-label="Meal cost">${money(s.totalCost, true)}</td><td class="num ${balClass(totalNet)}" data-label="After meal cost">${money(totalNet, true)}</td><td data-label="Status">—</td></tr></tfoot>
        </table></div>
        <div class="panel-foot"><span class="panel-foot-summary">${s.owingCount ? `<span class="status-segment"><b class="neg">${s.owingCount} owe ${money(s.owingTotal, true)}</b></span>` : '<span class="status-segment"><b>All member balances are settled</b></span>'}${s.creditCount ? `<span class="status-segment"><b class="pos">${s.creditCount} in credit by ${money(s.creditTotal, true)}</b></span>` : ''}<span class="status-segment">${s.settledCount} settled</span></span></div>
      </section>
      <section class="two-col">
        <article class="panel"><div class="panel-head cash-flow-head"><div><h2>Cash flow</h2><p>${responsiveLabel('Gross deposits', 'Deposits')}, kitchen expense and withdrawals</p></div><div class="legend"><span><i></i>${responsiveLabel('Gross deposits', 'Deposits')}</span><span><i class="exp"></i>Expense</span><span><i class="taken"></i>Withdrawals</span></div></div>${chartHtml(s)}</article>
        <article class="panel"><div class="panel-head"><div><h2>Recent activity</h2><p>Tap a day to edit it</p></div><button class="link-btn" data-action="go-log">Open log</button></div><div class="activity">${activity}</div></article>
      </section>`;
  }

  /* ---------------- Daily log ---------------- */
  function activeDaysText(s) {
    const todayIdx = s.days.indexOf(todayKey());
    const total = todayIdx >= 0 ? Math.max(todayIdx + 1, s.activeDays) : s.days.length;
    return `${s.activeDays} active of ${total} day${total === 1 ? '' : 's'}`;
  }

  function logInput(kind, date, member, value, label) {
    const v = nonNegative(value) > 0 ? String(value) : '';
    return `<input class="cell ${kind === 'meal' ? '' : 'money'}" type="text" inputmode="decimal" autocomplete="off" placeholder="–" value="${v}" data-kind="${kind}" data-date="${date}" ${member ? `data-member="${esc(member)}"` : ''} data-col="${kind}:${esc(member || '')}" aria-label="${esc(label)}, ${esc(dayLabel(date))}" />`;
  }

  function dailyLogBodyHtml(s) {
    const n = state.members.length;
    const today = todayKey();
    const visibleIndices = s.days.map((_, i) => i).filter((i) => logFilter === 'all' || s.daily[i].hasActivity);
    const rows = visibleIndices.map((i) => {
      const date = s.days[i];
      const e = getEntry(date), d = s.daily[i];
      const meals = state.members.map((m) => `<td>${logInput('meal', date, m.id, e.meals[m.id], `${m.name} meals`)}</td>`).join('');
      const deps = state.members.map((m, k) => `<td${k === 0 ? ' class="sep"' : ''}>${logInput('deposit', date, m.id, e.deposits[m.id], `${m.name} deposit`)}</td>`).join('');
      return `<tr class="${date === today ? 'is-today' : ''}">
        <th class="date-col" scope="row"><button class="date-btn" data-action="edit-day" data-date="${date}" title="Edit this whole day"><b>${esc(dayLabel(date))}</b><small>Day ${i + 1}${date === today ? '<span class="today">Today</span>' : ''}</small></button></th>
        ${meals}<td class="calc"><span data-out="meals" data-date="${date}">${d.meals ? num(d.meals) : '–'}</span></td>
        ${deps}<td>${logInput('extra', date, null, e.extra, 'Extra deposit')}</td>
        <td class="calc"><span data-out="deposits" data-date="${date}">${d.deposits ? money(d.deposits) : '–'}</span></td>
        <td class="sep">${logInput('expense', date, null, e.expense, 'Kitchen expense')}</td>
        <td class="calc cash-taken-cell"><button type="button" class="cash-taken-edit" data-action="edit-day" data-date="${date}" aria-label="Manage ${e.withdrawals.length} cash withdrawals for ${esc(dayLabel(date))}"><span data-out="cashTaken" data-date="${date}">${d.cashTaken ? money(d.cashTaken) : '–'}</span><small>${e.withdrawals.length ? `${e.withdrawals.length} record${e.withdrawals.length === 1 ? '' : 's'}` : 'Add'}</small></button></td>
        <td class="taken-by" data-taker="${date}">${esc(e.withdrawals.length ? e.withdrawals.map((w) => state.members.find((m) => m.id === w.takenBy)?.name || 'Shared / other').join(', ') : '–')}</td>
        <td class="bal ${d.balance < 0 ? 'negative' : ''}"><span data-out="balance" data-date="${date}">${d.hasActivity ? money(d.balance) : '–'}</span></td></tr>`;
    }).join('');
    const head1 = state.members.map((m) => `<th class="name" title="${esc(m.name)}">${esc(m.name)}</th>`).join('');
    const totMeals = state.members.map((m) => `<td data-tot-meals="${esc(m.id)}">${num(s.memberTotals[m.id].meals)}</td>`).join('');
    const totDeps = state.members.map((m, k) => `<td${k === 0 ? ' class="sep"' : ''} data-tot-deps="${esc(m.id)}">${money(s.memberTotals[m.id].deposits)}</td>`).join('');
    const head2 = state.members.map((m) => `<th class="name g-dep" title="${esc(m.name)}">${esc(m.name)}</th>`).join('');
    return rows
      ? `<div class="log-scroll"><table class="log-table">
          <thead>
            <tr><th class="date-col" rowspan="2">Date</th><th class="g-meals" colspan="${n + 1}">Meals</th><th class="g-dep" colspan="${n + 2}">Gross deposits (৳)</th><th class="g-exp" rowspan="2">Expense (৳)</th><th class="g-taken" colspan="2">Withdrawals</th><th class="g-bal" rowspan="2">Balance (৳)</th></tr>
            <tr>${head1.replace(/class="name"/g, 'class="name g-meals"')}<th class="g-meals">Total</th>${head2}<th class="g-dep">Extra</th><th class="g-dep">Total</th><th class="g-taken">Amount (৳)</th><th class="g-taken">Taken by</th></tr>
          </thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><th class="date-col" scope="row">Period total</th>${totMeals}<td id="lt-meals">${num(s.totalMeals)}</td>${totDeps}<td id="lt-extra">${money(s.totalExtra)}</td><td id="lt-dep">${money(s.totalDeposits)}</td><td id="lt-exp" class="sep">${money(s.totalExpense)}</td><td id="lt-taken">${money(s.totalCashTaken)}</td><td>—</td><td id="lt-bal">${money(s.balanceInHand)}</td></tr></tfoot>
        </table></div>`
      : `<div class="empty"><strong>No active days recorded in this period</strong><p>Switch to all days or record an entry to get started.</p><div class="empty-actions"><button type="button" class="btn btn-quiet btn-sm" data-log-filter="all">Show all days</button><button type="button" class="btn btn-primary btn-sm" data-action="quick-add">Record entry</button></div></div>`;
  }

  function replayAnim(el, cls = 'is-animating') {
    if (!el || prefersReducedMotion()) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  function applyLogFilter(nextFilter) {
    const normalized = nextFilter === 'active' ? 'active' : 'all';
    if (logFilter === normalized && $('#log-body-wrap')) return;
    logFilter = normalized;
    root.querySelectorAll('.log-tools-actions [data-log-filter]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.logFilter === logFilter));
    });
    const wrap = $('#log-body-wrap');
    if (!wrap) { renderCurrentPage(); return; }
    clearTimeout(logFilterTimer);
    const seq = ++logFilterSeq;
    const swap = () => {
      if (seq !== logFilterSeq) return;
      const target = $('#log-body-wrap');
      if (!target) return;
      target.classList.remove('is-leaving');
      target.innerHTML = dailyLogBodyHtml(calc());
      replayAnim(target, 'is-animating');
    };
    if (prefersReducedMotion()) { swap(); return; }
    wrap.classList.remove('is-animating');
    wrap.classList.add('is-leaving');
    logFilterTimer = setTimeout(swap, 145);
  }

  function renderDailyLog() {
    const s = calc();
    const bodyHtml = dailyLogBodyHtml(s);
    root.innerHTML = `
      <section class="page-heading"><div><h1>Daily log</h1><p>Type straight into the grid, or tap a date to fill in a whole day at once. Everything saves as you go.</p></div>
        <div class="heading-actions"><button class="btn btn-quiet" data-action="import-file">${icon('upload')}Import Excel</button><button class="btn btn-quiet" data-action="export-excel">${icon('download')}Export Excel</button></div></section>
      <section class="summary-strip summary-metrics card" aria-label="Daily log summary">
        <div class="summary-metric"><span>Total meals</span><strong id="ls-meals">${num(s.totalMeals)}</strong></div>
        <div class="summary-metric"><span>${responsiveLabel('Gross deposits', 'Deposits')}</span><strong id="ls-deposits">${money(s.totalDeposits)}</strong></div>
        <div class="summary-metric"><span>Meal rate</span><strong id="ls-meal-rate">${money(s.mealRate, true)}</strong></div>
      </section>
      <section class="panel">
        <div class="log-tools">
          <div><strong>${periodLabel()} · <span id="log-active-summary">${activeDaysText(s)}</span></strong></div>
          <div class="log-tools-actions">
            <div class="seg seg-sm" role="group" aria-label="Filter days">
              <button type="button" data-log-filter="all" aria-pressed="${logFilter === 'all'}">All (${s.days.length})</button>
              <button type="button" data-log-filter="active" aria-pressed="${logFilter === 'active'}">Active (<span id="log-active-count">${s.activeDays}</span>)</button>
            </div>
            <button type="button" class="btn btn-quiet btn-sm" data-action="jump-today" title="Jump to today in the daily log">Today</button>
          </div>
        </div>
        <div class="log-body-wrap" id="log-body-wrap">${bodyHtml}</div>
        <div class="log-note"><b>How it’s calculated:</b> a member’s net paid = their gross deposits − withdrawals assigned to them. Their remaining balance = net paid − meal cost. Shared / other withdrawals reduce shared cash and cash in hand only.</div>
      </section>`;
  }

  function updateLogComputed() {
    const s = calc();
    const set = (sel, text) => { const el = root.querySelector(sel); if (el) el.textContent = text; };
    s.daily.forEach((d) => {
      set(`[data-out="meals"][data-date="${d.date}"]`, d.meals ? num(d.meals) : '–');
      set(`[data-out="deposits"][data-date="${d.date}"]`, d.deposits ? money(d.deposits) : '–');
      const b = root.querySelector(`[data-out="balance"][data-date="${d.date}"]`);
      if (b) { b.textContent = d.hasActivity ? money(d.balance) : '–'; b.parentElement.classList.toggle('negative', d.balance < 0); }
      set(`[data-out="cashTaken"][data-date="${d.date}"]`, d.cashTaken ? money(d.cashTaken) : '–');
      const takerCell = root.querySelector(`[data-taker="${d.date}"]`);
      if (takerCell) takerCell.textContent = d.withdrawals.length
        ? d.withdrawals.map((w) => state.members.find((m) => m.id === w.takenBy)?.name || 'Shared / other').join(', ')
        : '–';
    });
    set('#ls-meals', num(s.totalMeals)); set('#ls-deposits', money(s.totalDeposits)); set('#ls-meal-rate', money(s.mealRate, true));
    set('#log-active-summary', activeDaysText(s));
    set('#log-active-count', String(s.activeDays));
    set('#lt-meals', num(s.totalMeals)); set('#lt-extra', money(s.totalExtra)); set('#lt-dep', money(s.totalDeposits)); set('#lt-exp', money(s.totalExpense)); set('#lt-taken', money(s.totalCashTaken)); set('#lt-bal', money(s.balanceInHand));
    state.members.forEach((m) => {
      set(`[data-tot-meals="${m.id}"]`, num(s.memberTotals[m.id].meals));
      set(`[data-tot-deps="${m.id}"]`, money(s.memberTotals[m.id].deposits));
    });
  }

  /* ---------------- Members ---------------- */
  function membersResultsData(s) {
    const filteredMembers = state.members.filter((m) => {
      if (memberFilter === 'all') return true;
      return statusFor(s.memberTotals[m.id].balance).cls === memberFilter;
    });
    const cards = filteredMembers.map((m) => {
      const i = state.members.indexOf(m);
      const t = s.memberTotals[m.id], st = statusFor(t.balance);
      const initials = m.name.trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
      return `<article class="member-card">
        <div class="member-top"><div class="avatar t${i % 4}">${esc(initials)}</div><div class="member-name"><strong>${esc(m.name)}</strong><span>${num(t.meals)} meals this period</span></div></div>
        <section class="member-net" aria-label="${esc(m.name)} net paid calculation">
          <div class="member-net-head"><span>Net paid</span><span class="member-net-hint">Deposits minus withdrawals</span></div>
          <strong class="member-net-value ${balClass(t.netPaid)}">${money(t.netPaid, true)}</strong>
          <div class="member-net-breakdown"><span>Deposited <b>${money(t.deposits)}</b></span><span>Cash withdrawn <b>${money(t.cashTaken)}</b></span></div>
        </section>
        <div class="member-settlement">
          <div class="member-settlement-cost"><span>Meal cost</span><b>${money(t.cost, true)}</b></div>
          <div class="member-settlement-balance"><span>Remaining after meals</span><div><strong class="${balClass(t.balance)}">${money(Math.abs(t.balance), true)}</strong><span class="pill ${st.cls}">${st.label}</span></div></div>
        </div>
        <div class="member-actions"><button class="btn btn-quiet btn-sm" data-action="edit-member" data-member="${esc(m.id)}">Rename</button><button class="btn btn-danger btn-sm" data-action="remove-member" data-member="${esc(m.id)}">Remove</button></div></article>`;
    }).join('');
    const gridHtml = cards
      ? `<section class="member-grid">${cards}</section>`
      : `<section class="panel"><div class="empty"><strong>No members match this filter</strong><p>Switch back to all members to view everyone.</p></div></section>`;
    const metaHtml = `<span class="members-toolbar-hint">Showing <b id="member-filter-count">${filteredMembers.length}</b> of <span id="member-filter-total">${state.members.length}</span> members</span><button type="button" class="link-btn member-reset-link${memberFilter !== 'all' ? ' is-visible' : ''}" id="member-reset-link" data-member-filter="all"${memberFilter === 'all' ? ' tabindex="-1" aria-hidden="true"' : ''}>Show all members</button>`;
    return { filteredCount: filteredMembers.length, gridHtml, metaHtml };
  }

  function applyMemberFilter(nextFilter) {
    const normalized = nextFilter || 'all';
    if (memberFilter === normalized && $('#member-results')) return;
    memberFilter = normalized;
    root.querySelectorAll('.member-filter-tile[data-member-filter]').forEach((tile) => {
      const active = tile.dataset.memberFilter === memberFilter;
      tile.classList.toggle('is-active', active);
      tile.setAttribute('aria-pressed', String(active));
    });
    const resultsEl = $('#member-results');
    const metaEl = $('#member-filter-meta');
    if (!resultsEl || !metaEl) { renderCurrentPage(); return; }
    const s = calc();
    const { filteredCount, gridHtml } = membersResultsData(s);
    const countEl = $('#member-filter-count');
    const totalEl = $('#member-filter-total');
    if (countEl) countEl.textContent = String(filteredCount);
    if (totalEl) totalEl.textContent = String(state.members.length);
    const resetLink = $('#member-reset-link');
    if (resetLink) {
      const showReset = memberFilter !== 'all';
      resetLink.classList.toggle('is-visible', showReset);
      if (showReset) {
        resetLink.removeAttribute('tabindex');
        resetLink.removeAttribute('aria-hidden');
      } else {
        resetLink.setAttribute('tabindex', '-1');
        resetLink.setAttribute('aria-hidden', 'true');
      }
    }
    clearTimeout(memberFilterTimer);
    const seq = ++memberFilterSeq;
    const swap = () => {
      if (seq !== memberFilterSeq) return;
      const target = $('#member-results');
      if (!target) return;
      target.classList.remove('is-leaving');
      target.innerHTML = gridHtml;
      replayAnim(target, 'is-animating');
    };
    if (prefersReducedMotion()) { swap(); return; }
    resultsEl.classList.remove('is-animating');
    resultsEl.classList.add('is-leaving');
    memberFilterTimer = setTimeout(swap, 145);
  }

  function renderMembers() {
    const s = calc();
    const { gridHtml, metaHtml } = membersResultsData(s);
    const filterCards = [
      { key: 'all', label: 'All members', count: state.members.length, countClass: '', sub: `${state.members.length} total` },
      { key: 'owing', label: 'Owing', count: s.owingCount, countClass: s.owingCount ? 'neg' : '', sub: s.owingCount ? money(s.owingTotal, true) : 'All settled' },
      { key: 'credit', label: 'In credit', count: s.creditCount, countClass: s.creditCount ? 'pos' : '', sub: s.creditCount ? money(s.creditTotal, true) : 'None' },
      { key: 'settled', label: 'Settled', count: s.settledCount, countClass: '', sub: s.settledCount === state.members.length ? 'All clear' : 'Balanced' }
    ].map((f) => `
      <button type="button" class="member-filter-tile card ${memberFilter === f.key ? 'is-active' : ''}" data-member-filter="${f.key}" aria-pressed="${memberFilter === f.key}">
        <div class="tile-top"><span class="tile-label">${f.label}</span><span class="tile-dot ${f.key}"></span></div>
        <div class="tile-main"><strong class="tile-val ${f.countClass}">${f.count}</strong><span class="tile-sub">${f.sub}</span></div>
      </button>
    `).join('');

    root.innerHTML = `
      <section class="page-heading"><div><h1>Members</h1><p>Net paid = deposits − withdrawals. Remaining after meals = net paid − meal cost.</p></div><div class="heading-actions"><button class="btn btn-primary" data-action="add-member">${icon('plus')}Add member</button></div></section>
      <section class="member-filter-strip" role="group" aria-label="Filter members by balance status">
        <div class="member-filter-tiles">${filterCards}</div>
        <div class="member-filter-meta" id="member-filter-meta">${metaHtml}</div>
      </section>
      <div class="member-results" id="member-results">${gridHtml}</div>
      <p class="member-remove-note">Renaming keeps a member’s history. Removing deletes their meals and deposits from every saved period, but you can undo right after.</p>`;
  }

  function pushSectionHtml(cloudConnected) {
    if (!cloudConnected) {
      return `
        <article class="card"><h2>Background notifications</h2><p>Get 11:00 PM meal reminders and cloud sync alerts even when the app is closed.</p>
          <div class="callout"><strong>Connect Cloud sync first</strong>Sign in to Supabase in the Cloud sync card to register this device for push notifications.</div>
        </article>`;
    }
    if (!pushStatus && window.HLPush) {
      refreshPushStatus(true);
      return `
        <article class="card"><h2>Background notifications</h2><p>Get 11:00 PM meal reminders and cloud sync alerts even when the app is closed.</p>
          <div class="setting-row"><div><strong>Status</strong><span>Checking device support…</span></div></div>
        </article>`;
    }
    const ps = pushStatus || { supported: false, iosNeedsInstall: false, permission: 'default', subscribed: false, timezone: 'UTC', prefs: { notifyMealReminder: true, notifySyncUpdates: true } };
    if (!ps.supported) {
      const msg = ps.iosNeedsInstall
        ? '<strong>Add to Home Screen on iPhone / iPad</strong>Tap Share → Add to Home Screen, then open the installed app to turn on background notifications.'
        : '<strong>Not supported in this browser</strong>Open Hostel Ledger in a modern browser that supports Web Push notifications.';
      return `
        <article class="card"><h2>Background notifications</h2><p>Get 11:00 PM meal reminders and cloud sync alerts even when the app is closed.</p>
          <div class="callout">${msg}</div>
        </article>`;
    }
    const blocked = ps.permission === 'denied';
    const statusLabel = ps.subscribed
      ? '<span class="val val-ok">Enabled on this device</span>'
      : blocked
        ? '<span class="val val-bad">Blocked in browser settings</span>'
        : '<span>Off on this device</span>';
    const toggleBtn = ps.subscribed
      ? `<button class="btn btn-quiet btn-sm" data-action="push-disable" ${pushBusy ? 'disabled' : ''}>${pushBusy ? 'Working…' : 'Disable'}</button>`
      : `<button class="btn btn-primary btn-sm" data-action="push-enable" ${pushBusy || blocked ? 'disabled' : ''}>${pushBusy ? 'Enabling…' : 'Enable notifications'}</button>`;
    const prefsHtml = ps.subscribed ? `
      <div class="setting-row"><div><strong>11 PM meal reminder</strong><span>Notify at 11:00 PM (${esc(ps.timezone)}) if meals are missing.</span></div><button type="button" class="switch-btn" role="switch" aria-checked="${ps.prefs.notifyMealReminder ? 'true' : 'false'}" aria-label="11 PM meal reminder" data-push-pref="notifyMealReminder" ${pushBusy ? 'disabled' : ''}><span></span></button></div>
      <div class="setting-row"><div><strong>Cloud sync updates</strong><span>Notify when hostel mates sync changes.</span></div><button type="button" class="switch-btn" role="switch" aria-checked="${ps.prefs.notifySyncUpdates ? 'true' : 'false'}" aria-label="Cloud sync updates" data-push-pref="notifySyncUpdates" ${pushBusy ? 'disabled' : ''}><span></span></button></div>
      <div class="setting-row"><div><strong>Test notification</strong><span>Verify closed-app push delivery on this device.</span></div><button class="btn btn-quiet btn-sm" data-action="push-test" ${pushBusy ? 'disabled' : ''}>Send test</button></div>
    ` : blocked ? `<div class="callout"><strong>Permission blocked</strong>Allow notifications for this site in your browser or OS settings, then reload.</div>` : '';
    return `
      <article class="card"><h2>Background notifications</h2><p>Get 11:00 PM meal reminders and cloud sync alerts even when the app is closed.</p>
        <div class="setting-row"><div><strong>Status</strong>${statusLabel}</div>${toggleBtn}</div>
        ${prefsHtml}
      </article>`;
  }

  /* ---------------- Settings ---------------- */
  function renderSettings() {
    const periods = Object.values(state.periods).filter((p) => Object.keys(p.entries || {}).length).length;
    const backupLine = state.lastBackup ? new Date(state.lastBackup).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';
    const cloudConnected = !!(window.HLCloud && window.HLCloud.isConnected());
    const syncText = cloudConnected && cloudStatus.text ? cloudStatus.text : 'Connected';
    root.innerHTML = `
      <section class="page-heading"><div><h1>Settings</h1><p>${cloudConnected ? 'Appearance, cloud sync, backups and imports.' : 'Appearance, backups and imports. Your data is stored in this browser.'}</p></div></section>
      ${storageLoadError ? `<div class="alert bad">${icon('alert')}<div class="grow"><b>Saved data could not be read.</b> The original data has not been overwritten. Download a copy before restoring a valid backup.</div><button class="btn btn-quiet btn-sm" data-action="download-recovery-copy">Download original data</button></div>` : ''}
      <section class="card appearance"><div class="setting-row setting-row-compact"><div><strong>Theme</strong><span>Follow your device or pick one.</span></div><div class="seg" role="group" aria-label="Theme">${['system', 'light', 'dark'].map((v) => `<button type="button" data-theme-set="${v}" aria-pressed="${hlTheme.get() === v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div></div></section>
      <section class="settings-grid">
        <article class="card settings-card-cloud"><h2>Cloud sync</h2><p>Keeps the same mess data on every hostel mate’s phone. It works offline and syncs when you’re back online.</p>
          ${cloudConnected ? `
            <div class="setting-row"><div><strong>Status</strong><span class="val ${cloudStatusValClass(cloudStatus.cls)} js-cloud-status"><span class="js-cloud-status-text">${esc(syncText)}</span> · ${esc(window.HLCloud.getConfig().email)}</span></div><button class="btn btn-quiet btn-sm" data-action="supabase-disconnect">Disconnect</button></div>
            <div class="setting-row"><div><strong>Manual sync</strong><span>Push/pull latest updates.</span></div><button class="btn btn-primary btn-sm" data-action="supabase-sync">Sync now</button></div>
          ` : `
            <form id="supabase-form" class="supabase-form">
              <div><label class="field-label" for="sb-url">Supabase Project URL</label><input class="text-input" id="sb-url" type="url" placeholder="https://xyz.supabase.co" autocomplete="off" required /></div>
              <div><label class="field-label" for="sb-key">Supabase Anon Key</label><input class="text-input" id="sb-key" placeholder="eyJhbGciOi..." autocomplete="off" required /></div>
              <div><label class="field-label" for="sb-email">Mess Email</label><input class="text-input" id="sb-email" type="email" placeholder="mess@hostel.com" autocomplete="username" required /></div>
              <div><label class="field-label" for="sb-pass">Mess Password</label><input class="text-input" id="sb-pass" type="password" placeholder="••••••••" autocomplete="current-password" required /></div>
              <div><label class="field-label" for="sb-name">Your name (shown when figures clash)</label><input class="text-input" id="sb-name" maxlength="32" placeholder="Your name" autocomplete="off" /></div>
              <button class="btn btn-primary btn-sm" type="submit" id="supabase-connect">Connect &amp; Sync</button>
            </form>
          `}
        </article>
        <article class="card"><h2>This workspace</h2><p>A quick look at what’s saved.</p>
          <div class="setting-row"><div><strong>Current period</strong></div><div class="val">${periodLabel()}</div></div>
          <div class="setting-row"><div><strong>Periods with records</strong></div><div class="val">${periods}</div></div>
          <div class="setting-row"><div><strong>Days with records</strong></div><div class="val">${countEntries()}</div></div>
          <div class="setting-row"><div><strong>Last backup</strong></div><div class="val">${esc(backupLine)}</div></div>
          <div class="callout">${cloudConnected ? '<strong>Stored in this browser &amp; Supabase</strong>Syncs across your devices when connected. Download a backup anytime.' : '<strong>Stored in this browser</strong>Connect Cloud sync to share across devices, or download a backup anytime.'}</div>
        </article>
        ${pushSectionHtml(cloudConnected)}
        <article class="card settings-card-full"><h2>Your data</h2><p>${cloudConnected ? 'Your data is also kept in the cloud. A backup file is an extra safety copy.' : 'Download a backup regularly. It’s the only copy outside this browser.'}</p>
          <div class="setting-row"><div><strong>Download backup</strong><span>Members and every period in one file (.json).</span></div><button class="btn btn-primary btn-sm" data-action="export-backup">${icon('download')}Download</button></div>
          <div class="setting-row"><div><strong>Restore from backup</strong><span>Replaces what’s in this browser with a backup file.</span></div><button class="btn btn-quiet btn-sm" data-action="import-backup">${icon('upload')}Restore</button></div>
          <div class="setting-row"><div><strong>Import your Excel tracker</strong><span>Choose the .xlsx workbook (its “Daily Log” sheet) or a CSV.</span></div><button class="btn btn-quiet btn-sm" data-action="import-file">${icon('upload')}Import</button></div>
          <div class="setting-row"><div><strong>Export this period to Excel (.xlsx)</strong><span>Formatted workbook with dates, totals and a member summary.</span></div><button class="btn btn-quiet btn-sm" data-action="export-excel">${icon('download')}Export</button></div>
          <div class="setting-row"><div><strong>Download Summary PDF</strong><span>Formatted statement with member settlement and chart.</span></div><button class="btn btn-quiet btn-sm" data-action="export-pdf">${icon('download')}Download</button></div>
        </article>
      </section>
      <section class="card danger-zone"><h2>Start over</h2><p>Remove every member figure and period from this ${cloudConnected ? 'device. The shared cloud copy is kept.' : 'browser.'} <strong class="danger-note-strong">Download a backup first if you might need it.</strong></p>
        <div class="setting-row"><div><strong>Erase all data</strong><span>Leaves one placeholder member named User and an empty ledger.</span></div><button class="btn btn-danger btn-sm" data-action="reset-all">Erase everything</button></div></section>`;
  }

  /* ---------------- Page routing ---------------- */
  function updateChrome() {
    periodPicker.value = state.currentPeriod;
    $('#period-range').textContent = `to ${fmtDate(periodEnd(), { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const isThisMonth = state.currentPeriod === thisMonthKey();
    const periodTodayBtn = $('#period-today');
    if (periodTodayBtn) {
      periodTodayBtn.classList.toggle('is-active', isThisMonth);
      periodTodayBtn.setAttribute('aria-pressed', String(isThisMonth));
      periodTodayBtn.textContent = 'This month';
    }
    document.querySelectorAll('.nav-item').forEach((b) => {
      const on = b.dataset.page === activePage;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.title = `${{ overview: 'Overview', log: 'Daily log', members: 'Members', settings: 'Settings' }[activePage]} · Hostel Ledger`;
    updateSaveChip();
  }

  function disconnectChartReveal() {
    if (chartRevealRaf) { cancelAnimationFrame(chartRevealRaf); chartRevealRaf = 0; }
    if (chartObserver) { chartObserver.disconnect(); chartObserver = null; }
  }

  function observeChartReveal() {
    disconnectChartReveal();
    const chartEl = $('#cash-flow-chart');
    if (!chartEl || chartEl.classList.contains('is-inview')) return;
    if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
      chartEl.classList.add('is-inview');
      return;
    }
    chartRevealRaf = requestAnimationFrame(() => {
      chartRevealRaf = 0;
      const el = $('#cash-flow-chart');
      if (!el || !el.isConnected || el.classList.contains('is-inview')) return;
      chartObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            el.classList.add('is-inview');
            disconnectChartReveal();
            break;
          }
        }
      }, { threshold: 0.25, rootMargin: '0px 0px -24px 0px' });
      chartObserver.observe(el);
    });
  }

  function renderCurrentPage() {
    disconnectChartReveal();
    const sc = root.querySelector('.log-scroll');
    const keep = sc ? { t: sc.scrollTop, l: sc.scrollLeft } : null;
    if (activePage === 'overview') renderOverview();
    else if (activePage === 'log') renderDailyLog();
    else if (activePage === 'members') renderMembers();
    else renderSettings();
    if (keep && activePage === 'log') { const n = root.querySelector('.log-scroll'); if (n) { n.scrollTop = keep.t; n.scrollLeft = keep.l; } }
    if (activePage === 'overview') observeChartReveal();
    updateChrome();
  }

  function crossfadeRootRender(onAfterSwap) {
    clearTimeout(pageLeaveTimer);
    clearTimeout(pageEnterTimer);
    clearTimeout(logFilterTimer);
    clearTimeout(memberFilterTimer);
    logFilterSeq++;
    memberFilterSeq++;
    const seq = ++pageNavSeq;
    updateChrome();
    const runSwap = () => {
      if (seq !== pageNavSeq) return;
      root.classList.remove('is-leaving');
      renderCurrentPage();
      replayAnim(root, 'enter');
      pageEnterTimer = setTimeout(() => { if (seq === pageNavSeq) root.classList.remove('enter'); }, 520);
      if (onAfterSwap) onAfterSwap();
    };
    if (prefersReducedMotion()) { runSwap(); return; }
    root.classList.remove('enter');
    root.classList.add('is-leaving');
    pageLeaveTimer = setTimeout(runSwap, 150);
  }

  function switchPage(page) {
    if (page === activePage) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    activePage = page;
    crossfadeRootRender(() => {
      window.scrollTo({ top: 0 });
      if (page === 'log') requestAnimationFrame(() => scrollLogToToday(false));
      if (page === 'settings' && window.HLCloud && window.HLCloud.isConnected() && window.HLPush) {
        refreshPushStatus(true).catch(() => {});
      }
    });
  }

  function scrollLogToToday(smooth = false) {
    const sc = root.querySelector('.log-scroll');
    const row = root.querySelector('tr.is-today') || root.querySelector(`input[data-date="${defaultEntryDate()}"]`)?.closest('tr');
    if (sc && row) {
      sc.scrollTo({ top: Math.max(0, row.offsetTop - 120), behavior: smooth ? 'smooth' : 'auto' });
      if (smooth) {
        row.classList.remove('is-flash');
        void row.offsetWidth;
        row.classList.add('is-flash');
      }
    }
  }

  function setPeriod(key) {
    if (key === state.currentPeriod) return;
    state.currentPeriod = key;
    ensurePeriod(key);
    saveState();
    crossfadeRootRender(() => {
      if (activePage === 'log') requestAnimationFrame(() => scrollLogToToday(false));
    });
  }

  /* ---------------- Entry dialog (record a whole day) ---------------- */
  function defaultEntryDate() {
    const days = periodDays();
    const t = todayKey();
    if (days.includes(t)) return t;
    const s = calc();
    let last = -1;
    s.daily.forEach((d, i) => { if (d.hasActivity) last = i; });
    return days[Math.min(last + 1, days.length - 1)];
  }

  function openEntry(date) {
    const days = periodDays();
    entryDate = date && days.includes(date) ? date : defaultEntryDate();
    renderEntry();
    if (!entryDialog.open) {
      resetDialogState(entryDialog);
      entryDialog.showModal();
    }
  }

  function renderEntry() {
    const days = periodDays(), idx = days.indexOf(entryDate);
    const e = getEntry(entryDate);
    const s = calc();
    const today = todayKey();
    const isToday = entryDate === today;
    const options = days.map((d, i) => `<option value="${d}" ${d === entryDate ? 'selected' : ''}>${esc(dayLabel(d))} · Day ${i + 1}${s.daily[i].hasActivity ? ' ●' : ''}</option>`).join('');
    const mealRows = state.members.map((m) => `<div class="e-row"><span class="e-name">${esc(m.name)}</span><div class="stepper"><button type="button" data-step="-1" data-m="${esc(m.id)}" aria-label="One less meal for ${esc(m.name)}">−</button><input class="e-in" data-f="meal" data-m="${esc(m.id)}" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${e.meals[m.id] || ''}" aria-label="${esc(m.name)} meals" /><button type="button" data-step="1" data-m="${esc(m.id)}" aria-label="One more meal for ${esc(m.name)}">${icon('plus')}</button></div></div>`).join('');
    const depRows = state.members.map((m) => `<div class="e-row"><span class="e-name">${esc(m.name)}</span><div class="money-in"><i>৳</i><input class="e-in" data-f="deposit" data-m="${esc(m.id)}" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${e.deposits[m.id] || ''}" aria-label="${esc(m.name)} deposit" /></div></div>`).join('');
    const withdrawalRows = e.withdrawals.map((w, i) => withdrawalRowHtml(w, i)).join('');
    entryForm.innerHTML = `
      <div class="modal-head"><h2 id="entry-title">Record entry<span class="entry-today-tag" id="entry-today-tag"${isToday ? '' : ' hidden'}>Today</span></h2><button class="icon-btn" type="button" data-e="cancel" aria-label="Close">${icon('close')}</button></div>
      <div class="day-nav"><button class="icon-btn" type="button" data-e="prev" aria-label="Previous day" ${idx <= 0 ? 'disabled' : ''}>${icon('chevL')}</button><select id="entry-date" aria-label="Day">${options}</select><button class="btn btn-quiet btn-sm entry-today-btn${isToday ? ' is-active' : ''}" type="button" data-e="today" aria-pressed="${isToday}">Today</button><button class="icon-btn" type="button" data-e="next" aria-label="Next day" ${idx >= days.length - 1 ? 'disabled' : ''}>${icon('chevR')}</button></div>
      <div class="modal-body">
        <div class="entry-cols"><div class="entry-meals-col"><h3>Meals eaten</h3>${mealRows}</div>
        <div class="entry-deps-col"><h3>Member deposits (৳)</h3>${depRows}</div>
        <div class="quick-fill"><div class="quick-fill-left"><button type="button" class="btn btn-quiet btn-sm" data-e="all1"><span class="quick-label-full">Everyone 1 meal</span><span class="quick-label-short">All 1 meal</span></button><button type="button" class="btn btn-quiet btn-sm" data-e="copy-prev" ${idx <= 0 ? 'disabled' : ''}><span class="quick-label-full">Same as yesterday</span><span class="quick-label-short">Copy yesterday</span></button></div><button type="button" class="btn btn-ghost btn-sm" data-e="clear-meals">Clear</button></div></div>
        <div class="entry-shared"><div><h3>Extra deposit to shared pool (৳)</h3><div class="money-in"><i>৳</i><input class="e-in e-in-wide" data-f="extra" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${e.extra || ''}" aria-label="Extra deposit" /></div></div>
        <div><h3>Kitchen expense today (৳)</h3><div class="money-in"><i>৳</i><input class="e-in e-in-wide" data-f="expense" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${e.expense || ''}" aria-label="Kitchen expense" /></div></div></div>
        <section class="withdrawal-section" aria-labelledby="withdrawal-heading">
          <div class="withdrawal-head"><div><h3 id="withdrawal-heading">Cash withdrawals</h3><p>Add one separate record each time someone takes cash.</p></div><button type="button" class="btn btn-quiet btn-sm" data-e="add-withdrawal">${icon('plus')}Add withdrawal</button></div>
          <div class="withdrawal-list" id="withdrawal-list">${withdrawalRows || '<div class="withdrawals-empty">No cash withdrawn on this day.</div>'}</div>
          <p class="withdrawal-note">A member withdrawal reduces that person’s net paid amount. “Shared / other” reduces shared cash only.</p>
        </section>
        <div class="entry-sum" id="entry-sum">
          <span>Meals <b data-entry-sum="meals"></b></span>
          <span>${responsiveLabel('Gross deposits', 'Deposits')} <b data-entry-sum="deposits"></b></span>
          <span>Expense <b data-entry-sum="expense"></b></span>
          <span>Withdrawals <b data-entry-sum="withdrawals"></b></span>
          <span class="entry-net-cash">Net after withdrawals <b data-entry-sum="netCash"></b></span>
        </div>
      </div>
      <div class="modal-actions"><button class="btn btn-quiet entry-cancel" type="button" data-e="cancel">Cancel</button><div class="entry-save-actions"><button class="btn btn-quiet entry-save-next" type="button" data-e="save-next" ${idx >= days.length - 1 ? 'disabled' : ''}>Save &amp; next day</button><button class="btn btn-primary entry-save" type="submit">Save</button></div></div>`;
    updateEntrySummary();
  }

  function withdrawalRowHtml(withdrawal = {}, index = 0) {
    const id = String(withdrawal.id || makeId());
    const options = state.members.map((m) => `<option value="${esc(m.id)}" ${m.id === withdrawal.takenBy ? 'selected' : ''}>${esc(m.name)}</option>`).join('');
    return `<div class="withdrawal-item" data-wid="${esc(id)}">
      <div class="withdrawal-item-head"><strong>Withdrawal ${index + 1}</strong><button type="button" class="withdrawal-remove" data-e="remove-withdrawal" data-wid="${esc(id)}" aria-label="Remove withdrawal ${index + 1}" title="Remove withdrawal ${index + 1}">${icon('close')}</button></div>
      <label class="withdrawal-field"><span>Amount (৳)</span><div class="money-in"><i>৳</i><input class="e-in" data-f="withdrawal-amount" data-wid="${esc(id)}" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${withdrawal.amount ? esc(String(withdrawal.amount)) : ''}" aria-label="Withdrawal ${index + 1} amount" /></div></label>
      <label class="withdrawal-field"><span>Taken by</span><select class="text-input" data-f="withdrawal-taker" data-wid="${esc(id)}" aria-label="Who took withdrawal ${index + 1}"><option value="" ${!withdrawal.takenBy ? 'selected' : ''}>Shared / other</option>${options}</select></label>
    </div>`;
  }

  function pulseEntryNode(el) {
    if (!el || prefersReducedMotion()) return;
    el.classList.remove('is-entry-changed');
    requestAnimationFrame(() => {
      if (entryDialog.open && el.isConnected) el.classList.add('is-entry-changed');
    });
  }

  function syncEntryValue(input, nextRaw) {
    if (!input) return;
    const nextStr = nonNegative(nextRaw) > 0 ? String(nextRaw) : '';
    const changed = nonNegative(input.value) !== nonNegative(nextStr);
    if (input.value !== nextStr) input.value = nextStr;
    if (changed) pulseEntryNode(input);
  }

  const entryInputs = () => Array.from(entryForm.querySelectorAll('input[data-f], select[data-f]'));
  function readWithdrawalDrafts() {
    return Array.from(entryForm.querySelectorAll('.withdrawal-item')).map((row) => ({
      id: row.dataset.wid || makeId(),
      amount: row.querySelector('[data-f="withdrawal-amount"]')?.value || '',
      takenBy: row.querySelector('[data-f="withdrawal-taker"]')?.value || ''
    }));
  }
  function validWithdrawalDrafts() {
    return readWithdrawalDrafts().map((w) => ({ id: w.id, amount: nonNegative(w.amount), takenBy: w.takenBy }))
      .filter((w) => w.amount > 0);
  }
  function readEntryTotals() {
    let meals = 0, dep = 0, extra = 0, expense = 0;
    entryInputs().forEach((i) => {
      if (i.dataset.f === 'withdrawal-taker') return;
      const v = nonNegative(i.value);
      if (i.dataset.f === 'meal') meals += v; else if (i.dataset.f === 'deposit') dep += v;
      else if (i.dataset.f === 'extra') extra = v; else if (i.dataset.f === 'expense') expense = v;
    });
    const withdrawals = validWithdrawalDrafts();
    const cashTaken = sumWithdrawals(withdrawals);
    return { meals, dep, extra, expense, cashTaken, netCash: round3(dep + extra - cashTaken), withdrawalCount: withdrawals.length };
  }
  function updateEntrySummary({ animate = false } = {}) {
    const t = readEntryTotals();
    const el = $('#entry-sum');
    if (!el) return;
    const values = {
      meals: num(t.meals),
      deposits: money(t.dep + t.extra),
      expense: money(t.expense),
      withdrawals: `${t.withdrawalCount} · ${money(t.cashTaken)}`,
      netCash: money(t.netCash)
    };
    Object.entries(values).forEach(([key, text]) => {
      const target = el.querySelector(`[data-entry-sum="${key}"]`);
      if (!target || target.textContent === text) return;
      target.textContent = text;
      if (animate) pulseEntryNode(target);
    });
  }
  function renderWithdrawalDrafts(drafts) {
    const list = $('#withdrawal-list');
    if (!list) return;
    list.innerHTML = drafts.length ? drafts.map((w, i) => withdrawalRowHtml({ ...w, amount: w.amount === '' ? 0 : w.amount }, i)).join('')
      : '<div class="withdrawals-empty">No cash withdrawn on this day.</div>';
    updateEntrySummary();
  }
  function syncWithdrawalsToEntry(withdrawals) {
    const list = $('#withdrawal-list');
    if (!list) return;
    const nextList = Array.isArray(withdrawals) ? withdrawals : [];
    const curItems = Array.from(list.querySelectorAll('.withdrawal-item'));
    if (nextList.length === 0) {
      if (curItems.length > 0 || !list.querySelector('.withdrawals-empty')) {
        list.innerHTML = '<div class="withdrawals-empty">No cash withdrawn on this day.</div>';
        pulseEntryNode(list.firstElementChild);
      }
      return;
    }
    if (curItems.length === 0) {
      list.innerHTML = nextList.map((w, i) => withdrawalRowHtml(w, i)).join('');
      return;
    }
    const common = Math.min(curItems.length, nextList.length);
    for (let i = 0; i < common; i++) {
      const row = curItems[i];
      const w = nextList[i];
      const id = String(w.id || makeId());
      row.dataset.wid = id;
      const rm = row.querySelector('[data-e="remove-withdrawal"]');
      if (rm) rm.dataset.wid = id;
      const amtIn = row.querySelector('[data-f="withdrawal-amount"]');
      if (amtIn) {
        amtIn.dataset.wid = id;
        syncEntryValue(amtIn, w.amount);
      }
      const takerSel = row.querySelector('[data-f="withdrawal-taker"]');
      if (takerSel) {
        takerSel.dataset.wid = id;
        const nextTaker = w.takenBy || '';
        if (takerSel.value !== nextTaker) {
          takerSel.value = nextTaker;
          pulseEntryNode(takerSel);
        }
      }
    }
    if (curItems.length > nextList.length) {
      for (let i = nextList.length; i < curItems.length; i++) curItems[i].remove();
    } else if (nextList.length > curItems.length) {
      const extraHtml = nextList.slice(curItems.length).map((w, j) => withdrawalRowHtml(w, curItems.length + j)).join('');
      list.insertAdjacentHTML('beforeend', extraHtml);
    }
  }
  function syncEntryToDate(nextDate, rebuildOptions = false) {
    const days = periodDays();
    const dateChanged = entryDate !== nextDate;
    entryDate = nextDate;
    const idx = days.indexOf(entryDate);
    const e = getEntry(entryDate);
    const s = calc();
    const today = todayKey();
    const isToday = entryDate === today;

    const todayTag = $('#entry-today-tag');
    if (todayTag) {
      const wasHidden = todayTag.hidden;
      todayTag.hidden = !isToday;
      if (wasHidden && isToday) pulseEntryNode(todayTag);
    }

    const dateSel = $('#entry-date');
    if (dateSel) {
      if (rebuildOptions) {
        dateSel.innerHTML = days.map((d, i) => `<option value="${d}" ${d === entryDate ? 'selected' : ''}>${esc(dayLabel(d))} · Day ${i + 1}${s.daily[i].hasActivity ? ' ●' : ''}</option>`).join('');
      } else {
        Array.from(dateSel.options).forEach((opt, i) => {
          const d = days[i];
          if (!d) return;
          const nextText = `${dayLabel(d)} · Day ${i + 1}${s.daily[i].hasActivity ? ' ●' : ''}`;
          if (opt.textContent !== nextText) opt.textContent = nextText;
        });
        dateSel.value = entryDate;
      }
      if (dateChanged) pulseEntryNode(dateSel);
    }

    const prevBtn = entryForm.querySelector('[data-e="prev"]');
    const nextBtn = entryForm.querySelector('[data-e="next"]');
    const todayBtn = entryForm.querySelector('[data-e="today"]');
    const copyPrevBtn = entryForm.querySelector('[data-e="copy-prev"]');
    const saveNextBtn = entryForm.querySelector('[data-e="save-next"]');
    const prevFocus = document.activeElement;
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= days.length - 1;
    if (copyPrevBtn) copyPrevBtn.disabled = idx <= 0;
    if (saveNextBtn) saveNextBtn.disabled = idx >= days.length - 1;
    if (todayBtn) {
      todayBtn.classList.toggle('is-active', isToday);
      todayBtn.setAttribute('aria-pressed', String(isToday));
    }
    if (prevFocus && prevFocus.disabled && entryForm.contains(prevFocus)) {
      const fallback = prevFocus === prevBtn ? nextBtn : prevFocus === nextBtn ? prevBtn : null;
      (fallback && !fallback.disabled ? fallback : dateSel)?.focus();
    }

    entryForm.querySelectorAll('input[data-f="meal"]').forEach((input) => {
      syncEntryValue(input, e.meals[input.dataset.m]);
    });
    entryForm.querySelectorAll('input[data-f="deposit"]').forEach((input) => {
      syncEntryValue(input, e.deposits[input.dataset.m]);
    });
    syncEntryValue(entryForm.querySelector('input[data-f="extra"]'), e.extra);
    syncEntryValue(entryForm.querySelector('input[data-f="expense"]'), e.expense);
    syncWithdrawalsToEntry(e.withdrawals);
    updateEntrySummary({ animate: true });
  }
  function commitEntry() {
    if (blockIfRecoveryNeeded()) return false;
    const fields = entryInputs();
    fields.filter((i) => !['withdrawal-amount', 'withdrawal-taker'].includes(i.dataset.f))
      .forEach((i) => setEntryValue(entryDate, i.dataset.f, i.dataset.m || null, i.value));
    setEntryWithdrawals(entryDate, validWithdrawalDrafts());
    const saved = saveState();
    renderCurrentPage();
    if (!saved) showToast('This entry could not be saved in this browser. Download a backup before leaving.', { error: true });
    return saved;
  }
  function gotoEntryDay(date) {
    if (!date || date === entryDate) return;
    if (commitEntry()) syncEntryToDate(date);
  }

  entryForm.addEventListener('submit', (ev) => { ev.preventDefault(); if (!commitEntry()) return; closeDialogSmooth(entryDialog); showToast(`Saved ${fmtDate(entryDate, { weekday: 'short', day: 'numeric', month: 'short' })}.`); });
  entryForm.addEventListener('input', (ev) => {
    const i = ev.target.closest('input[data-f]');
    if (!i) return;
    if (i.dataset.f !== 'takenBy') {
      const c = cleanTyped(i.value);
      if (c !== i.value) i.value = c;
    }
    updateEntrySummary();
  });
  entryForm.addEventListener('focusin', (ev) => { if (ev.target.matches('input[data-f]')) ev.target.select(); });
  entryForm.addEventListener('change', (ev) => {
    if (ev.target.id === 'entry-date') gotoEntryDay(ev.target.value);
    else if (ev.target.matches('[data-f="withdrawal-taker"]')) updateEntrySummary();
  });
  entryForm.addEventListener('click', (ev) => {
    const step = ev.target.closest('[data-step]');
    if (step) {
      const input = entryForm.querySelector(`input[data-f="meal"][data-m="${step.dataset.m}"]`);
      if (!input) return;
      input.value = String(Math.max(0, round3(toNumber(input.value) + Number(step.dataset.step)))).replace(/^0$/, '');
      updateEntrySummary();
      return;
    }
    const b = ev.target.closest('[data-e]');
    if (!b) return;
    const days = periodDays(), idx = days.indexOf(entryDate), act = b.dataset.e;
    if (act === 'cancel') closeDialogSmooth(entryDialog);
    else if (act === 'add-withdrawal') {
      const drafts = readWithdrawalDrafts();
      drafts.push({ id: makeId(), amount: '', takenBy: '' });
      renderWithdrawalDrafts(drafts);
      const latest = entryForm.querySelector('.withdrawal-item:last-child [data-f="withdrawal-amount"]');
      latest?.focus();
    }
    else if (act === 'remove-withdrawal') {
      const row = b.closest('.withdrawal-item');
      const wid = b.dataset.wid;
      if (row && !prefersReducedMotion()) {
        row.classList.add('is-removing');
        setTimeout(() => renderWithdrawalDrafts(readWithdrawalDrafts().filter((w) => w.id !== wid)), 155);
      } else {
        renderWithdrawalDrafts(readWithdrawalDrafts().filter((w) => w.id !== wid));
      }
      return;
    }
    else if (act === 'prev' && idx > 0) gotoEntryDay(days[idx - 1]);
    else if (act === 'next' && idx < days.length - 1) gotoEntryDay(days[idx + 1]);
    else if (act === 'today') {
      const today = todayKey();
      if (days.includes(today)) {
        if (entryDate !== today) gotoEntryDay(today);
      } else if (commitEntry()) {
        state.currentPeriod = thisMonthKey();
        ensurePeriod(state.currentPeriod);
        saveState();
        renderCurrentPage();
        syncEntryToDate(today, true);
      }
    }
    else if (act === 'save-next') {
      const next = days[idx + 1];
      if (!next || !commitEntry()) return;
      syncEntryToDate(next);
      showToast('Saved. Now on the next day.');
    }
    else if (act === 'all1') {
      entryForm.querySelectorAll('input[data-f="meal"]').forEach((i) => syncEntryValue(i, 1));
      updateEntrySummary({ animate: true });
    }
    else if (act === 'clear-meals') {
      entryForm.querySelectorAll('input[data-f="meal"]').forEach((i) => syncEntryValue(i, ''));
      updateEntrySummary({ animate: true });
    }
    else if (act === 'copy-prev' && idx > 0) {
      const prev = getEntry(days[idx - 1]);
      entryForm.querySelectorAll('input[data-f="meal"]').forEach((i) => syncEntryValue(i, prev.meals[i.dataset.m] || ''));
      updateEntrySummary({ animate: true });
    }
    else updateEntrySummary();
  });

  /* ---------------- Members actions ---------------- */
  function openMemberDialog(mode, id = null) {
    editingMemberId = mode === 'edit' ? id : null;
    const m = editingMemberId ? state.members.find((x) => x.id === editingMemberId) : null;
    $('#member-title').textContent = m ? 'Rename member' : 'Add a member';
    $('#member-name').value = m ? m.name : '';
    $('#member-save').textContent = m ? 'Save name' : 'Add member';
    resetDialogState(memberDialog);
    memberDialog.showModal();
    setTimeout(() => { const i = $('#member-name'); i.focus(); i.select(); }, 30);
  }
  $('#member-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (blockIfRecoveryNeeded()) return;
    const name = $('#member-name').value.trim().slice(0, 32);
    if (!name) return;
    if (state.members.some((m) => m.name.toLowerCase() === name.toLowerCase() && m.id !== editingMemberId)) { showToast(`${name} is already added.`, { error: true }); return; }
    if (editingMemberId) {
      const target = state.members.find((m) => m.id === editingMemberId);
      if (!target) return;
      target.name = name;
      showToast('Name updated.');
    } else { const dropped = dropUnusedPlaceholder(); state.members.push({ id: makeId(), name }); showToast(dropped ? `${name} added. Placeholder “${PLACEHOLDER_NAME}” removed.` : `${name} added.`); }
    saveState(); closeDialogSmooth(memberDialog); renderCurrentPage();
  });
  $('#member-close').addEventListener('click', () => closeDialogSmooth(memberDialog));
  $('#member-cancel').addEventListener('click', () => closeDialogSmooth(memberDialog));

  /* The starter member "User" is only a placeholder: once real members arrive and it holds no figures, it goes away. */
  function dropUnusedPlaceholder() {
    const ph = state.members.find((m) => m.id === PLACEHOLDER_ID && m.name === PLACEHOLDER_NAME);
    if (!ph) return false;
    const used = Object.values(state.periods).some((p) => Object.values((p && p.entries) || {}).some((e) =>
      (e.meals && e.meals[ph.id]) || (e.deposits && e.deposits[ph.id]) || (Array.isArray(e.withdrawals) && e.withdrawals.some((w) => w.takenBy === ph.id))));
    if (used) return false;
    state.members = state.members.filter((m) => m !== ph);
    return true;
  }

  async function removeMember(id) {
    if (blockIfRecoveryNeeded()) return;
    const member = state.members.find((m) => m.id === id);
    if (!member) return;
    if (state.members.length <= 1) { showToast('At least one member must remain.', { error: true }); return; }
    const ok = await askConfirm({ title: `Remove ${member.name}?`, message: 'Their meals and deposits will be removed from every saved period. Any cash withdrawals assigned to them will remain recorded as shared / other. You can undo right after.', confirmLabel: 'Remove member', danger: true, confirmationText: member.name, confirmationPrompt: `Type ${member.name} to confirm member removal.` });
    if (!ok) return;
    const snapshot = JSON.stringify(state);
    state.members = state.members.filter((m) => m.id !== id);
    for (const p of Object.values(state.periods)) {
      for (const [date, e] of Object.entries(p.entries || {})) {
        if (e.meals) delete e.meals[id];
        if (e.deposits) delete e.deposits[id];
        if (Array.isArray(e.withdrawals)) e.withdrawals.forEach((w) => { if (w.takenBy === id) w.takenBy = ''; });
        else if (e.takenBy === id) e.takenBy = '';
        if (!entryHasActivity(e)) delete p.entries[date];
      }
    }
    saveState(); renderCurrentPage();
    showToast(`${member.name} removed.`, { action: { label: 'Undo', fn: () => { state = normalizeState(JSON.parse(snapshot)); saveState(); renderCurrentPage(); showToast(`${member.name} restored.`); } } });
  }

  /* ---------------- Files: download helpers ---------------- */
  function download(filename, content, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function downloadRecoveryCopy() {
    if (typeof rawSavedData !== 'string' || !rawSavedData.length) {
      showToast('No readable original data copy is available in this browser.', { error: true });
      return;
    }
    download(`hostel-ledger-recovery-copy-${todayKey()}.json`, rawSavedData, 'application/json;charset=utf-8');
    showToast('Original saved data downloaded without changes.');
  }

  function exportBackup() {
    if (storageLoadError) { downloadRecoveryCopy(); return; }
    state.lastBackup = new Date().toISOString();
    saveState();
    download(`hostel-ledger-backup-${todayKey()}.json`, JSON.stringify(state, null, 2), 'application/json;charset=utf-8');
    showToast('Backup downloaded. Keep it somewhere safe.');
    if (activePage === 'overview' || activePage === 'settings') renderCurrentPage();
  }

  /* ---------------- Lazy Excel (.xlsx) & CSV loader ---------------- */
  let xlsxLoaderPromise = null;
  function loadXlsxIo() {
    if (window.hlXlsxIo) return Promise.resolve(window.hlXlsxIo);
    if (!xlsxLoaderPromise) {
      xlsxLoaderPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'xlsx-io.js';
        s.async = true;
        s.onload = () => (window.hlXlsxIo ? resolve(window.hlXlsxIo) : reject(new Error('Excel tools failed to initialize.')));
        s.onerror = () => {
          xlsxLoaderPromise = null;
          reject(new Error('Could not load Excel tools. Please check your connection.'));
        };
        document.head.appendChild(s);
      });
    }
    return xlsxLoaderPromise;
  }
  const xlsxContext = () => ({
    round3, calc, periodLabel, getEntry, nonNegative, statusFor, periodDays, download, showToast,
    blockIfRecoveryNeeded, ensurePeriod, dateKey, dateFromKey, periodLen, addDays, sumWithdrawals,
    fmtDate, askConfirm, makeId, saveState, renderCurrentPage, getState: () => state,
    dropUnusedPlaceholder, placeholderName: PLACEHOLDER_NAME
  });
  async function exportExcel() {
    const mod = await loadXlsxIo();
    mod.exportExcel(xlsxContext());
  }

  let pdfLoaderPromise = null;
  function loadPdfExport() {
    if (window.hlPdfExport) return Promise.resolve(window.hlPdfExport);
    if (!pdfLoaderPromise) {
      pdfLoaderPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'pdf-export.js';
        s.async = true;
        s.onload = () => (window.hlPdfExport ? resolve(window.hlPdfExport) : reject(new Error('PDF tools failed to initialize.')));
        s.onerror = () => {
          pdfLoaderPromise = null;
          reject(new Error('Could not load PDF tools. Please check your connection.'));
        };
        document.head.appendChild(s);
      });
    }
    return pdfLoaderPromise;
  }
  async function exportPdf() {
    try {
      const mod = await loadPdfExport();
      await mod.exportPdf(xlsxContext());
    } catch (err) {
      showToast(err.message || 'Could not generate PDF.', { error: true });
    }
  }

  async function copyText(text) {
    try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch (e) { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text; ta.className = 'clipboard-helper'; ta.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  async function copySummary() {
    const s = calc();
    const chatMoney = (value) => {
      const n = Math.round((Number(value) || 0) * 100) / 100;
      const isWhole = Math.abs(n - Math.round(n)) < 0.005;
      const formatted = Math.abs(n).toLocaleString('en-IN', {
        minimumFractionDigits: isWhole ? 0 : 2,
        maximumFractionDigits: isWhole ? 0 : 2
      });
      return `${n < -0.005 ? '−৳' : '৳'}${formatted}`;
    };

    const div = '━━━━━━━━━━━━━━━━━━━━';
    const lines = [
      '📊 *HOSTEL LEDGER*',
      `🗓 *${periodLabel()}*`,
      div,
      '',
      '💰 *FINANCIAL OVERVIEW*',
      `• Meal Rate: *${chatMoney(s.mealRate)}* (${num(s.totalMeals)} meals)`,
      `• Total Expense: *${chatMoney(s.totalExpense)}*`,
      `• Gross Deposits: *${chatMoney(s.totalDeposits)}*`
    ];

    if (s.totalCashTaken > 0) {
      lines.push(`• Cash Withdrawn: *${chatMoney(s.totalCashTaken)}*`);
      lines.push(`• Net Cash: *${chatMoney(s.totalDeposits - s.totalCashTaken)}*`);
    }
    lines.push(`• Balance in Hand: *${chatMoney(s.balanceInHand)}*`);

    lines.push('', '👥 *MEMBER SETTLEMENT*', div, '');

    state.members.forEach((m) => {
      const t = s.memberTotals[m.id];
      const b = Math.round(t.balance * 100) / 100;
      const mealsLabel = `${num(t.meals)} meal${t.meals === 1 ? '' : 's'}`;

      lines.push(`*${m.name}* · ${mealsLabel}`);
      if (t.cashTaken > 0) {
        lines.push(`  • Paid: ${chatMoney(t.netPaid)} (Dep ${chatMoney(t.deposits)} − Wd ${chatMoney(t.cashTaken)}) | Cost: ${chatMoney(t.cost)}`);
      } else {
        lines.push(`  • Paid: ${chatMoney(t.netPaid)} | Cost: ${chatMoney(t.cost)}`);
      }

      if (b < -0.005) {
        lines.push(`  • *Owes: ${chatMoney(-b)}* ⚠️`);
      } else if (b > 0.005) {
        lines.push(`  • *Refund: ${chatMoney(b)}* (Credit) ✅`);
      } else {
        lines.push(`  • *Settled (৳0.00)* ✅`);
      }
      lines.push('');
    });

    if (s.totalExtra > 0 || s.sharedCashTaken > 0) {
      const netShared = s.totalExtra - s.sharedCashTaken;
      lines.push('*Extra (Shared Pool)*');
      if (s.sharedCashTaken > 0) {
        lines.push(`  • Pool: ${chatMoney(s.totalExtra)} − Wd ${chatMoney(s.sharedCashTaken)} = *${chatMoney(netShared)}*`);
      } else {
        lines.push(`  • Pool Balance: *${chatMoney(s.totalExtra)}*`);
      }
      lines.push('');
    }

    lines.push(div);
    const summaryParts = [];
    if (s.owingCount > 0) summaryParts.push(`${s.owingCount} owe ${chatMoney(s.owingTotal)}`);
    if (s.creditCount > 0) summaryParts.push(`${s.creditCount} in credit by ${chatMoney(s.creditTotal)}`);
    if (s.settledCount > 0) summaryParts.push(`${s.settledCount} settled`);
    lines.push(`📌 *Summary:* ${summaryParts.join(' · ') || 'All member balances settled'}`);
    lines.push(`✓ Cash in hand reconciles with member balances`);

    const ok = await copyText(lines.join('\n'));
    showToast(ok ? 'Summary copied. Ready to paste into WhatsApp or Messenger.' : 'Could not copy summary.', { error: !ok });
  }

  async function handleImportFile(file) {
    const mod = await loadXlsxIo();
    return mod.handleImportFile(file, xlsxContext());
  }

  /* ---------------- Events ---------------- */
  document.querySelectorAll('.nav-item').forEach((b) => b.addEventListener('click', () => switchPage(b.dataset.page)));
  $('#period-prev').addEventListener('click', () => setPeriod(addMonths(state.currentPeriod, -1)));
  $('#period-next').addEventListener('click', () => setPeriod(addMonths(state.currentPeriod, 1)));
  $('#period-today').addEventListener('click', () => setPeriod(thisMonthKey()));
  periodPicker.addEventListener('change', () => { if (/^\d{4}-\d{2}-\d{2}$/.test(periodPicker.value)) setPeriod(periodPicker.value); else periodPicker.value = state.currentPeriod; });
  $('#quick-add').addEventListener('click', () => openEntry());

  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-action]');
    if (!b) return;
    ev.preventDefault();
    const a = b.dataset.action;
    try {
      if (a === 'go-overview') switchPage('overview');
      else if (a === 'go-log') switchPage('log');
      else if (a === 'go-members') switchPage('members');
      else if (a === 'jump-today') {
        const today = todayKey();
        if (!periodDays().includes(today)) {
          state.currentPeriod = thisMonthKey();
          ensurePeriod(state.currentPeriod);
          saveState();
          logFilter = 'all';
          renderCurrentPage();
        } else if (logFilter !== 'all') {
          applyLogFilter('all');
        }
        requestAnimationFrame(() => scrollLogToToday(true));
      }
      else if (a === 'chart-today') {
        const today = todayKey();
        if (!periodDays().includes(today)) {
          activeChartDate = today;
          setPeriod(thisMonthKey());
        } else if (activeChartDate !== today) {
          focusChartBar(today);
        }
      }
      else if (a === 'add-today-meals') {
        const today = todayKey();
        if (!periodDays().includes(today)) {
          state.currentPeriod = thisMonthKey();
          ensurePeriod(state.currentPeriod);
          saveState();
          renderCurrentPage();
        }
        openEntry(today);
      }
      else if (a === 'quick-add') openEntry();
      else if (a === 'edit-day') openEntry(b.dataset.date);
      else if (a === 'add-member') openMemberDialog('add');
      else if (a === 'edit-member') openMemberDialog('edit', b.dataset.member);
      else if (a === 'remove-member') await removeMember(b.dataset.member);
      else if (a === 'export-backup') exportBackup();
      else if (a === 'download-recovery-copy') downloadRecoveryCopy();
      else if (a === 'import-backup') $('#backup-file').click();
      else if (a === 'import-file') { loadXlsxIo().catch(() => {}); $('#import-file').click(); }
      else if (a === 'export-excel') await exportExcel();
      else if (a === 'export-pdf') await exportPdf();
      else if (a === 'copy-summary') await copySummary();
      else if (a === 'print') window.print();
      else if (a === 'reset-all') {
        const cloudOn = !!(window.HLCloud && window.HLCloud.isConnected());
        const ok = await askConfirm({
          title: 'Erase all data?',
          message: 'This removes every member figure and period saved in this browser. It can’t be undone. Download a backup first if unsure.' + (cloudOn ? ' Cloud sync will be switched off on this device; the shared cloud copy is kept.' : ''),
          confirmLabel: 'Erase everything',
          confirmIcon: 'trash',
          iconOnlyConfirm: true,
          danger: true,
          confirmationText: 'Hostel Ledger',
          confirmationPrompt: 'Type Hostel Ledger to confirm starting over.',
          extraAction: { label: 'Download backup', icon: 'download', fn: exportBackup }
        });
        if (ok) { if (cloudOn) window.HLCloud.disconnect(); storageLoadError = false; rawSavedData = null; state = initialState(); ensurePeriod(state.currentPeriod); saveState(); activePage = 'overview'; renderCurrentPage(); showToast(cloudOn ? 'All data erased on this device. The shared cloud copy was kept and other phones are unchanged.' : 'All data erased.', { duration: cloudOn ? 6000 : undefined }); }
      }
      else if (a === 'supabase-disconnect') {
        const ok = await askConfirm({ title: 'Disconnect cloud sync?', message: 'This device keeps its local data and stops syncing. Nothing is deleted from the cloud.', confirmLabel: 'Disconnect' });
        if (ok) {
          if (window.HLPush) await window.HLPush.disable().catch(() => {});
          window.HLCloud.disconnect();
          pushStatus = null;
          renderCurrentPage();
          showToast('Disconnected from Supabase.');
        }
      }
      else if (a === 'supabase-sync') {
        await window.HLCloud.syncNow();
        renderCurrentPage();
      }
      else if (a === 'push-enable') {
        if (!window.HLPush || pushBusy) return;
        pushBusy = true; renderCurrentPage();
        try {
          pushStatus = await window.HLPush.enable();
          showToast('Background notifications enabled.');
        } catch (err) {
          await refreshPushStatus(false).catch(() => {});
          throw err;
        } finally {
          pushBusy = false; renderCurrentPage();
        }
      }
      else if (a === 'push-disable') {
        if (!window.HLPush || pushBusy) return;
        pushBusy = true; renderCurrentPage();
        try {
          pushStatus = await window.HLPush.disable();
          showToast('Background notifications disabled.');
        } finally {
          pushBusy = false; renderCurrentPage();
        }
      }
      else if (a === 'push-test') {
        if (!window.HLPush || pushBusy) return;
        pushBusy = true; renderCurrentPage();
        try {
          const res = await window.HLPush.sendTest();
          showToast(res && res.sent ? 'Test notification sent.' : 'Could not deliver test notification.', { error: !(res && res.sent) });
        } finally {
          pushBusy = false; renderCurrentPage();
        }
      }

    } catch (err) { showToast(err.message || 'Something went wrong.', { error: true }); }
  });

  document.addEventListener('submit', async (ev) => {
    if (ev.target && ev.target.id === 'supabase-form') {
      ev.preventDefault();
      const form = ev.target;
      const btn = $('#supabase-connect', form);
      const url = $('#sb-url', form).value.trim();
      const anonKey = $('#sb-key', form).value.trim();
      const email = $('#sb-email', form).value.trim();
      const pass = $('#sb-pass', form).value;
      const devName = $('#sb-name', form) ? $('#sb-name', form).value.trim() : '';
      if (!url || !anonKey || !email || !pass) {
        showToast('Please fill in all Supabase fields.', { error: true });
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = 'Connecting…'; }
      try {
        showToast('Connecting to Supabase...');
        await window.HLCloud.signIn(url, anonKey, email, pass, devName);
        const synced = await window.HLCloud.attach(cloudAdapter);
        await refreshPushStatus(false);
        renderCurrentPage();
        if (synced) showToast('Connected to Supabase.');
        else showToast('Signed in, but the first sync did not finish. Check the status in Settings.', { error: true });
      } catch (err) {
        showToast(err.message || 'Failed to connect to Supabase.', { error: true });
      } finally {
        if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Connect & Sync'; }
      }
    }
  });

  function focusChartBar(date, preserveStep = 0) {
    if (!date) return;
    const s = calc();
    const idx = s.daily.findIndex((item) => item.date === date);
    if (idx < 0) return;
    const d = s.daily[idx];
    activeChartDate = date;
    root.querySelectorAll('.bars .col.is-active').forEach((el) => el.classList.remove('is-active'));
    const col = root.querySelector(`.bars .col[data-chart-date="${date}"]`);
    if (col) col.classList.add('is-active');
    const readout = $('#chart-readout');
    if (readout && (s.totalDeposits > 0 || s.totalExpense > 0 || s.totalCashTaken > 0)) {
      const dateEl = readout.querySelector('[data-chart-field="date"]');
      if (dateEl) {
        const isToday = d.date === todayKey();
        const setField = (name, nextText) => {
          const el = readout.querySelector(`[data-chart-field="${name}"]`);
          if (!el || el.textContent === nextText) return;
          el.textContent = nextText;
          if (!prefersReducedMotion()) {
            el.classList.remove('is-changed');
            requestAnimationFrame(() => {
              if (activeChartDate === date && el.isConnected) el.classList.add('is-changed');
            });
          }
        };
        setField('date', fmtDate(d.date, { weekday: 'short', day: 'numeric', month: 'short' }));
        setField('deposits', money(d.deposits));
        setField('expense', money(d.expense));
        setField('cashTaken', money(d.cashTaken));
        const prevBtn = readout.querySelector('[data-chart-step="-1"]');
        const nextBtn = readout.querySelector('[data-chart-step="1"]');
        const todayBtn = readout.querySelector('[data-action="chart-today"]');
        const editBtn = readout.querySelector('[data-action="edit-day"]');
        if (prevBtn) prevBtn.disabled = idx <= 0;
        if (nextBtn) nextBtn.disabled = idx >= s.daily.length - 1;
        if (todayBtn) {
          todayBtn.classList.toggle('is-active', isToday);
          todayBtn.setAttribute('aria-pressed', String(isToday));
        }
        if (editBtn) editBtn.dataset.date = d.date;
      } else {
        readout.innerHTML = chartReadoutHtml(d, idx, s.daily.length);
      }
      if (preserveStep) {
        const targetBtn = readout.querySelector(`[data-chart-step="${preserveStep}"]:not([disabled])`)
          || readout.querySelector('[data-chart-step]:not([disabled])');
        if (targetBtn && document.activeElement !== targetBtn) targetBtn.focus();
      }
    }
  }

  /* Grid typing: sanitize, save, and refresh totals without re-rendering. */
  root.addEventListener('input', (ev) => {
    const i = ev.target.closest('input[data-kind][data-date]');
    if (!i) return;
    if (blockIfRecoveryNeeded()) { renderCurrentPage(); return; }
    const c = cleanTyped(i.value);
    if (c !== i.value) i.value = c;
    setEntryValue(i.dataset.date, i.dataset.kind, i.dataset.member || null, i.value);
    saveState();
    updateLogComputed();
    /* typing saves on every keystroke; confirm once, shortly after the person pauses */
    clearTimeout(gridToastTimer);
    const editedDate = i.dataset.date;
    gridToastTimer = setTimeout(() => showToast(`Saved ${fmtDate(editedDate, { weekday: 'short', day: 'numeric', month: 'short' })}.`), 1200);
  });
  root.addEventListener('mouseover', (ev) => {
    const col = ev.target.closest('.bars .col[data-chart-date]');
    if (col && col.dataset.chartDate !== activeChartDate) focusChartBar(col.dataset.chartDate);
  });
  root.addEventListener('focusin', (ev) => {
    if (ev.target.matches('input.cell')) ev.target.select();
  });
  root.addEventListener('keydown', (ev) => {
    const inReadout = ev.target.closest('#chart-readout');
    if (inReadout && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      const s = calc();
      const delta = ev.key === 'ArrowRight' ? 1 : -1;
      const idx = s.daily.findIndex((d) => d.date === activeChartDate);
      const next = s.daily[Math.max(0, Math.min(s.daily.length - 1, (idx >= 0 ? idx : 0) + delta))];
      if (next) focusChartBar(next.date, delta);
      return;
    }
    const i = ev.target.closest('input.cell');
    if (!i) return;
    const dir = ev.key === 'Enter' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    ev.preventDefault();
    const col = Array.from(root.querySelectorAll('input.cell')).filter((x) => x.dataset.col === i.dataset.col);
    const next = col[col.indexOf(i) + (ev.shiftKey && ev.key === 'Enter' ? -dir : dir)];
    if (next) { next.focus(); next.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  });

  root.addEventListener('click', (ev) => {
    const stepBtn = ev.target.closest('[data-chart-step]');
    if (stepBtn && !stepBtn.disabled) {
      const s = calc();
      const idx = s.daily.findIndex((d) => d.date === activeChartDate);
      const delta = Number(stepBtn.dataset.chartStep) || 0;
      const next = s.daily[Math.max(0, Math.min(s.daily.length - 1, (idx >= 0 ? idx : 0) + delta))];
      if (next) focusChartBar(next.date, ev.detail === 0 ? delta : 0);
      return;
    }
    const colBar = ev.target.closest('.bars .col[data-chart-date]');
    if (colBar) {
      openEntry(colBar.dataset.chartDate);
      return;
    }
    const lf = ev.target.closest('[data-log-filter]');
    if (lf) {
      applyLogFilter(lf.dataset.logFilter);
      return;
    }
    const mf = ev.target.closest('[data-member-filter]');
    if (mf) {
      applyMemberFilter(mf.dataset.memberFilter);
      return;
    }
    const prefBtn = ev.target.closest('[data-push-pref]');
    if (prefBtn) {
      if (!window.HLPush || pushBusy) return;
      const key = prefBtn.dataset.pushPref;
      const nextVal = prefBtn.getAttribute('aria-checked') !== 'true';
      pushBusy = true;
      prefBtn.disabled = true;
      window.HLPush.setPreference(key, nextVal)
        .then((st) => {
          pushStatus = st;
          showToast('Notification preference updated.');
        })
        .catch((err) => showToast(err.message || 'Could not update preference.', { error: true }))
        .finally(() => {
          pushBusy = false;
          if (activePage === 'settings') renderCurrentPage();
        });
      return;
    }
    const b = ev.target.closest('[data-theme-set]');
    if (!b) return;
    hlTheme.set(b.dataset.themeSet);
    b.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'n' && ev.key !== 'N') return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (entryDialog.open || memberDialog.open || confirmDialog.open) return;
    if (ev.target && ev.target.closest('input, textarea, select, [contenteditable]')) return;
    ev.preventDefault();
    openEntry();
  });

  /* Click outside, Escape key, or dialog-form submit closes smoothly. */
  confirmDialog.querySelector('form')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const val = ev.submitter ? ev.submitter.value : 'cancel';
    closeDialogSmooth(confirmDialog, val);
  });
  [entryDialog, memberDialog, confirmDialog].forEach((d) => {
    d.addEventListener('click', (ev) => { if (ev.target === d) closeDialogSmooth(d, ''); });
    d.addEventListener('cancel', (ev) => { ev.preventDefault(); closeDialogSmooth(d, ''); });
  });

  $('#backup-file').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const next = normalizeState(JSON.parse(await file.text()));
      const cloudOn = !!(window.HLCloud && window.HLCloud.isConnected());
      const ok = await askConfirm({ title: 'Restore this backup?', message: `It has ${next.members.length} members and ${Object.values(next.periods).reduce((n, p) => n + Object.keys(p.entries).length, 0)} days of records. This replaces everything currently saved in this browser.${cloudOn ? ' Cloud sync is on, so this also replaces the shared cloud copy for every device.' : ''}`, confirmLabel: 'Restore', danger: true });
      if (!ok) return;
      if (cloudOn) window.HLCloud.allowMassDelete();
      storageLoadError = false; rawSavedData = null; state = next; ensurePeriod(state.currentPeriod); saveState(); renderCurrentPage(); showToast(storageOK ? 'Backup restored.' : 'Backup loaded, but this browser could not save it.');
    } catch (err) { showToast(err instanceof SyntaxError ? 'That file isn’t a valid backup.' : err.message, { error: true }); }
  });
  $('#import-file').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try { await handleImportFile(file); } catch (err) { showToast(err.message || 'Could not import this file.', { error: true }); }
  });

  window.addEventListener('beforeunload', (ev) => { if (!storageOK && countEntries() > 0) { ev.preventDefault(); ev.returnValue = ''; } });

  window.hlToast = showToast;

  /* ---------------- Start ---------------- */
  renderCurrentPage();

  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('ui-boot')));

  function handleDeepLinkSearch(searchStr) {
    if (!searchStr) return;
    try {
      const q = new URLSearchParams(searchStr);
      const pg = q.get('page');
      if (pg && ['overview', 'log', 'members', 'settings'].includes(pg)) switchPage(pg);
      if (q.has('add')) setTimeout(() => openEntry(), 60);
      if (pg || q.has('add')) history.replaceState(null, '', location.pathname);
    } catch (e) { /* ignore */ }
  }

  /* App shortcuts (long-press the home-screen icon) and notification click deep links: ?add=1 and ?page=log */
  if (location.search) handleDeepLinkSearch(location.search);

  if (navigator.serviceWorker) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'HL_NOTIFICATION_CLICK' && ev.data.url) {
        try {
          const parsed = new URL(ev.data.url, location.origin);
          handleDeepLinkSearch(parsed.search);
        } catch (e) { /* ignore */ }
      }
    });
  }

  let lastMealReminderDate = '';
  function checkMealReminder() {
    if (!needsLateMealReminder()) return;
    if (activePage === 'overview' && !$('#meal-reminder-alert')) renderCurrentPage();
    const today = todayKey();
    if (lastMealReminderDate !== today) {
      lastMealReminderDate = today;
      showToast('11 PM Meal Reminder: Today’s meals have not been added yet.', {
        error: true,
        action: {
          label: 'Record today',
          fn: () => {
            if (!periodDays().includes(today)) {
              state.currentPeriod = thisMonthKey();
              ensurePeriod(state.currentPeriod);
              saveState();
              renderCurrentPage();
            }
            openEntry(today);
          }
        }
      });
    }
  }

  /* Defer non-critical persistence check, storage permission, and cross-tab listener off the boot path. */
  const scheduleIdle = window.requestIdleCallback
    ? (fn) => requestIdleCallback(fn, { timeout: 2000 })
    : (fn) => setTimeout(fn, 200);
  scheduleIdle(() => {
    saveState(true);
    checkMealReminder();
    setInterval(checkMealReminder, 60000);
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* ignore */ }
    window.addEventListener('storage', (ev) => {
      if (ev.key !== STORAGE_KEY || !ev.newValue) return;
      try {
        state = normalizeState(JSON.parse(ev.newValue));
        ensurePeriod(state.currentPeriod);
        renderCurrentPage();
        showToast('Updated from another open window.');
      } catch (err) { console.warn('Could not sync from other tab', err); }
    });
  });
})();
