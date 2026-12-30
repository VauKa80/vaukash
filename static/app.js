/**
 * VauKash - Core Frontend Application
 */

const state = {
  currentUser: null,
  currentView: 'dashboard',
  selectedTxIds: new Set(),
  accounts: [],
  categories: [],
  labels: [],
  rules: [],
  recurringRules: [],
  payees: [],
  importProfiles: [],
  savedFilters: [],
  activeSavedFilterId: null,
  globalMonthDate: new Date(),
  budgetDate: new Date(),
  categoryChartMode: 'main',
  lastCategoriesData: [],
  unterhaltDate: (function() {
    const d = new Date();
    d.setDate(1);
    return d;
  })(),
  unterhaltLabelIds: null,
  reportCategoryIds: [],
  reportPresets: [],
  activeReportPresetName: '',
  activeRuleTab: 'category',
  ruleSort: { field: '', dir: '' },
  ruleCategoryIds: [],
  monthCourseAvg: 6,
  expandedBudgetCategories: new Set(),
  lastBudgetReport: null,
  lastBudgetParentsWithSubs: [],
  filters: {
    account_id: '',
    period: 'this-month',
    start_date: '',
    end_date: '',
    search: '',
    amount: '',
    amount_mode: 'exact',
    category_ids: [],
    label_ids: [],
    ids: null,
    sort_by: '',
    sort_dir: '',
    page: 1,
    limit: 30
  },
  categoryCashflow: {
    months: 6,
    type: 'expense',
    data: null,
    expandedCategories: new Set(),
    highlightedId: null
  },
  charts: {
    monthly: null,
    category: null,
    label: null,
    monthCourse: null,
    netWorthTrend: null,
    categoryCashflow: null
  },
  csvState: {
    rawText: '',
    delimiter: ';',
    date_format: '%d.%m.%Y',
    decimal_sep: ',',
    headers: [],
    mapping: {}
  }
};

// ============================================================================
// Initialization & Lifecycle & Authentication
// ============================================================================
(function() {
  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const res = await originalFetch.apply(this, args);
    if (res.status === 401) {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url ? args[0].url : '');
      if (!url.includes('/api/auth/login')) {
        showLoginModal();
      }
    }
    return res;
  };
})();

document.addEventListener('DOMContentLoaded', async () => {
  initSidebar();
  setupPeriodPreset();
  
  const authenticated = await checkAuthSession();
  if (!authenticated) {
    showLoginModal();
    return;
  }

  await loadMetadata();
  applyWidgetLayout();
  initDragAndDrop();
  initFilterDropdownListeners();
  switchView('dashboard');
  window.addEventListener('resize', debounce(resizeAllDashboardCharts, 200));
});

async function checkAuthSession() {
  try {
    const res = await fetch('/api/auth/me');
    if (!res.ok) return false;
    const user = await res.json();
    if (!user || !user.id) return false;
    state.currentUser = user;
    renderUserUI(user);
    return true;
  } catch (err) {
    return false;
  }
}

function renderUserUI(user) {
  if (!user) return;
  const usernameDisplay = document.getElementById('sidebar-username-display');
  const roleDisplay = document.getElementById('sidebar-role-display');
  const avatar = document.getElementById('sidebar-user-avatar');
  const topbarDisplay = document.getElementById('topbar-username-display');
  const adminNav = document.getElementById('nav-desktop-admin');

  if (usernameDisplay) usernameDisplay.textContent = user.username;
  if (roleDisplay) roleDisplay.textContent = user.role === 'admin' ? 'Administrator' : 'Benutzer';
  if (avatar) avatar.textContent = user.username.substring(0, 2).toUpperCase();
  if (topbarDisplay) topbarDisplay.textContent = user.username;
  if (adminNav) {
    if (user.role === 'admin') {
      adminNav.classList.remove('hidden');
    } else {
      adminNav.classList.add('hidden');
    }
  }
  refreshIcons();
}

function showLoginModal() {
  const modal = document.getElementById('modal-auth-login');
  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    const uInput = document.getElementById('login-username');
    if (uInput) setTimeout(() => uInput.focus(), 100);
    refreshIcons();
  }
}

function hideLoginModal() {
  const modal = document.getElementById('modal-auth-login');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
}

async function handleAuthLogin(e) {
  e.preventDefault();
  const errBox = document.getElementById('auth-login-error');
  if (errBox) errBox.classList.add('hidden');

  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const submitBtn = document.getElementById('btn-login-submit');

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="animate-spin mr-1">⏳</span> Entschlüssele...';
  }

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      if (errBox) {
        errBox.textContent = data.error || 'Ungültige Anmeldedaten';
        errBox.classList.remove('hidden');
      }
      return;
    }

    state.currentUser = data.user;
    hideLoginModal();
    renderUserUI(data.user);

    // Initialisiere die App-Daten neu für den Benutzer
    await loadMetadata();
    applyWidgetLayout();
    initDragAndDrop();
    initFilterDropdownListeners();
    switchView('dashboard');
  } catch (err) {
    if (errBox) {
      errBox.textContent = 'Netzwerkfehler: ' + err.message;
      errBox.classList.remove('hidden');
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i data-lucide="lock" class="w-4 h-4"></i><span>Entschlüsseln &amp; Anmelden</span>';
      refreshIcons();
    }
  }
}

async function logout() {
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch (e) {}
  state.currentUser = null;
  location.reload();
}

function openChangePasswordModal() {
  const form = document.getElementById('form-change-password');
  if (form) form.reset();
  const feedback = document.getElementById('change-pw-feedback');
  if (feedback) {
    feedback.textContent = '';
    feedback.className = 'hidden p-3 rounded-lg text-xs font-medium';
    feedback.classList.add('hidden');
  }
  openModal('modal-change-password');
}

async function handleChangePassword(e) {
  e.preventDefault();
  const feedback = document.getElementById('change-pw-feedback');
  const btn = document.getElementById('btn-change-password');
  const oldPwInput = document.getElementById('input-old-password');
  const newPwInput = document.getElementById('input-new-password');
  const confirmPwInput = document.getElementById('input-new-password-confirm');

  if (!feedback || !btn || !oldPwInput || !newPwInput || !confirmPwInput) return;

  feedback.classList.add('hidden');
  feedback.className = 'hidden p-3 rounded-lg text-xs font-medium';

  const oldPassword = oldPwInput.value;
  const newPassword = newPwInput.value;
  const confirmPassword = confirmPwInput.value;

  if (newPassword.length < 6) {
    feedback.textContent = 'Das neue Passwort muss mindestens 6 Zeichen lang sein.';
    feedback.className = 'p-3 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-700';
    feedback.classList.remove('hidden');
    return;
  }

  if (newPassword !== confirmPassword) {
    feedback.textContent = 'Die neuen Passwörter stimmen nicht überein.';
    feedback.className = 'p-3 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-700';
    feedback.classList.remove('hidden');
    return;
  }

  btn.disabled = true;
  const originalHtml = btn.innerHTML;
  btn.innerHTML = '<span class="animate-spin mr-1">⏳</span> Verschlüssele neu...';

  try {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        old_password: oldPassword,
        new_password: newPassword
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      feedback.textContent = data.error || 'Fehler beim Ändern des Passworts.';
      feedback.className = 'p-3 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-700';
      feedback.classList.remove('hidden');
      return;
    }

    feedback.textContent = data.message || 'Passwort erfolgreich geändert und Datenbank neu verschlüsselt.';
    feedback.className = 'p-3 rounded-lg text-xs font-medium bg-emerald-50 border border-emerald-200 text-emerald-800';
    feedback.classList.remove('hidden');
    oldPwInput.value = '';
    newPwInput.value = '';
    confirmPwInput.value = '';
  } catch (err) {
    feedback.textContent = 'Netzwerkfehler: ' + err.message;
    feedback.className = 'p-3 rounded-lg text-xs font-medium bg-rose-50 border border-rose-200 text-rose-700';
    feedback.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
    refreshIcons();
  }
}

async function loadMetadata() {
  try {
    const [accRes, catRes, lblRes, profRes, filRes, recRes, payeeRes] = await Promise.all([
      fetch('/api/accounts').then(r => r.json()),
      fetch('/api/categories').then(r => r.json()),
      fetch('/api/labels').then(r => r.json()),
      fetch('/api/import/profiles').then(r => r.json()),
      fetch('/api/filters').then(r => r.json()).catch(() => []),
      fetch('/api/report-presets').then(r => r.json()).catch(() => []),
      fetch('/api/recurring-rules').then(r => r.json()).catch(() => []),
      fetch('/api/payees').then(r => r.json()).catch(() => [])
    ]);

    state.accounts = accRes;
    state.categories = catRes;
    state.labels = lblRes;
    if (state.unterhaltLabelIds === null) {
      const saved = getSavedUnterhaltLabelIds();
      state.unterhaltLabelIds = saved !== null ? saved : [];
    }
    state.importProfiles = profRes;
    state.savedFilters = filRes || [];
    state.reportPresets = repPresetRes || [];
    state.payees = payeeRes || [];

    populateFilterDropdowns();
    renderSidebarAccounts();
    renderSavedFiltersSelect();
    updateDataQualityBadge();
  } catch (err) {
    console.error('Fehler beim Laden der Stammdaten:', err);
  }
}

function refreshIcons() {
  try {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.warn('Lucide icons refresh error:', err);
  }
}

// ============================================================================
// Navigation & Views
// ============================================================================
function switchView(viewName) {
  if (viewName !== 'dashboard' && isWidgetEditMode) {
    toggleWidgetEditMode(false);
  }
  state.currentView = viewName;
  toggleMobileSidebar(false);

  const views = ['dashboard', 'transactions', 'budgets', 'unterhalt', 'amortization', 'import', 'stats', 'rules', 'data-quality', 'categories', 'accounts', 'labels', 'settings', 'logs'];

  views.forEach(v => {
    const el = document.getElementById(`view-${v}`);
    if (el) el.classList.toggle('hidden', v !== viewName);

    const deskBtn = document.getElementById(`nav-desktop-${v}`);
    if (deskBtn) {
      if (v === viewName) {
        deskBtn.className = 'nav-item w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-white bg-slate-800 shadow-sm';
      } else {
        deskBtn.className = 'nav-item w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-slate-400 hover:text-white hover:bg-slate-800/60';
      }
    }

    const mobBtn = document.getElementById(`nav-mobile-${v}`);
    if (mobBtn) {
      if (v === viewName) {
        mobBtn.className = 'flex flex-col items-center p-1 text-brand-600 font-semibold';
      } else {
        mobBtn.className = 'flex flex-col items-center p-1 text-slate-400 hover:text-slate-700';
      }
    }
  });

  const mobTitle = document.getElementById('mobile-header-sub');
  if (mobTitle) {
    const names = {
      dashboard: 'Übersicht',
      transactions: 'Umsätze',
      budgets: 'Budgets',
      unterhalt: 'Berichte',
      amortization: 'Tilgungspläne',
      import: 'CSV Import',
      stats: 'Auswertung & Statistiken',
      rules: 'Erkennungs- & Regeln',
      'data-quality': 'Datenqualität',
      categories: 'Kategorien',
      accounts: 'Bankkonten',
      labels: 'Labels',
      settings: 'Backup & DB',
      logs: 'System-Logs'
    };
    mobTitle.textContent = names[viewName] || '';
  }

  if (viewName === 'dashboard') {
    loadDashboard();
    applyWidgetLayout();
    setTimeout(resizeAllDashboardCharts, 100);
  }
  if (viewName === 'transactions') loadTransactions(1);
  if (viewName === 'budgets') loadBudgetsView();
  if (viewName === 'unterhalt') loadUnterhaltView();
  if (viewName === 'amortization') loadAmortizationPlans();
  if (viewName === 'stats') {
    loadStatsView();
    setTimeout(resizeAllDashboardCharts, 100);
  }
  if (viewName === 'rules') loadRulesView();
  if (viewName === 'data-quality') loadDataQualityView();
  if (viewName === 'categories') loadCategoriesManager();
  if (viewName === 'accounts') loadAccountsList();
  if (viewName === 'labels') loadLabelsList();
  if (viewName === 'import') initImportView();
  if (viewName === 'settings') loadSettingsView();
  if (viewName === 'logs') loadLogsView();
  if (viewName !== 'logs' && typeof stopLogAutoRefresh === 'function') {
    stopLogAutoRefresh();
  }

  refreshIcons();
}

// ============================================================================
// Universal Filters (Period & Account)
// ============================================================================
function setupPeriodPreset() {
  const preset = document.getElementById('filter-period').value;
  applyPeriodDates(preset);
  updateGlobalMonthDisplay();
}

function updateGlobalMonthDisplay() {
  const el = document.getElementById('global-month-display');
  if (!el) return;
  const germanMonths = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
  const d = state.globalMonthDate || new Date();
  el.textContent = `${germanMonths[d.getMonth()]} ${d.getFullYear()}`;
}

function changeGlobalMonth(delta) {
  const d = new Date(state.globalMonthDate || new Date());
  d.setDate(1);
  d.setMonth(d.getMonth() + delta);
  state.globalMonthDate = d;
  updateGlobalMonthDisplay();

  const year = d.getFullYear();
  const month = d.getMonth();
  const format = (dateObj) => {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const startStr = format(new Date(year, month, 1));
  const endStr = format(new Date(year, month + 1, 0));

  state.filters.start_date = startStr;
  state.filters.end_date = endStr;

  const startInput = document.getElementById('filter-start-date');
  const endInput = document.getElementById('filter-end-date');
  if (startInput) startInput.value = startStr;
  if (endInput) endInput.value = endStr;

  const now = new Date();
  const periodSel = document.getElementById('filter-period');
  const customDiv = document.getElementById('custom-date-container');

  if (year === now.getFullYear() && month === now.getMonth()) {
    if (periodSel) periodSel.value = 'this-month';
    if (customDiv) { customDiv.classList.remove('flex'); customDiv.classList.add('hidden'); }
  } else {
    const lastM = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    if (year === lastM.getFullYear() && month === lastM.getMonth()) {
      if (periodSel) periodSel.value = 'last-month';
      if (customDiv) { customDiv.classList.remove('flex'); customDiv.classList.add('hidden'); }
    } else {
      if (periodSel) periodSel.value = 'custom';
      if (customDiv) { customDiv.classList.remove('hidden'); customDiv.classList.add('flex'); }
    }
  }

  onGlobalFilterChange();
}

function onPeriodPresetChange() {
  const preset = document.getElementById('filter-period').value;
  const customDiv = document.getElementById('custom-date-container');
  if (preset === 'custom') {
    customDiv.classList.remove('hidden');
    customDiv.classList.add('flex');
  } else {
    customDiv.classList.remove('flex');
    customDiv.classList.add('hidden');
    applyPeriodDates(preset);
    onGlobalFilterChange();
  }
}

function applyPeriodDates(preset) {
  const now = new Date();
  let start = '';
  let end = '';

  const format = (d) => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  if (preset === 'this-month') {
    state.globalMonthDate = new Date();
    start = format(new Date(now.getFullYear(), now.getMonth(), 1));
    end = format(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  } else if (preset === 'last-month') {
    state.globalMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    start = format(new Date(now.getFullYear(), now.getMonth() - 1, 1));
    end = format(new Date(now.getFullYear(), now.getMonth(), 0));
  } else if (preset === 'last-3-months') {
    start = format(new Date(now.getFullYear(), now.getMonth() - 3, 1));
    end = format(now);
  } else if (preset === 'this-year') {
    start = format(new Date(now.getFullYear(), 0, 1));
    end = format(new Date(now.getFullYear(), 11, 31));
  } else if (preset === 'all') {
    start = '';
    end = '';
  }

  state.filters.start_date = start;
  state.filters.end_date = end;

  const startInput = document.getElementById('filter-start-date');
  const endInput = document.getElementById('filter-end-date');
  if (startInput) startInput.value = start;
  if (endInput) endInput.value = end;

  updateGlobalMonthDisplay();
}

function onGlobalFilterChange() {
  state.filters.account_id = document.getElementById('filter-account').value;
  if (document.getElementById('filter-period').value === 'custom') {
    state.filters.start_date = document.getElementById('filter-start-date').value;
    state.filters.end_date = document.getElementById('filter-end-date').value;
  }
  if (state.currentView === 'dashboard') loadDashboard();
  if (state.currentView === 'transactions') loadTransactions(1);
  if (state.currentView === 'stats') loadStatsView();
  if (state.currentView === 'unterhalt') loadUnterhaltView();
  if (state.currentView === 'amortization') loadAmortizationPlans();
}

function buildCategoryOptionsHtml(includeNone = true, noneLabel = 'Alle Kategorien', selectedId = null, query = '') {
  const q = (query || '').toLowerCase().trim();
  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  let html = '';
  if (includeNone && (!q || noneLabel.toLowerCase().includes(q))) {
    html += `<option value="" ${selectedId === null || selectedId === '' ? 'selected' : ''}>${noneLabel}</option>`;
  }

  parents.forEach(p => {
    const subs = childrenMap[p.id] || [];
    const parentMatches = (p.name || '').toLowerCase().includes(q);
    const matchingSubs = subs.filter(s => (s.name || '').toLowerCase().includes(q));

    if (q && !parentMatches && matchingSubs.length === 0) {
      return;
    }

    if (subs.length > 0) {
      const subsToRender = q && !parentMatches ? matchingSubs : subs;
      html += `<optgroup label="${escapeHtml(p.name)}">`;
      if (!q || parentMatches) {
        html += `<option value="${p.id}" ${String(p.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(p.name)} (Hauptkategorie)</option>`;
      }
      subsToRender.forEach(s => {
        html += `<option value="${s.id}" ${String(s.id) === String(selectedId) ? 'selected' : ''}>&nbsp;&nbsp;- ${escapeHtml(s.name)}</option>`;
      });
      html += `</optgroup>`;
    } else {
      html += `<option value="${p.id}" ${String(p.id) === String(selectedId) ? 'selected' : ''}>${escapeHtml(p.name)}</option>`;
    }
  });

  return html;
}

function filterSelectCategoryOptions(selectId, query, includeNone = true, noneLabel = 'Ohne Kategorie') {
  const select = document.getElementById(selectId);
  if (!select) return;
  const currentVal = select.value;
  select.innerHTML = buildCategoryOptionsHtml(includeNone, noneLabel, currentVal, query);
  if (currentVal && select.querySelector(`option[value="${currentVal}"]`)) {
    select.value = currentVal;
  }
}

function matchesCategorySearch(cat, parent, query) {
  if (!query) return true;
  const qWords = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const catName = (cat.name || '').toLowerCase();
  const parentName = parent ? (parent.name || '').toLowerCase() : '';
  const fullName = parentName ? `${parentName} ${catName}` : catName;
  return qWords.every(word => fullName.includes(word));
}

function getCategoryPickerInput(key) {
  const inputMap = {
    'tx': 'tx-input-category',
    'rule': 'rule-input-category',
    'payee': 'payee-input-category',
    'bulk': 'bulk-input-category',
    'auto-cat': 'auto-cat-category',
    'budget': 'budget-input-category'
  };
  const id = inputMap[key] || `cat-picker-input-${key}` || `split-input-category-${key.replace('split-', '')}`;
  return document.getElementById(id) || document.getElementById(`split-input-category-${key.replace('split-', '')}`) || document.getElementById(`cat-picker-input-${key}`);
}

function getCategoryPickerDisplayInfo(valStr) {
  if (!valStr || valStr === '' || valStr === 'none') {
    return { name: '', color: null };
  }
  const cat = state.categories.find(c => String(c.id) === String(valStr));
  if (!cat) return { name: '', color: null };
  if (cat.parent_id) {
    const parent = state.categories.find(p => p.id === cat.parent_id);
    const pName = parent ? parent.name : (cat.parent_name || '');
    const name = pName ? `${pName} > ${cat.name}` : cat.name;
    const color = cat.color || (parent ? parent.color : cat.parent_color);
    return { name, color };
  }
  return { name: cat.name, color: cat.color };
}

function updateCategoryPickerDisplay(key, value, name, color) {
  const labelEl = document.getElementById('cat-picker-label-' + key);
  const dotEl = document.getElementById('cat-picker-dot-' + key);
  const iconEl = document.getElementById('cat-picker-icon-' + key);
  if (!labelEl) return;

  const valStr = (value !== null && value !== undefined) ? String(value) : '';

  if (!valStr || valStr === '') {
    if (key === 'budget') {
      labelEl.textContent = 'Kategorie auswählen...';
      labelEl.className = 'truncate text-slate-500';
    } else if (key === 'bulk') {
      labelEl.textContent = '-- Neue Kategorie wählen --';
      labelEl.className = 'truncate text-slate-500';
    } else {
      labelEl.textContent = 'Ohne Kategorie';
      labelEl.className = 'truncate text-slate-500';
    }
    if (dotEl) dotEl.classList.add('hidden');
    return;
  }

  if (valStr === 'none') {
    labelEl.textContent = 'Ohne Kategorie (Entfernen)';
    labelEl.className = 'truncate text-slate-700 font-medium';
    if (dotEl) dotEl.classList.add('hidden');
    return;
  }

  let catName = name;
  let catColor = color;

  if (!catName || !catColor) {
    const info = getCategoryPickerDisplayInfo(valStr);
    catName = info.name;
    catColor = info.color;
  }

  labelEl.textContent = catName || 'Kategorie gewählt';
  labelEl.className = 'truncate text-slate-800 font-medium';
  if (dotEl) {
    dotEl.style.backgroundColor = catColor || '#6366f1';
    dotEl.classList.remove('hidden');
  }
}

function setCategoryPickerValue(key, value) {
  const inputEl = getCategoryPickerInput(key);
  const valStr = (value !== null && value !== undefined) ? String(value) : '';
  if (inputEl) {
    inputEl.value = valStr;
  }
  updateCategoryPickerDisplay(key, valStr);
}

function selectCategoryPickerItem(key, value, name, color) {
  const inputEl = getCategoryPickerInput(key);
  if (inputEl) {
    inputEl.value = value || '';
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
  }

  if (key.startsWith('split-')) {
    const idx = parseInt(key.replace('split-', ''), 10);
    if (window._splitParts && window._splitParts[idx]) {
      window._splitParts[idx].category_id = value ? parseInt(value, 10) : null;
    }
  }

  if (key === 'budget' && value) {
    populateBudgetModalFieldsForCategory(parseInt(value, 10));
  }

  updateCategoryPickerDisplay(key, value, name, color);

  const pop = document.getElementById('cat-picker-popover-' + key);
  if (pop) pop.classList.add('hidden');
}

function toggleCategoryPickerSingle(key, e) {
  closeQuickPopovers();
  if (e) e.stopPropagation();
  const pop = document.getElementById('cat-picker-popover-' + key);

  // Close all other single pickers
  document.querySelectorAll('.category-picker-single-wrapper [id^="cat-picker-popover-"]').forEach(p => {
    if (p !== pop) p.classList.add('hidden');
  });
  // Close multi-select dropdowns
  document.getElementById('popover-categories')?.classList.add('hidden');
  document.getElementById('popover-labels')?.classList.add('hidden');
  document.getElementById('popover-saved-searches')?.classList.add('hidden');
  document.getElementById('popover-rule-categories')?.classList.add('hidden');

  if (pop) {
    pop.classList.toggle('hidden');
    if (!pop.classList.contains('hidden')) {
      const searchInput = document.getElementById('cat-picker-search-' + key);
      if (searchInput) searchInput.value = '';
      renderCategoryPickerSingleList(key);
      setTimeout(() => {
        if (searchInput) searchInput.focus();
      }, 50);
    }
  }
  refreshIcons();
}

function renderCategoryPickerSingleList(key) {
  const container = document.getElementById('cat-picker-list-' + key);
  if (!container) return;

  const searchInput = document.getElementById('cat-picker-search-' + key);
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const inputEl = getCategoryPickerInput(key);
  const currentVal = inputEl ? String(inputEl.value || '') : '';

  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  const isBulk = key === 'bulk';
  const noneVal = isBulk ? 'none' : '';
  const noneText = isBulk ? 'Ohne Kategorie (Entfernen)' : 'Ohne Kategorie';
  const noneLabel = isBulk ? '[!] Ohne Kategorie (Entfernen)' : '[!] Ohne Kategorie';
  const isNoneSelected = isBulk ? (currentVal === 'none') : (!currentVal || currentVal === '' || currentVal === 'none');

  let html = '';
  if (!query || 'ohne kategorie'.includes(query) || 'keine'.includes(query) || (isBulk && 'entfernen'.includes(query))) {
    html += `
      <label data-cat-id="${noneVal}" onclick="selectCategoryPickerItem('${key}', '${noneVal}', '${noneText}', null)" class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer ${isNoneSelected ? 'bg-slate-100 font-medium' : ''}">
        <input type="radio" name="cat-picker-radio-${key}" value="${noneVal}" ${isNoneSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
        <span class="text-slate-700">${escapeHtml(noneLabel)}</span>
      </label>
    `;
  }

  parents.forEach(p => {
    const subs = childrenMap[p.id] || [];
    const parentSelfMatches = matchesCategorySearch(p, null, query);
    const matchingSubs = subs.filter(s => matchesCategorySearch(s, p, query));

    if (query && !parentSelfMatches && matchingSubs.length === 0) {
      return;
    }

    const isParentSelected = String(currentVal) === String(p.id);
    const subsToRender = query ? (matchingSubs.length > 0 ? matchingSubs : (parentSelfMatches ? subs : [])) : subs;

    html += `
      <div class="pt-1 border-t border-slate-100">
        <label data-cat-id="${p.id}" onclick="selectCategoryPickerItem('${key}', '${p.id}', '${escapeHtml(p.name)}', '${p.color}')" class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer font-medium text-slate-800 ${isParentSelected ? 'bg-slate-100' : ''}">
          <input type="radio" name="cat-picker-radio-${key}" value="${p.id}" ${isParentSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
          <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${p.color}"></span>
          <span class="truncate">${escapeHtml(p.name)}</span>
        </label>
    `;

    subsToRender.forEach(s => {
      const isSubSelected = String(currentVal) === String(s.id);
      const subDisplay = p.name ? `${p.name} > ${s.name}` : s.name;
      const subColor = s.color || p.color;

      html += `
        <label data-cat-id="${s.id}" onclick="selectCategoryPickerItem('${key}', '${s.id}', '${escapeHtml(subDisplay)}', '${subColor}')" class="flex items-center gap-2 py-1 px-1.5 pl-6 hover:bg-slate-50 rounded cursor-pointer text-slate-600 ${isSubSelected ? 'bg-slate-100 font-medium text-slate-900' : ''}">
          <input type="radio" name="cat-picker-radio-${key}" value="${s.id}" ${isSubSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
          <span class="text-slate-400 flex-shrink-0">-</span>
          <span class="truncate">${escapeHtml(s.name)}</span>
        </label>
      `;
    });

    html += `</div>`;
  });

  container.innerHTML = html || '<div class="text-slate-400 text-xs py-2 text-center">Keine Kategorien gefunden</div>';
}

function onCategoryPickerSearchKeydown(key, e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (key === 'global-cat') {
      const listContainer = document.getElementById('category-checkboxes-list');
      const firstCb = listContainer?.querySelector('input[type="checkbox"]');
      if (firstCb) {
        firstCb.checked = !firstCb.checked;
        onCategoryFilterCheckboxChange(firstCb);
      }
      return;
    }
    if (key === 'global-rule-cat') {
      const listContainer = document.getElementById('rule-category-checkboxes-list');
      const firstCb = listContainer?.querySelector('input[type="checkbox"]');
      if (firstCb) {
        firstCb.checked = !firstCb.checked;
        onRuleCategoryFilterCheckboxChange(firstCb);
      }
      return;
    }
    const listContainer = document.getElementById('cat-picker-list-' + key);
    if (listContainer) {
      const firstRow = listContainer.querySelector('[data-cat-id]');
      if (firstRow) firstRow.click();
    }
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (key === 'global-cat') {
      document.getElementById('popover-categories')?.classList.add('hidden');
      return;
    }
    if (key === 'global-rule-cat') {
      document.getElementById('popover-rule-categories')?.classList.add('hidden');
      return;
    }
    document.getElementById('cat-picker-popover-' + key)?.classList.add('hidden');
  }
}

function populateFilterDropdowns() {
  const accSelect = document.getElementById('filter-account');
  const importAccSelect = document.getElementById('import-target-account');
  const modalAccSelect = document.getElementById('tx-input-account');

  const accOptions = state.accounts.map(a => `<option value="${a.id}">${a.name} (${formatCurrency(a.current_balance)})</option>`).join('');

  if (accSelect) accSelect.innerHTML = '<option value="">Alle Konten</option>' + accOptions;
  if (importAccSelect) importAccSelect.innerHTML = accOptions;
  if (modalAccSelect) modalAccSelect.innerHTML = accOptions;

  ['tx', 'rule', 'bulk', 'auto-cat', 'budget'].forEach(key => {
    const input = getCategoryPickerInput(key);
    if (input) {
      setCategoryPickerValue(key, input.value || '');
    }
  });

  renderCategoryFilterCheckboxes();
  renderLabelFilterCheckboxes();
  renderActiveFilterChips();
  renderRuleCategoryFilterCheckboxes();
  updateRuleCategoryDropdownLabel();
  renderFinTSQuickAccounts();
}

// Quick Transaction Popovers (Category & Labels)
const quickPopoverState = {
  activeTxId: null,
  anchorEl: null,
  changedLabels: false,
  onSelect: null,
  currentCategoryId: null
};

function positionQuickPopover(popoverEl, anchorEl) {
  if (!popoverEl || !anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  const popoverWidth = popoverEl.offsetWidth || 288;
  const popoverHeight = popoverEl.offsetHeight || 300;

  let left = rect.left;
  let top = rect.bottom + 6;

  if (left + popoverWidth > window.innerWidth - 12) {
    left = window.innerWidth - popoverWidth - 12;
  }
  if (left < 12) left = 12;

  if (top + popoverHeight > window.innerHeight - 12 && rect.top - popoverHeight - 6 > 0) {
    top = rect.top - popoverHeight - 6;
  }

  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.style.top = `${Math.round(top)}px`;
}

function closeQuickPopovers() {
  const catPop = document.getElementById('tx-quick-category-popover');
  const lblPop = document.getElementById('tx-quick-labels-popover');
  const notePop = document.getElementById('tx-quick-notes-popover');
  if (catPop) catPop.classList.add('hidden');
  if (lblPop) lblPop.classList.add('hidden');
  if (notePop) notePop.classList.add('hidden');

  if (quickPopoverState.changedLabels) {
    quickPopoverState.changedLabels = false;
    loadMetadata();
  }
  quickPopoverState.activeTxId = null;
  quickPopoverState.anchorEl = null;
  quickPopoverState.onSelect = null;
  quickPopoverState.currentCategoryId = null;
}

function openTxQuickCategory(txId, anchorEl, event, options = {}) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  closeQuickPopovers();

  let onSelect = null;
  let currentCategoryId = null;
  if (typeof options === 'function') {
    onSelect = options;
  } else if (options && typeof options === 'object') {
    onSelect = options.onSelect;
    currentCategoryId = options.currentCategoryId;
  }

  quickPopoverState.activeTxId = txId;
  quickPopoverState.anchorEl = anchorEl;
  quickPopoverState.onSelect = onSelect || null;
  quickPopoverState.currentCategoryId = currentCategoryId !== undefined ? currentCategoryId : null;

  const pop = document.getElementById('tx-quick-category-popover');
  if (!pop) return;

  const searchInput = document.getElementById('tx-quick-category-search');
  if (searchInput) searchInput.value = '';

  renderQuickCategoryList();
  pop.classList.remove('hidden');
  positionQuickPopover(pop, anchorEl);
  refreshIcons();

  setTimeout(() => {
    if (searchInput) searchInput.focus();
  }, 50);
}

function renderQuickCategoryList() {
  const container = document.getElementById('tx-quick-category-list');
  if (!container) return;

  const searchInput = document.getElementById('tx-quick-category-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
  
  let currentVal = '';
  if (quickPopoverState.currentCategoryId !== null && quickPopoverState.currentCategoryId !== undefined) {
    currentVal = String(quickPopoverState.currentCategoryId || '');
  } else {
    const tx = state.currentTransactions?.find(t => t.id === quickPopoverState.activeTxId);
    currentVal = tx ? String(tx.category_id || '') : '';
  }

  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  const isNoneSelected = !currentVal || currentVal === '' || currentVal === 'null';

  let html = '';
  if (!query || 'ohne kategorie'.includes(query) || 'keine'.includes(query)) {
    html += `
      <label data-cat-id="none" onclick="selectQuickCategory(null)" class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded-lg cursor-pointer ${isNoneSelected ? 'bg-slate-100 font-medium' : ''}">
        <input type="radio" name="quick-cat-radio" value="" ${isNoneSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
        <span class="text-slate-700">[!] Ohne Kategorie</span>
      </label>
    `;
  }

  parents.forEach(p => {
    const subs = childrenMap[p.id] || [];
    const parentSelfMatches = matchesCategorySearch(p, null, query);
    const matchingSubs = subs.filter(s => matchesCategorySearch(s, p, query));

    if (query && !parentSelfMatches && matchingSubs.length === 0) {
      return;
    }

    const isParentSelected = String(currentVal) === String(p.id);
    const subsToRender = query ? (matchingSubs.length > 0 ? matchingSubs : (parentSelfMatches ? subs : [])) : subs;

    html += `
      <div class="pt-1 border-t border-slate-100">
        <label data-cat-id="${p.id}" onclick="selectQuickCategory(${p.id})" class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded-lg cursor-pointer font-medium text-slate-800 ${isParentSelected ? 'bg-slate-100' : ''}">
          <input type="radio" name="quick-cat-radio" value="${p.id}" ${isParentSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
          <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${p.color}"></span>
          <span class="truncate">${escapeHtml(p.name)}</span>
        </label>
    `;

    subsToRender.forEach(s => {
      const isSubSelected = String(currentVal) === String(s.id);
      html += `
        <label data-cat-id="${s.id}" onclick="selectQuickCategory(${s.id})" class="flex items-center gap-2 py-1 px-1.5 pl-6 hover:bg-slate-50 rounded-lg cursor-pointer text-slate-600 ${isSubSelected ? 'bg-slate-100 font-medium text-slate-900' : ''}">
          <input type="radio" name="quick-cat-radio" value="${s.id}" ${isSubSelected ? 'checked' : ''} class="pointer-events-none rounded-full text-brand-600 focus:ring-0">
          <span class="text-slate-400 flex-shrink-0">-</span>
          <span class="truncate">${escapeHtml(s.name)}</span>
        </label>
      `;
    });

    html += `</div>`;
  });

  container.innerHTML = html || '<div class="text-slate-400 text-xs py-2 text-center">Keine Kategorien gefunden</div>';
}

async function selectQuickCategory(categoryId) {
  if (quickPopoverState.onSelect) {
    const cb = quickPopoverState.onSelect;
    const txId = quickPopoverState.activeTxId;
    closeQuickPopovers();
    cb(categoryId, txId);
    return;
  }

  const txId = quickPopoverState.activeTxId;
  if (!txId) return;

  const targetTx = state.currentTransactions?.find(t => t.id === txId);
  const oldCategory = targetTx ? {
    id: targetTx.category_id,
    name: targetTx.category_name,
    color: targetTx.category_color,
    parent_name: targetTx.parent_name,
    is_transfer: targetTx.is_transfer
  } : null;

  // Optimistic update
  if (targetTx) {
    if (categoryId) {
      const cat = state.categories.find(c => c.id === categoryId);
      if (cat) {
        let pName = null;
        let cColor = cat.color;
        if (cat.parent_id) {
          const parent = state.categories.find(p => p.id === cat.parent_id);
          pName = parent ? parent.name : cat.parent_name;
          if (!cColor && parent) cColor = parent.color;
        }
        targetTx.category_id = cat.id;
        targetTx.category_name = cat.name;
        targetTx.category_color = cColor || '#64748b';
        targetTx.parent_name = pName;
        targetTx.is_transfer = 0;
      }
    } else {
      targetTx.category_id = null;
      targetTx.category_name = null;
      targetTx.category_color = null;
      targetTx.parent_name = null;
      targetTx.is_transfer = 0;
    }
    renderTransactionsTable(state.currentTransactions);
    renderMobileTransactionsList(state.currentTransactions);
    refreshIcons();
  }

  closeQuickPopovers();

  try {
    const res = await fetch('/api/transactions/batch-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: [txId],
        update_category: true,
        category_id: categoryId || 'none'
      })
    });
    if (!res.ok) {
      throw new Error('Fehler beim Speichern');
    }
    loadMetadata();
  } catch (err) {
    alert('Fehler beim Aktualisieren der Kategorie: ' + err.message);
    if (targetTx && oldCategory) {
      targetTx.category_id = oldCategory.id;
      targetTx.category_name = oldCategory.name;
      targetTx.category_color = oldCategory.color;
      targetTx.parent_name = oldCategory.parent_name;
      targetTx.is_transfer = oldCategory.is_transfer;
      renderTransactionsTable(state.currentTransactions);
      renderMobileTransactionsList(state.currentTransactions);
      refreshIcons();
    }
  }
}

function onQuickCategorySearchKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    const container = document.getElementById('tx-quick-category-list');
    const firstRow = container?.querySelector('[data-cat-id]');
    if (firstRow) firstRow.click();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeQuickPopovers();
  }
}

function openTxQuickLabels(txId, anchorEl, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  closeQuickPopovers();

  quickPopoverState.activeTxId = txId;
  quickPopoverState.anchorEl = anchorEl;

  const pop = document.getElementById('tx-quick-labels-popover');
  if (!pop) return;

  const searchInput = document.getElementById('tx-quick-labels-search');
  if (searchInput) searchInput.value = '';

  renderQuickLabelsList();
  pop.classList.remove('hidden');
  positionQuickPopover(pop, anchorEl);
  refreshIcons();

  setTimeout(() => {
    if (searchInput) searchInput.focus();
  }, 50);
}

function renderQuickLabelsList() {
  const container = document.getElementById('tx-quick-labels-list');
  if (!container) return;

  const searchInput = document.getElementById('tx-quick-labels-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
  const tx = state.currentTransactions?.find(t => t.id === quickPopoverState.activeTxId);
  const activeLabelIds = new Set(((tx && tx.labels) || []).map(l => l.id));

  const filteredLabels = state.labels.filter(l => !query || l.name.toLowerCase().includes(query));

  if (filteredLabels.length === 0) {
    container.innerHTML = '<div class="text-slate-400 text-xs py-2 text-center">Keine Labels gefunden</div>';
    return;
  }

  container.innerHTML = filteredLabels.map(l => {
    const isChecked = activeLabelIds.has(l.id);
    return `
      <label data-label-id="${l.id}" onclick="toggleTxQuickLabel(${l.id})" class="flex items-center justify-between p-1.5 hover:bg-slate-50 rounded-lg cursor-pointer ${isChecked ? 'bg-slate-100 font-medium' : ''}">
        <div class="flex items-center gap-2 truncate">
          <input type="checkbox" ${isChecked ? 'checked' : ''} class="pointer-events-none rounded text-brand-600 focus:ring-0">
          <span class="truncate">${escapeHtml(l.name)}</span>
        </div>
        <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${l.color}"></span>
      </label>
    `;
  }).join('');
}

async function toggleTxQuickLabel(labelId) {
  const txId = quickPopoverState.activeTxId;
  if (!txId) return;

  const targetTx = state.currentTransactions?.find(t => t.id === txId);
  if (!targetTx) return;

  if (!targetTx.labels) targetTx.labels = [];
  const oldLabels = [...targetTx.labels];
  const labelObj = state.labels.find(l => l.id === labelId);
  const exists = targetTx.labels.some(l => l.id === labelId);

  if (exists) {
    targetTx.labels = targetTx.labels.filter(l => l.id !== labelId);
  } else if (labelObj) {
    targetTx.labels.push(labelObj);
  }

  quickPopoverState.changedLabels = true;
  renderQuickLabelsList();
  renderTransactionsTable(state.currentTransactions);
  renderMobileTransactionsList(state.currentTransactions);
  refreshIcons();

  if (quickPopoverState.anchorEl) {
    const pop = document.getElementById('tx-quick-labels-popover');
    if (pop) positionQuickPopover(pop, quickPopoverState.anchorEl);
  }

  try {
    const res = await fetch('/api/transactions/batch-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: [txId],
        update_labels: true,
        label_mode: 'replace',
        labels: targetTx.labels.map(l => l.id)
      })
    });
    if (!res.ok) {
      throw new Error('Fehler beim Speichern');
    }
  } catch (err) {
    alert('Fehler beim Aktualisieren der Labels: ' + err.message);
    targetTx.labels = oldLabels;
    renderQuickLabelsList();
    renderTransactionsTable(state.currentTransactions);
    renderMobileTransactionsList(state.currentTransactions);
    refreshIcons();
  }
}

function onQuickLabelsSearchKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault();
    const container = document.getElementById('tx-quick-labels-list');
    const firstRow = container?.querySelector('[data-label-id]');
    if (firstRow) firstRow.click();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeQuickPopovers();
  }
}

// Quick Notes Popover
function updateQuickNotesCount() {
  const input = document.getElementById('tx-quick-notes-input');
  const countEl = document.getElementById('tx-quick-notes-count');
  if (input && countEl) {
    const len = input.value.length;
    countEl.textContent = `${len}/255`;
    if (len >= 255) {
      countEl.classList.add('text-rose-500');
    } else {
      countEl.classList.remove('text-rose-500');
    }
  }
}

function updateTxNotesCount() {
  const input = document.getElementById('tx-input-notes');
  const countEl = document.getElementById('tx-input-notes-count');
  if (input && countEl) {
    const len = input.value.length;
    countEl.textContent = `${len}/255`;
    if (len >= 255) {
      countEl.classList.add('text-rose-500');
    } else {
      countEl.classList.remove('text-rose-500');
    }
  }
}

function openTxQuickNote(txId, anchorEl, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  closeQuickPopovers();

  quickPopoverState.activeTxId = txId;
  quickPopoverState.anchorEl = anchorEl;

  const pop = document.getElementById('tx-quick-notes-popover');
  if (!pop) return;

  const tx = state.currentTransactions?.find(t => t.id === txId);
  const input = document.getElementById('tx-quick-notes-input');
  if (input) {
    input.value = (tx && tx.notes) ? tx.notes : '';
  }
  updateQuickNotesCount();

  pop.classList.remove('hidden');
  positionQuickPopover(pop, anchorEl);
  refreshIcons();

  setTimeout(() => {
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, 50);
}

function onQuickNotesKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeQuickPopovers();
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    saveTxQuickNote();
  }
}

async function saveTxQuickNote(forcedValue) {
  const txId = quickPopoverState.activeTxId;
  if (!txId) return;

  const input = document.getElementById('tx-quick-notes-input');
  let notes = (forcedValue !== undefined) ? forcedValue : (input ? input.value : '');
  notes = (notes || '').trim();

  if (notes.length > 255) {
    alert('Notiz darf maximal 255 Zeichen lang sein.');
    return;
  }

  const targetTx = state.currentTransactions?.find(t => t.id === txId);
  const oldNotes = targetTx ? targetTx.notes : '';
  if (targetTx) targetTx.notes = notes;

  closeQuickPopovers();
  renderTransactionsTable(state.currentTransactions);
  renderMobileTransactionsList(state.currentTransactions);
  refreshIcons();

  try {
    const res = await fetch(`/api/transactions/${txId}/notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Fehler beim Speichern');
    }
  } catch (err) {
    alert('Fehler beim Speichern der Notiz: ' + err.message);
    if (targetTx) targetTx.notes = oldNotes;
    renderTransactionsTable(state.currentTransactions);
    renderMobileTransactionsList(state.currentTransactions);
    refreshIcons();
  }
}

function initFilterDropdownListeners() {
  document.addEventListener('click', (e) => {
    const catWrapper = document.getElementById('dropdown-category-wrapper');
    const lblWrapper = document.getElementById('dropdown-label-wrapper');
    const ruleCatWrapper = document.getElementById('dropdown-rule-category-wrapper');
    const savedSearchesWrapper = document.getElementById('dropdown-saved-searches-wrapper');
    if (catWrapper && !catWrapper.contains(e.target)) {
      document.getElementById('popover-categories')?.classList.add('hidden');
    }
    if (lblWrapper && !lblWrapper.contains(e.target)) {
      document.getElementById('popover-labels')?.classList.add('hidden');
    }
    if (ruleCatWrapper && !ruleCatWrapper.contains(e.target)) {
      document.getElementById('popover-rule-categories')?.classList.add('hidden');
    }
    if (savedSearchesWrapper && !savedSearchesWrapper.contains(e.target)) {
      document.getElementById('popover-saved-searches')?.classList.add('hidden');
    }
    const reportCatPopover = document.getElementById('popover-report-categories');
    if (reportCatPopover && !reportCatPopover.contains(e.target) && !e.target.closest('button[onclick*="toggleReportCategoryDropdown"]')) {
      reportCatPopover.classList.add('hidden');
    }
    document.querySelectorAll('.category-picker-single-wrapper').forEach(wrapper => {
      if (!wrapper.contains(e.target)) {
        wrapper.querySelector('[id^="cat-picker-popover-"]')?.classList.add('hidden');
      }
    });

    // Close quick popovers if click is outside
    const quickCatPop = document.getElementById('tx-quick-category-popover');
    const quickLblPop = document.getElementById('tx-quick-labels-popover');
    const quickNotePop = document.getElementById('tx-quick-notes-popover');
    const isInsideQuickCat = quickCatPop && quickCatPop.contains(e.target);
    const isInsideQuickLbl = quickLblPop && quickLblPop.contains(e.target);
    const isInsideQuickNote = quickNotePop && quickNotePop.contains(e.target);
    const isAnchor = quickPopoverState.anchorEl && quickPopoverState.anchorEl.contains(e.target);

    if (!isInsideQuickCat && !isInsideQuickLbl && !isInsideQuickNote && !isAnchor) {
      closeQuickPopovers();
    }
  });

  window.addEventListener('resize', () => {
    const quickCatPop = document.getElementById('tx-quick-category-popover');
    const quickLblPop = document.getElementById('tx-quick-labels-popover');
    const quickNotePop = document.getElementById('tx-quick-notes-popover');
    if (quickCatPop && !quickCatPop.classList.contains('hidden') && quickPopoverState.anchorEl) {
      positionQuickPopover(quickCatPop, quickPopoverState.anchorEl);
    }
    if (quickLblPop && !quickLblPop.classList.contains('hidden') && quickPopoverState.anchorEl) {
      positionQuickPopover(quickLblPop, quickPopoverState.anchorEl);
    }
    if (quickNotePop && !quickNotePop.classList.contains('hidden') && quickPopoverState.anchorEl) {
      positionQuickPopover(quickNotePop, quickPopoverState.anchorEl);
    }
  });

  window.addEventListener('scroll', (e) => {
    const quickCatPop = document.getElementById('tx-quick-category-popover');
    const quickLblPop = document.getElementById('tx-quick-labels-popover');
    const quickNotePop = document.getElementById('tx-quick-notes-popover');
    if ((quickCatPop && !quickCatPop.classList.contains('hidden')) || 
        (quickLblPop && !quickLblPop.classList.contains('hidden')) || 
        (quickNotePop && !quickNotePop.classList.contains('hidden'))) {
      if (e.target && (quickCatPop?.contains(e.target) || quickLblPop?.contains(e.target) || quickNotePop?.contains(e.target))) {
        return;
      }
      closeQuickPopovers();
    }
  }, true);
}

function toggleCategoryDropdown(e) {
  closeQuickPopovers();
  if (e) e.stopPropagation();
  const pop = document.getElementById('popover-categories');
  const lblPop = document.getElementById('popover-labels');
  if (lblPop) lblPop.classList.add('hidden');
  document.getElementById('popover-saved-searches')?.classList.add('hidden');
  document.getElementById('popover-rule-categories')?.classList.add('hidden');
  document.querySelectorAll('.category-picker-single-wrapper [id^="cat-picker-popover-"]').forEach(p => p.classList.add('hidden'));
  if (pop) {
    pop.classList.toggle('hidden');
    if (!pop.classList.contains('hidden')) {
      setTimeout(() => {
        const searchInput = document.getElementById('category-filter-search');
        if (searchInput) searchInput.focus();
      }, 50);
    }
  }
  refreshIcons();
}

function toggleLabelDropdown(e) {
  closeQuickPopovers();
  if (e) e.stopPropagation();
  const pop = document.getElementById('popover-labels');
  const catPop = document.getElementById('popover-categories');
  if (catPop) catPop.classList.add('hidden');
  document.getElementById('popover-saved-searches')?.classList.add('hidden');
  document.getElementById('popover-rule-categories')?.classList.add('hidden');
  document.querySelectorAll('.category-picker-single-wrapper [id^="cat-picker-popover-"]').forEach(p => p.classList.add('hidden'));
  if (pop) pop.classList.toggle('hidden');
  refreshIcons();
}

function toggleSavedSearchesDropdown(e) {
  closeQuickPopovers();
  if (e) e.stopPropagation();
  const pop = document.getElementById('popover-saved-searches');
  document.getElementById('popover-categories')?.classList.add('hidden');
  document.getElementById('popover-labels')?.classList.add('hidden');
  document.getElementById('popover-rule-categories')?.classList.add('hidden');
  document.querySelectorAll('.category-picker-single-wrapper [id^="cat-picker-popover-"]').forEach(p => p.classList.add('hidden'));
  if (pop) pop.classList.toggle('hidden');
  refreshIcons();
}

function closeSavedSearchesDropdown() {
  document.getElementById('popover-saved-searches')?.classList.add('hidden');
}

function renderCategoryFilterCheckboxes() {
  const container = document.getElementById('category-checkboxes-list');
  if (!container) return;

  const searchInput = document.getElementById('category-filter-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  const isNoneChecked = state.filters.category_ids.includes("none");

  let html = '';
  if (!query || 'ohne kategorie'.includes(query) || 'keine'.includes(query)) {
    html += `
      <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer">
        <input type="checkbox" value="none" ${isNoneChecked ? 'checked' : ''} onchange="onCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
        <span class="text-slate-700">[!] Ohne Kategorie</span>
      </label>
    `;
  }

  parents.forEach(p => {
    const subs = childrenMap[p.id] || [];
    const parentSelfMatches = matchesCategorySearch(p, null, query);
    const matchingSubs = subs.filter(s => matchesCategorySearch(s, p, query));

    if (query && !parentSelfMatches && matchingSubs.length === 0) {
      return;
    }

    const isParentChecked = state.filters.category_ids.includes(String(p.id));
    const subsToRender = query ? (matchingSubs.length > 0 ? matchingSubs : (parentSelfMatches ? subs : [])) : subs;

    html += `
      <div class="pt-1 border-t border-slate-100">
        <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer font-medium text-slate-800">
          <input type="checkbox" value="${p.id}" ${isParentChecked ? 'checked' : ''} onchange="onCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
          <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${p.color}"></span>
          <span class="truncate">${escapeHtml(p.name)}</span>
        </label>
    `;

    subsToRender.forEach(s => {
      const isSubChecked = state.filters.category_ids.includes(String(s.id));
      html += `
        <label class="flex items-center gap-2 py-1 px-1.5 pl-6 hover:bg-slate-50 rounded cursor-pointer text-slate-600">
          <input type="checkbox" value="${s.id}" ${isSubChecked ? 'checked' : ''} onchange="onCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
          <span class="text-slate-400 flex-shrink-0">-</span>
          <span class="truncate">${escapeHtml(s.name)}</span>
        </label>
      `;
    });

    html += `</div>`;
  });

  container.innerHTML = html || '<div class="text-slate-400 text-xs py-2 text-center">Keine Kategorien gefunden</div>';
  updateCategoryDropdownLabel();
}

function renderLabelFilterCheckboxes() {
  const container = document.getElementById('label-checkboxes-list');
  if (!container) return;

  if (state.labels.length === 0) {
    container.innerHTML = '<div class="text-slate-400 text-xs py-2">Keine Labels vorhanden</div>';
    return;
  }

  container.innerHTML = state.labels.map(l => {
    const isChecked = state.filters.label_ids.includes(l.id);
    return `
      <label class="flex items-center justify-between p-1.5 hover:bg-slate-50 rounded cursor-pointer">
        <div class="flex items-center gap-2">
          <input type="checkbox" value="${l.id}" ${isChecked ? 'checked' : ''} onchange="onLabelFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
          <span class="font-medium text-slate-800">${escapeHtml(l.name)}</span>
        </div>
        <span class="w-2.5 h-2.5 rounded-full" style="background-color: ${l.color}"></span>
      </label>
    `;
  }).join('');

  updateLabelDropdownLabel();
}

function onCategoryFilterCheckboxChange(cb) {
  const val = cb.value;
  if (cb.checked) {
    if (!state.filters.category_ids.includes(val)) state.filters.category_ids.push(val);
  } else {
    state.filters.category_ids = state.filters.category_ids.filter(x => x !== val);
  }
  updateCategoryDropdownLabel();
  renderActiveFilterChips();
  loadTransactions(1);
}

function onLabelFilterCheckboxChange(cb) {
  const val = parseInt(cb.value);
  if (cb.checked) {
    if (!state.filters.label_ids.includes(val)) state.filters.label_ids.push(val);
  } else {
    state.filters.label_ids = state.filters.label_ids.filter(x => x !== val);
  }
  updateLabelDropdownLabel();
  renderActiveFilterChips();
  loadTransactions(1);
}

function selectAllCategories(select) {
  if (select) {
    const all = ["none"].concat(state.categories.map(c => String(c.id)));
    state.filters.category_ids = all;
  } else {
    state.filters.category_ids = [];
  }
  renderCategoryFilterCheckboxes();
  renderActiveFilterChips();
  loadTransactions(1);
}

function selectAllLabels(select) {
  if (select) {
    state.filters.label_ids = state.labels.map(l => l.id);
  } else {
    state.filters.label_ids = [];
  }
  renderLabelFilterCheckboxes();
  renderActiveFilterChips();
  loadTransactions(1);
}

function updateCategoryDropdownLabel() {
  const lbl = document.getElementById('label-selected-categories');
  if (!lbl) return;
  const count = state.filters.category_ids.length;
  if (count === 0) {
    lbl.textContent = 'Alle Kategorien';
  } else if (count === 1) {
    const val = state.filters.category_ids[0];
    if (val === 'none') {
      lbl.textContent = 'Ohne Kategorie';
    } else {
      const cat = state.categories.find(c => String(c.id) === val);
      lbl.textContent = cat ? cat.name : '1 Kategorie';
    }
  } else {
    lbl.textContent = `${count} Kategorien gewählt`;
  }
}

function updateLabelDropdownLabel() {
  const lbl = document.getElementById('label-selected-labels');
  if (!lbl) return;
  const count = state.filters.label_ids.length;
  if (count === 0) {
    lbl.textContent = 'Alle Labels';
  } else if (count <= 2) {
    const names = state.filters.label_ids.map(id => {
      const l = state.labels.find(x => x.id === id);
      return l ? l.name : '';
    }).filter(Boolean);
    lbl.textContent = names.join(', ');
  } else {
    lbl.textContent = `${count} Labels gewählt`;
  }
}

function renderActiveFilterChips() {
  const container = document.getElementById('active-filter-chips');
  if (!container) return;

  const chips = [];

  state.filters.category_ids.forEach(val => {
    let name = 'Ohne Kategorie';
    let color = '#94a3b8';
    if (val !== 'none') {
      const cat = state.categories.find(c => String(c.id) === val);
      if (cat) {
        name = cat.parent_name ? `${cat.parent_name} > ${cat.name}` : cat.name;
        color = cat.color || '#10b981';
      }
    }
    chips.push(`
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium" style="background-color: ${color}20; color: ${color}; border: 1px solid ${color}40">
        <span>${escapeHtml(name)}</span>
        <button type="button" onclick="removeCategoryChip('${val}')" class="hover:opacity-75 font-bold ml-0.5">✕</button>
      </span>
    `);
  });

  state.filters.label_ids.forEach(lid => {
    const l = state.labels.find(x => x.id === lid);
    if (l) {
      chips.push(`
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold" style="background-color: ${l.color}20; color: ${l.color}; border: 1px solid ${l.color}40">
          <span>${escapeHtml(l.name)}</span>
          <button type="button" onclick="removeLabelChip(${lid})" class="hover:opacity-75 font-bold ml-0.5">✕</button>
        </span>
      `);
    }
  });

  if (state.filters.amount) {
    const modeLabel = state.filters.amount_mode && state.filters.amount_mode !== "exact" ? ` (+/-${state.filters.amount_mode}%)` : " (Exakt)";
    const amtNum = parseFloat(state.filters.amount) || 0;
    chips.push(`
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-300">
        <span>Betrag ~ ${formatCurrency(amtNum)}${modeLabel}</span>
        <button type="button" onclick="removeAmountChip()" class="hover:opacity-75 font-bold ml-0.5">✕</button>
      </span>
    `);
  }

  if (state.filters.ids && state.filters.ids.length > 0) {
    chips.push(`
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-800 border border-indigo-300">
        <span>Gefiltert: ${state.filters.ids.length} Buchung(en)</span>
        <button type="button" onclick="removeIdsChip()" class="hover:opacity-75 font-bold ml-0.5" title="Filter aufheben">✕</button>
      </span>
    `);
  }

  container.innerHTML = chips.join("");
}

function removeIdsChip() {
  state.filters.ids = null;
  renderActiveFilterChips();
  loadTransactions(1);
}

function removeCategoryChip(val) {
  state.filters.category_ids = state.filters.category_ids.filter(x => x !== val);
  renderCategoryFilterCheckboxes();
  renderActiveFilterChips();
  loadTransactions(1);
}

function removeLabelChip(lid) {
  state.filters.label_ids = state.filters.label_ids.filter(x => x !== lid);
  renderLabelFilterCheckboxes();
  renderActiveFilterChips();
  loadTransactions(1);
}

function removeAmountChip() {
  state.filters.amount = '';
  const input = document.getElementById('tx-search-amount');
  if (input) input.value = '';
  renderActiveFilterChips();
  loadTransactions(1);
}

function renderSidebarAccounts() {
  const listEl = document.getElementById('sidebar-accounts-list');
  if (!listEl) return;
  listEl.innerHTML = state.accounts.map(a => `
    <div class="flex items-center justify-between py-1 px-1.5 rounded hover:bg-slate-800 cursor-pointer" onclick="filterByAccount(${a.id})">
      <div class="flex items-center gap-2 truncate">
        <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${a.color}"></span>
        <span class="truncate text-slate-300 font-medium">${escapeHtml(a.name)}</span>
        ${!a.include_in_net_worth ? '<span class="text-[9px] bg-amber-500/20 text-amber-300 px-1 rounded flex-shrink-0">Separat</span>' : ''}
      </div>
      <span class="font-semibold ${a.current_balance >= 0 ? 'text-slate-200' : 'text-rose-400'}">
        ${formatCurrency(a.current_balance)}
      </span>
    </div>
  `).join('');
}

function filterByAccount(accId) {
  const select = document.getElementById('filter-account');
  if (select) {
    select.value = accId;
    onGlobalFilterChange();
  }
}

// ============================================================================
// Formatters & Utilities
// ============================================================================
function formatCurrency(num) {
  const val = Number(num || 0);
  return val.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    return `${parts[2]}.${parts[1]}.${parts[0]}`;
  }
  return dateStr;
}

function formatDateDE(dateStr) {
  return formatDate(dateStr);
}

// ============================================================================
// DASHBOARD VIEW
// ============================================================================
async function loadDashboard() {
  const params = new URLSearchParams();
  if (state.filters.account_id) params.append('account_id', state.filters.account_id);
  if (state.filters.start_date) params.append('start_date', state.filters.start_date);
  if (state.filters.end_date) params.append('end_date', state.filters.end_date);
  params.append('avg_months', state.monthCourseAvg || 6);

  try {
    const [stats, recentTx, fcRes] = await Promise.all([
      fetch(`/api/stats/dashboard?${params}`).then(r => r.json()),
      fetch(`/api/transactions?limit=6&${params}`).then(r => r.json()),
      fetch(`/api/stats/forecast?${params}`).then(r => r.json()).catch(() => null)
    ]);

    document.getElementById('kpi-balance').textContent = formatCurrency(stats.total_balance);
    const loanSubEl = document.getElementById('kpi-loan-sub');
    if (loanSubEl) {
      if (stats.excluded_balance && Math.abs(stats.excluded_balance) > 0.01) {
        loanSubEl.textContent = `Offene Verbindlichkeiten: ${formatCurrency(stats.excluded_balance)}`;
        loanSubEl.classList.remove('hidden');
      } else {
        loanSubEl.classList.add('hidden');
      }
    }
    document.getElementById('kpi-income').textContent = formatCurrency(stats.total_income);
    document.getElementById('kpi-expenses').textContent = formatCurrency(stats.total_expense);
    document.getElementById('kpi-savings').textContent = formatCurrency(stats.net_savings);
    document.getElementById('kpi-savings-rate').textContent = `${stats.savings_rate} %`;

    if (fcRes) {
      const now = new Date();
      const monthNames = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
      const curMonthName = monthNames[now.getMonth()];
      const nextMonthName = monthNames[(now.getMonth() + 1) % 12];

      const curCountBadge = document.getElementById('fc-count-badge');
      if (curCountBadge) {
        const recCount = fcRes.recurring_count || 0;
        const curAmort = fcRes.amortization_count_current || 0;
        const nextAmort = fcRes.amortization_count_next || 0;
        const amortCount = curAmort + nextAmort;
        let badgeText = `${recCount} regelmäßige Buchung${recCount === 1 ? '' : 'en'}`;
        if (amortCount > 0) {
          badgeText += ` + ${amortCount} Tilgung${amortCount === 1 ? '' : 'en'}`;
        }
        curCountBadge.textContent = badgeText;
      }

      const curMonthEl = document.getElementById('fc-cur-month-name');
      if (curMonthEl) curMonthEl.textContent = curMonthName;
      const nextMonthEl = document.getElementById('fc-next-month-name');
      if (nextMonthEl) nextMonthEl.textContent = nextMonthName;

      document.getElementById('fc-cur-income').textContent = formatCurrency(fcRes.current_month.income);
      document.getElementById('fc-cur-expense').textContent = formatCurrency(fcRes.current_month.expense);
      const curNetEl = document.getElementById('fc-cur-net');
      if (curNetEl) {
        curNetEl.textContent = `${fcRes.current_month.net >= 0 ? '+' : ''}${formatCurrency(fcRes.current_month.net)}`;
        curNetEl.className = `font-extrabold ${fcRes.current_month.net >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
      }

      document.getElementById('fc-next-income').textContent = formatCurrency(fcRes.next_month.income);
      document.getElementById('fc-next-expense').textContent = formatCurrency(fcRes.next_month.expense);
      const nextNetEl = document.getElementById('fc-next-net');
      if (nextNetEl) {
        nextNetEl.textContent = `${fcRes.next_month.net >= 0 ? '+' : ''}${formatCurrency(fcRes.next_month.net)}`;
        nextNetEl.className = `font-extrabold ${fcRes.next_month.net >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
      }
    }

    renderMonthlyChart(stats.monthly);
    renderCategoryChart(stats.categories);
    renderMonthCourseChart(stats.month_course);
    renderLabelChart(stats.labels);
    renderNetWorthTrendChart(stats.net_worth_trend);
    renderRecentTransactions(recentTx.transactions);

    refreshIcons();
  } catch (err) {
    console.error('Fehler beim Laden des Dashboards:', err);
  }
}

function renderMonthlyChart(monthly) {
  const canvas = document.getElementById('chart-monthly-trend');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (state.charts.monthly) state.charts.monthly.destroy();

  const isDaily = monthly.is_daily;
  const todayIdx = (isDaily && monthly.today_index !== undefined) ? monthly.today_index : null;
  const subtitle = document.getElementById('chart-trend-subtitle');
  if (subtitle) {
    subtitle.textContent = isDaily ? 'Täglicher Cashflow im gewählten Zeitraum' : 'Monatlicher Cashflow im Zeitverlauf';
  }

  const labels = (monthly.labels || []).map(m => {
    if (isDaily) {
      if (m.includes('.')) {
        const parts = m.split('.');
        return parts.length >= 2 ? `${parts[0]}.${parts[1]}.` : m;
      }
      const parts = m.split('-');
      return parts.length === 3 ? `${parts[2]}.${parts[1]}.` : m;
    } else {
      const parts = m.split('-');
      const months = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
      return parts.length === 2 ? `${months[parseInt(parts[1]) - 1]} ${parts[0].slice(2)}` : m;
    }
  });

  const hasForecast = (monthly.forecast_income || []).some(v => v > 0) || (monthly.forecast_expense || []).some(v => v > 0);

  const datasets = [];

  // Real Income
  datasets.push({
    label: 'Einnahmen (Ist)',
    data: monthly.income || [],
    backgroundColor: '#22c55e',
    borderRadius: 4,
    stack: 'income'
  });

  // Forecast Income (pale green / blass grün)
  if (hasForecast) {
    datasets.push({
      label: 'Einnahmen (Prognose)',
      data: monthly.forecast_income || [],
      backgroundColor: '#86efac',
      borderColor: '#22c55e',
      borderWidth: 1,
      borderRadius: 4,
      stack: 'income'
    });
  }

  // Real Expense
  datasets.push({
    label: 'Ausgaben (Ist)',
    data: monthly.expense || [],
    backgroundColor: '#ef4444',
    borderRadius: 4,
    stack: 'expense'
  });

  // Forecast Expense (pale red / blass rot)
  if (hasForecast) {
    datasets.push({
      label: 'Ausgaben (Prognose & Tilgung)',
      data: monthly.forecast_expense || [],
      backgroundColor: '#fca5a5',
      borderColor: '#ef4444',
      borderWidth: 1,
      borderRadius: 4,
      stack: 'expense'
    });
  }

  const todayHighlightPlugin = {
    id: 'todayHighlight',
    beforeDraw: (chart) => {
      if (!isDaily || todayIdx === null || todayIdx === undefined) return;
      const { ctx: c, chartArea, scales } = chart;
      const xScale = scales.x;
      const yScale = scales.y;
      if (!chartArea || !xScale || !yScale) return;

      const count = chart.data.labels ? chart.data.labels.length : 0;
      if (todayIdx < 0 || todayIdx >= count) return;

      let left, right;
      if (typeof xScale.getPixelForValue === 'function') {
        const center = xScale.getPixelForValue(todayIdx);
        let bandWidth = 0;
        if (count > 1) {
          bandWidth = Math.abs(xScale.getPixelForValue(1) - xScale.getPixelForValue(0));
        } else {
          bandWidth = chartArea.width;
        }
        left = Math.max(chartArea.left, center - bandWidth / 2);
        right = Math.min(chartArea.right, center + bandWidth / 2);
      } else {
        return;
      }

      c.save();
      // Hintergrundfläche für den heutigen Tag
      c.fillStyle = 'rgba(99, 102, 241, 0.09)';
      c.fillRect(left, chartArea.top, right - left, chartArea.bottom - chartArea.top);

      // Sanfte Umrandung der heutigen Tagesspalte
      c.strokeStyle = 'rgba(99, 102, 241, 0.25)';
      c.lineWidth = 1;
      c.strokeRect(left, chartArea.top, right - left, chartArea.bottom - chartArea.top);
      c.restore();
    }
  };

  state.charts.monthly = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: labels,
      datasets: datasets
    },
    plugins: [todayHighlightPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      onClick: (evt, elements, chart) => {
        if (!monthly.is_daily) return;
        const points = chart.getElementsAtEventForMode(evt, 'index', { intersect: false }, true);
        if (points.length > 0) {
          const idx = points[0].index;
          const dateStr = monthly.full_dates ? monthly.full_dates[idx] : null;
          if (dateStr && dateStr.length === 10) {
            openDayDetailsModal(dateStr);
          }
        }
      },
      onHover: (evt, elements) => {
        const target = evt.native ? evt.native.target : evt.target;
        if (target) {
          target.style.cursor = (monthly.is_daily && elements && elements.length > 0) ? 'pointer' : 'default';
        }
      },
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, font: { size: 11 } } },
        tooltip: {
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return '';
              const label = items[0].label;
              if (isDaily && todayIdx !== null && todayIdx !== undefined) {
                if (idx === todayIdx) return `${label} (Heute - Stand jetzt)`;
                if (idx > todayIdx) return `${label} (Prognose)`;
                return `${label} (Realer Verlauf)`;
              }
              return label;
            },
            label: (ctx) => {
              if (ctx.raw === 0) return null;
              return `${ctx.dataset.label}: ${formatCurrency(ctx.raw)}`;
            }
          }
        }
      },
      scales: {
        y: {
          stacked: true,
          ticks: {
            callback: (v) => `${v} €`,
            font: { size: 10 }
          },
          grid: { color: '#f1f5f9' }
        },
        x: {
          stacked: true,
          grid: {
            display: false
          },
          ticks: {
            font: { size: 10 },
            color: (ctx) => (isDaily && todayIdx !== null && ctx.index === todayIdx) ? '#4f46e5' : '#64748b'
          }
        }
      }
    }
  });
}

function setCategoryChartMode(mode) {
  state.categoryChartMode = mode;
  const btnMain = document.getElementById('cat-mode-main');
  const btnSub = document.getElementById('cat-mode-sub');
  if (btnMain && btnSub) {
    if (mode === 'main') {
      btnMain.className = 'px-2 py-1 rounded-md transition-all bg-white text-slate-800 shadow-sm font-semibold';
      btnSub.className = 'px-2 py-1 rounded-md transition-all text-slate-500 hover:text-slate-800 font-medium';
    } else {
      btnMain.className = 'px-2 py-1 rounded-md transition-all text-slate-500 hover:text-slate-800 font-medium';
      btnSub.className = 'px-2 py-1 rounded-md transition-all bg-white text-slate-800 shadow-sm font-semibold';
    }
  }
  if (state.lastCategoriesData) {
    renderCategoryChart(state.lastCategoriesData);
  }
}

function renderCategoryChart(categories) {
  if (categories) {
    state.lastCategoriesData = categories;
  } else {
    categories = state.lastCategoriesData || [];
  }

  const canvas = document.getElementById('chart-category-donut');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (state.charts.category) state.charts.category.destroy();

  const mode = state.categoryChartMode || 'main';
  let processedCats = [];

  if (mode === 'main') {
    const groupMap = {};
    let totalExpenseSum = 0;

    (categories || []).forEach(c => {
      if (c.amount <= 0) return;
      totalExpenseSum += c.amount;

      let key, name, color, icon, parentId, catId;
      if (c.parent_id) {
        key = `p_${c.parent_id}`;
        name = c.parent_name || 'Hauptkategorie';
        color = c.parent_color || c.color || '#94a3b8';
        icon = c.parent_icon || c.icon || 'tag';
        parentId = c.parent_id;
        catId = null;
      } else {
        key = `c_${c.id}`;
        name = c.name || 'Ohne Kategorie';
        color = c.color || '#94a3b8';
        icon = c.icon || 'help-circle';
        parentId = null;
        catId = c.id;
      }

      if (!groupMap[key]) {
        groupMap[key] = { key, name, color, icon, parentId, catId, amount: 0 };
      }
      groupMap[key].amount += c.amount;
    });

    processedCats = Object.values(groupMap).map(item => {
      const pct = totalExpenseSum > 0 ? (item.amount / totalExpenseSum * 100).toFixed(1) : '0.0';
      return {
        id: item.catId,
        parentId: item.parentId,
        name: item.name,
        color: item.color,
        icon: item.icon,
        amount: Math.round(item.amount * 100) / 100,
        percentage: pct
      };
    }).sort((a, b) => b.amount - a.amount);
  } else {
    processedCats = (categories || []).filter(c => c.amount > 0).map(c => ({
      id: c.id,
      parentId: null,
      name: c.display_name || c.name,
      color: c.color || '#94a3b8',
      icon: c.icon || 'tag',
      amount: c.amount,
      percentage: c.percentage
    })).sort((a, b) => b.amount - a.amount);
  }

  const topCats = processedCats.slice(0, 7);
  state.lastTopCats = topCats;
  const labels = topCats.map(c => c.name);
  const data = topCats.map(c => c.amount);
  const colors = topCats.map(c => c.color || '#94a3b8');

  state.charts.category = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length > 0 ? labels : ['Keine Daten'],
      datasets: [{
        data: data.length > 0 ? data : [1],
        backgroundColor: colors.length > 0 ? colors : ['#e2e8f0'],
        borderWidth: 2,
        borderColor: '#ffffff'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '70%',
      onClick: (evt, elements) => {
        if (!elements || elements.length === 0) return;
        const index = elements[0].index;
        const catItem = topCats[index];
        if (catItem) {
          drilldownDashboardCategory(catItem);
        }
      },
      onHover: (evt, elements) => {
        evt.native.target.style.cursor = elements && elements.length > 0 ? 'pointer' : 'default';
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.label}: ${formatCurrency(ctx.raw)}`
          }
        }
      }
    }
  });

  const listEl = document.getElementById('dashboard-category-list');
  if (!listEl) return;
  if (topCats.length === 0) {
    listEl.innerHTML = '<div class="text-slate-400 text-center py-2">Keine Ausgaben im Zeitraum</div>';
    return;
  }
  listEl.innerHTML = topCats.map((c, idx) => `
    <div class="flex items-center justify-between p-1.5 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer group" onclick="drilldownDashboardCategoryByIndex(${idx})">
      <div class="flex items-center gap-1.5 truncate">
        <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${c.color}"></span>
        <span class="truncate text-slate-700 group-hover:text-brand-600 transition-colors" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span>
      </div>
      <div class="flex items-center gap-2 flex-shrink-0">
        <span class="font-semibold text-slate-800">${formatCurrency(c.amount)}</span>
        <span class="text-slate-400 text-[10px] w-8 text-right">${c.percentage}%</span>
      </div>
    </div>
  `).join('');
}

function renderLabelChart(labels) {
  const canvas = document.getElementById('chart-label-bar') || document.getElementById('chart-person-bar');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (state.charts.label) state.charts.label.destroy();

  const activeLabels = (labels || []).filter(l => l.amount > 0);
  state.lastActiveLabels = activeLabels;
  const chartLabels = activeLabels.map(l => l.name);
  const data = activeLabels.map(l => l.amount);
  const colors = activeLabels.map(l => l.color || '#6366f1');

  state.charts.label = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: chartLabels.length > 0 ? chartLabels : ['Keine Daten'],
      datasets: [{
        label: 'Ausgaben (€)',
        data: data.length > 0 ? data : [0],
        backgroundColor: colors.length > 0 ? colors : ['#e2e8f0'],
        borderRadius: 5
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      onClick: (evt, elements) => {
        if (!elements || elements.length === 0) return;
        const index = elements[0].index;
        const lblItem = activeLabels[index];
        if (lblItem) {
          drilldownDashboardLabel(lblItem);
        }
      },
      onHover: (evt, elements) => {
        evt.native.target.style.cursor = elements && elements.length > 0 ? 'pointer' : 'default';
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.label}: ${formatCurrency(ctx.raw)}`
          }
        }
      },
      scales: {
        y: {
          ticks: { font: { size: 9 }, callback: (v) => `${v} €` },
          grid: { color: '#f1f5f9' }
        },
        x: {
          grid: { display: false },
          ticks: { font: { size: 10 } }
        }
      }
    }
  });

  const listEl = document.getElementById('dashboard-label-list');
  listEl.innerHTML = activeLabels.map((l, idx) => `
    <div class="flex items-center justify-between p-1.5 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer group" onclick="drilldownDashboardLabelByIndex(${idx})">
      <span class="badge group-hover:ring-1 group-hover:ring-brand-400 transition-all" style="background-color: ${l.color}20; color: ${l.color}">
        ${escapeHtml(l.name)}
      </span>
      <span class="font-semibold text-slate-700">${formatCurrency(l.amount)}</span>
    </div>
  `).join('');
}

function renderRecentTransactions(transactions) {
  const container = document.getElementById('dashboard-recent-transactions');
  if (!transactions || transactions.length === 0) {
    container.innerHTML = '<div class="text-slate-400 text-center py-6 text-xs">Noch keine Buchungen vorhanden. Lade eine CSV-Datei hoch oder erstelle eine Buchung!</div>';
    return;
  }

  container.innerHTML = transactions.map(tx => {
    const isIncome = tx.amount > 0;
    const isTrans = tx.is_transfer;
    const amtClass = isTrans ? 'amount-transfer' : (isIncome ? 'amount-positive' : 'amount-negative');

    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl hover:bg-slate-50 transition-colors border border-slate-100">
        <div class="flex items-center gap-3 truncate">
          <div class="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0" style="background-color: ${tx.category_color || '#94a3b8'}20; color: ${tx.category_color || '#64748b'}">
            <i data-lucide="${tx.category_icon || 'receipt'}" class="w-4 h-4"></i>
          </div>
          <div class="truncate">
            <div class="font-semibold text-slate-800 text-xs md:text-sm truncate flex items-center gap-1.5">
              <span>${escapeHtml(tx.payee || tx.purpose || 'Buchung')}</span>
              ${tx.is_recurring ? `<span title="Regelmäßige Buchung (${tx.recurrence_interval})"><i data-lucide="repeat" class="w-3.5 h-3.5 text-indigo-500"></i></span>` : ''}
            </div>
            <div class="text-[11px] text-slate-400 flex items-center gap-1.5">
              <span>${formatDate(tx.date)}</span>
              <span>-</span>
              <span>${escapeHtml(tx.account_name)}</span>
              ${tx.labels.length > 0 ? `<span>-</span><span class="text-indigo-600 font-medium">${tx.labels.map(l => escapeHtml(l.name)).join(', ')}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="text-right flex-shrink-0 pl-2">
          <div class="text-xs md:text-sm ${amtClass}">${formatCurrency(tx.amount)}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderMonthCourseChart(monthCourse) {
  const widgetEl = document.querySelector('[data-widget-id="widget-month-course"]');
  if (!monthCourse || monthCourse.is_single_month === false) {
    if (widgetEl) widgetEl.classList.add('hidden');
    if (state.charts.monthCourse) {
      state.charts.monthCourse.destroy();
      state.charts.monthCourse = null;
    }
    return;
  }
  if (widgetEl) widgetEl.classList.remove('hidden');

  const canvas = document.getElementById('chart-month-course');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (state.charts.monthCourse) state.charts.monthCourse.destroy();

  if (!monthCourse.labels) return;

  const isCurrentMonth = monthCourse.is_current_month === true;
  const isFutureMonth = monthCourse.is_future_month === true;
  const todayIdx = isCurrentMonth ? monthCourse.today_index : null;
  const avgMonths = monthCourse.avg_months || state.monthCourseAvg || 6;
  const avgIncomeData = monthCourse.avg_income || monthCourse.avg_income_6m || [];
  const avgExpenseData = monthCourse.avg_expense || monthCourse.avg_expense_6m || [];

  const titleEl = document.getElementById('month-course-title-text');
  if (titleEl) {
    if (isCurrentMonth) {
      titleEl.textContent = 'Monatsverlauf & Prognose (Aktueller Monat)';
    } else if (isFutureMonth) {
      titleEl.textContent = `Prognose (${monthCourse.month_name || ''})`;
    } else {
      titleEl.textContent = `Monatsverlauf (${monthCourse.month_name || ''})`;
    }
  }

  const subtitleEl = document.getElementById('month-course-subtitle');
  if (subtitleEl) {
    if (isCurrentMonth) {
      subtitleEl.innerHTML = `Realer Verlauf bis <b id="monatsverlauf-today-badge" class="text-slate-700">${monthCourse.today_day}. ${monthCourse.month_name || ''}</b>, danach Prognose`;
    } else if (isFutureMonth) {
      subtitleEl.innerHTML = `Vollständige Prognose für <b class="text-slate-700">${monthCourse.month_name || ''}</b> (wiederkehrende Buchungen & Tilgungen)`;
    } else {
      subtitleEl.innerHTML = `Vollständiger Monatsverlauf für <b class="text-slate-700">${monthCourse.month_name || ''}</b> im Vergleich zum Durchschnitt`;
    }
  }

  const legendIncEl = document.getElementById('legend-avg-income');
  if (legendIncEl) legendIncEl.textContent = `Ø Einnahmen (${avgMonths}M)`;
  const legendExpEl = document.getElementById('legend-avg-expense');
  if (legendExpEl) legendExpEl.textContent = `Ø Ausgaben (${avgMonths}M)`;

  const avgSelectEl = document.getElementById('month-course-avg-select');
  if (avgSelectEl && avgSelectEl.value !== String(avgMonths)) {
    avgSelectEl.value = String(avgMonths);
  }

  state.charts.monthCourse = new Chart(ctx, {
    type: 'line',
    data: {
      labels: monthCourse.labels,
      datasets: [
        {
          label: isFutureMonth ? 'Prognostizierte Einnahmen' : 'Einnahmen',
          data: monthCourse.income,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.08)',
          borderDash: isFutureMonth ? [6, 4] : undefined,
          fill: true,
          tension: 0.25,
          pointRadius: (ctx) => (isCurrentMonth && ctx.dataIndex === todayIdx) ? 5 : (ctx.dataIndex % 3 === 0 ? 2 : 0),
          pointHoverRadius: 6,
          pointBackgroundColor: (ctx) => (isCurrentMonth && ctx.dataIndex === todayIdx) ? '#059669' : '#10b981',
          segment: {
            borderDash: ctx => {
              if (isFutureMonth) return [6, 4];
              if (isCurrentMonth && todayIdx !== null && ctx.p0DataIndex >= todayIdx) return [6, 4];
              return undefined;
            }
          }
        },
        {
          label: `Ø Einnahmen (${avgMonths} Monate)`,
          data: avgIncomeData,
          borderColor: '#047857',
          backgroundColor: 'transparent',
          borderWidth: 1.5,
          borderDash: [2, 3],
          fill: false,
          tension: 0.25,
          pointRadius: 0,
          pointHoverRadius: 3,
          pointBackgroundColor: '#047857'
        },
        {
          label: isFutureMonth ? 'Prognostizierte Ausgaben' : 'Ausgaben',
          data: monthCourse.expense,
          borderColor: '#f43f5e',
          backgroundColor: 'rgba(244, 63, 94, 0.08)',
          borderDash: isFutureMonth ? [6, 4] : undefined,
          fill: true,
          tension: 0.25,
          pointRadius: (ctx) => (isCurrentMonth && ctx.dataIndex === todayIdx) ? 5 : (ctx.dataIndex % 3 === 0 ? 2 : 0),
          pointHoverRadius: 6,
          pointBackgroundColor: (ctx) => (isCurrentMonth && ctx.dataIndex === todayIdx) ? '#e11d48' : '#f43f5e',
          segment: {
            borderDash: ctx => {
              if (isFutureMonth) return [6, 4];
              if (isCurrentMonth && todayIdx !== null && ctx.p0DataIndex >= todayIdx) return [6, 4];
              return undefined;
            }
          }
        },
        {
          label: `Ø Ausgaben (${avgMonths} Monate)`,
          data: avgExpenseData,
          borderColor: '#be123c',
          backgroundColor: 'transparent',
          borderWidth: 1.5,
          borderDash: [2, 3],
          fill: false,
          tension: 0.25,
          pointRadius: 0,
          pointHoverRadius: 3,
          pointBackgroundColor: '#be123c'
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: {
          position: 'top',
          labels: { boxWidth: 12, font: { size: 11 } }
        },
        tooltip: {
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return '';
              const label = items[0].label;
              if (isCurrentMonth) {
                if (idx === todayIdx) return `${label} (Heute - Stand jetzt)`;
                if (todayIdx !== null && idx > todayIdx) return `${label} (Prognose)`;
                return `${label} (Realer Verlauf)`;
              }
              if (isFutureMonth) {
                return `${label} (Prognose)`;
              }
              return `${label} (Realer Verlauf)`;
            },
            label: (ctx) => `${ctx.dataset.label}: ${formatCurrency(ctx.raw)}`
          }
        }
      },
      scales: {
        y: {
          ticks: {
            callback: (v) => `${v} €`,
            font: { size: 10 }
          },
          grid: { color: '#f1f5f9' }
        },
        x: {
          grid: {
            color: (ctx) => (isCurrentMonth && ctx.index === todayIdx) ? 'rgba(99, 102, 241, 0.4)' : '#f8fafc',
            lineWidth: (ctx) => (isCurrentMonth && ctx.index === todayIdx) ? 2 : 1
          },
          ticks: { font: { size: 10 }, maxRotation: 0 }
        }
      },
      onClick: (evt, elements, chart) => {
        const points = chart.getElementsAtEventForMode(evt, 'index', { intersect: false }, true);
        if (points.length > 0) {
          const idx = points[0].index;
          const dateStr = monthCourse.full_dates ? monthCourse.full_dates[idx] : null;
          if (dateStr && dateStr.length === 10) {
            openDayDetailsModal(dateStr);
          }
        }
      },
      onHover: (evt, elements) => {
        const target = evt.native ? evt.native.target : evt.target;
        if (target) {
          target.style.cursor = elements && elements.length > 0 ? 'pointer' : 'default';
        }
      }
    }
  });
}

async function changeMonthCourseAvg(months) {
  state.monthCourseAvg = parseInt(months, 10) || 6;
  const params = new URLSearchParams();
  if (state.filters.account_id) params.append('account_id', state.filters.account_id);
  if (state.filters.start_date) params.append('start_date', state.filters.start_date);
  if (state.filters.end_date) params.append('end_date', state.filters.end_date);
  params.append('avg_months', state.monthCourseAvg);

  try {
    const res = await fetch(`/api/stats/month-course?${params}`);
    if (res.ok) {
      const data = await res.json();
      renderMonthCourseChart(data);
    }
  } catch (err) {
    console.error('Fehler beim Aktualisieren des Monatsverlaufs:', err);
  }
}

async function openDayDetailsModal(dateStr) {
  const modal = document.getElementById('modal-day-details');
  if (!modal) return;

  const titleEl = document.getElementById('day-details-title');
  const subtitleEl = document.getElementById('day-details-subtitle');
  const contentEl = document.getElementById('day-details-content');
  const totalEl = document.getElementById('day-details-total');

  openModal('modal-day-details');

  if (contentEl) {
    contentEl.innerHTML = `
      <div class="flex items-center justify-center py-10 text-slate-400">
        <i data-lucide="loader-2" class="w-6 h-6 animate-spin mr-2"></i>
        <span>Lade Tagesdetails...</span>
      </div>
    `;
    refreshIcons();
  }

  try {
    const accId = state.filters.account_id || '';
    const res = await fetch(`/api/stats/day-details?date=${dateStr}&account_id=${accId}`);
    if (!res.ok) throw new Error('Fehler beim Laden der Tagesdetails');
    const data = await res.json();

    if (titleEl) titleEl.textContent = `Buchungen am ${data.formatted_date || dateStr}`;
    if (subtitleEl) subtitleEl.textContent = `${data.total_items} Position(en)`;
    if (totalEl) {
      totalEl.textContent = formatCurrency(data.total_day_net);
      totalEl.className = `font-bold text-sm ${data.total_day_net >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
    }

    if (!data.categories || data.categories.length === 0) {
      if (contentEl) {
        contentEl.innerHTML = `
          <div class="text-center py-8 text-slate-400">
            <i data-lucide="calendar-off" class="w-10 h-10 mx-auto mb-2 opacity-50 text-slate-300"></i>
            <p class="font-medium text-sm text-slate-600">Keine Buchungen oder Prognosen</p>
            <p class="text-xs text-slate-400 mt-1">Für diesen Tag liegen keine Ist-Buchungen, Tilgungen oder Prognosen vor.</p>
          </div>
        `;
        refreshIcons();
      }
      return;
    }

    const html = data.categories.map(cat => {
      const subtotalClass = cat.subtotal >= 0 ? 'text-emerald-600' : 'text-rose-600';
      const itemsHtml = cat.items.map(item => {
        const isPos = item.amount >= 0;
        const amtClass = isPos ? 'text-emerald-600 font-bold' : 'text-slate-800 font-bold';
        
        let typeBadge = '';
        if (item.type === 'real') {
          typeBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 flex-shrink-0">Ist</span>`;
        } else if (item.type === 'forecast') {
          typeBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 flex-shrink-0">Prognose</span>`;
        } else if (item.type === 'amortization') {
          typeBadge = `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 flex-shrink-0">Tilgung</span>`;
        }

        return `
          <div class="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 hover:bg-slate-100/80 transition-colors border border-slate-100">
            <div class="flex items-center gap-2.5 truncate">
              ${typeBadge}
              <div class="truncate">
                <div class="font-semibold text-slate-800 text-xs truncate" title="${escapeHtml(item.title)}">
                  ${escapeHtml(item.title)}
                </div>
                ${item.subtitle || item.account_name ? `
                  <div class="text-[10px] text-slate-400 truncate">
                    ${escapeHtml(item.subtitle)}${item.subtitle && item.account_name ? ' • ' : ''}${escapeHtml(item.account_name)}
                  </div>
                ` : ''}
              </div>
            </div>
            <div class="text-right flex-shrink-0 pl-2">
              <span class="text-xs ${amtClass}">${formatCurrency(item.amount)}</span>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
          <div class="px-3.5 py-2.5 bg-slate-50/80 border-b border-slate-200/80 flex items-center justify-between">
            <div class="flex items-center gap-2 truncate">
              <span class="w-3 h-3 rounded-full flex-shrink-0" style="background-color: ${cat.category_color}"></span>
              <span class="font-bold text-xs text-slate-800 truncate">${escapeHtml(cat.display_name)}</span>
            </div>
            <span class="text-xs font-extrabold ${subtotalClass} flex-shrink-0 pl-2">${formatCurrency(cat.subtotal)}</span>
          </div>
          <div class="p-2 space-y-1.5">
            ${itemsHtml}
          </div>
        </div>
      `;
    }).join('');

    if (contentEl) {
      contentEl.innerHTML = html;
      refreshIcons();
    }
  } catch (err) {
    console.error('Fehler beim Laden der Tagesdetails:', err);
    if (contentEl) {
      contentEl.innerHTML = `
        <div class="text-center py-6 text-rose-500 text-xs">
          Fehler beim Laden der Tagesdetails. Bitte versuche es erneut.
        </div>
      `;
    }
  }
}

async function openTxDrilldownModal(options = {}) {
  const modal = document.getElementById('modal-tx-drilldown');
  if (!modal) return;

  const titleEl = document.getElementById('tx-drilldown-title');
  const subtitleEl = document.getElementById('tx-drilldown-subtitle');
  const contentEl = document.getElementById('tx-drilldown-content');
  const totalEl = document.getElementById('tx-drilldown-total');
  const countEl = document.getElementById('tx-drilldown-count');
  const iconWrapEl = document.getElementById('tx-drilldown-icon-wrap');

  const {
    title = 'Buchungen',
    subtitle = '',
    color = '#6366f1',
    icon = 'receipt',
    params = {}
  } = options;

  if (titleEl) titleEl.textContent = title;
  if (subtitleEl) subtitleEl.textContent = subtitle || 'Buchungsübersicht';
  if (countEl) countEl.textContent = '...';
  if (totalEl) totalEl.textContent = '...';

  if (iconWrapEl) {
    iconWrapEl.style.backgroundColor = `${color}20`;
    iconWrapEl.style.color = color;
    iconWrapEl.innerHTML = `<i data-lucide="${icon || 'receipt'}" class="w-4 h-4"></i>`;
  }

  openModal('modal-tx-drilldown');

  if (contentEl) {
    contentEl.innerHTML = `
      <div class="flex items-center justify-center py-10 text-slate-400">
        <i data-lucide="loader-2" class="w-6 h-6 animate-spin mr-2"></i>
        <span>Lade Buchungen...</span>
      </div>
    `;
    refreshIcons();
  }

  try {
    const q = new URLSearchParams();
    q.append('limit', '500');
    q.append('sort_by', 'date');
    q.append('sort_dir', 'desc');

    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        q.append(k, String(v));
      }
    }

    const res = await fetch(`/api/transactions?${q.toString()}`);
    if (!res.ok) throw new Error('Fehler beim Laden der Buchungen');
    const data = await res.json();

    const txs = data.transactions || [];
    const totalCount = data.total !== undefined ? data.total : txs.length;
    const totalSum = data.filtered_sum !== undefined ? data.filtered_sum : txs.reduce((sum, t) => sum + (t.amount || 0), 0);

    if (countEl) countEl.textContent = totalCount;
    if (totalEl) {
      totalEl.textContent = formatCurrency(totalSum);
      totalEl.className = `font-bold text-sm ${totalSum >= 0 ? 'text-emerald-600' : 'text-slate-800'}`;
    }

    if (txs.length === 0) {
      if (contentEl) {
        contentEl.innerHTML = `
          <div class="text-center py-8 text-slate-400">
            <i data-lucide="inbox" class="w-10 h-10 mx-auto mb-2 opacity-50 text-slate-300"></i>
            <p class="font-medium text-sm text-slate-600">Keine Buchungen gefunden</p>
            <p class="text-xs text-slate-400 mt-1">Für diesen Filter und Zeitraum liegen keine Buchungen vor.</p>
          </div>
        `;
        refreshIcons();
      }
      return;
    }

    const html = txs.map(tx => {
      const isPos = tx.amount >= 0;
      const amtClass = isPos ? 'text-emerald-600 font-bold' : 'text-slate-800 font-bold';
      const catColor = tx.category_color || '#94a3b8';
      const catIcon = tx.category_icon || 'tag';
      const catName = tx.parent_name ? `${tx.parent_name} › ${tx.category_name}` : (tx.category_name || 'Ohne Kategorie');
      const accountName = tx.account_name || '';

      const labelsHtml = (tx.labels || []).map(l => `
        <span class="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium" style="background-color: ${l.color || '#6366f1'}20; color: ${l.color || '#6366f1'}">
          ${escapeHtml(l.name)}
        </span>
      `).join(' ');

      return `
        <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100/90 transition-colors border border-slate-100 group">
          <div class="flex items-center gap-2.5 truncate min-w-0 pr-2">
            <div class="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0" style="background-color: ${catColor}20; color: ${catColor}">
              <i data-lucide="${catIcon}" class="w-3.5 h-3.5"></i>
            </div>
            <div class="truncate">
              <div class="flex items-center gap-2">
                <span class="font-semibold text-slate-800 text-xs truncate" title="${escapeHtml(tx.payee || tx.purpose || 'Buchung')}">
                  ${escapeHtml(tx.payee || tx.purpose || 'Buchung')}
                </span>
                <span class="text-[10px] text-slate-400 flex-shrink-0">${formatDate(tx.date)}</span>
              </div>
              <div class="text-[10px] text-slate-400 truncate flex items-center gap-1.5 mt-0.5">
                <span>${escapeHtml(catName)}</span>
                ${accountName ? `<span>•</span><span>${escapeHtml(accountName)}</span>` : ''}
                ${labelsHtml ? `<span>•</span>${labelsHtml}` : ''}
              </div>
            </div>
          </div>
          <div class="flex items-center gap-2 flex-shrink-0">
            <span class="text-xs ${amtClass}">${formatCurrency(tx.amount)}</span>
            <button onclick="editTransaction(${tx.id})" title="Buchung bearbeiten" class="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-brand-600 rounded transition-all">
              <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>
      `;
    }).join('');

    if (contentEl) {
      contentEl.innerHTML = html;
      refreshIcons();
    }
  } catch (err) {
    console.error('Fehler beim Laden des Buchungs-Drilldowns:', err);
    if (contentEl) {
      contentEl.innerHTML = `
        <div class="text-center py-6 text-rose-500 text-xs">
          Fehler beim Laden der Buchungen. Bitte versuche es erneut.
        </div>
      `;
    }
  }
}

function drilldownDashboardCategory(catItem) {
  if (!catItem) return;
  const params = {
    is_transfer: '0',
    category_type: 'expense'
  };
  if (state.filters.account_id) params.account_id = state.filters.account_id;
  if (state.filters.start_date) params.start_date = state.filters.start_date;
  if (state.filters.end_date) params.end_date = state.filters.end_date;

  if (catItem.parentId) {
    params.category_id = catItem.parentId;
  } else if (catItem.id !== undefined && catItem.id !== null) {
    params.category_id_exact = String(catItem.id);
  } else {
    // Uncategorized
    params.category_id_exact = 'none';
  }

  const dateSub = (state.filters.start_date && state.filters.end_date)
    ? `${formatDate(state.filters.start_date)} - ${formatDate(state.filters.end_date)}`
    : 'Aktueller Zeitraum';

  openTxDrilldownModal({
    title: catItem.name || 'Ausgaben',
    subtitle: `Ausgaben (${dateSub})`,
    color: catItem.color || '#94a3b8',
    icon: catItem.icon || 'tag',
    params
  });
}

function drilldownDashboardCategoryByIndex(idx) {
  if (state.lastTopCats && state.lastTopCats[idx]) {
    drilldownDashboardCategory(state.lastTopCats[idx]);
  }
}

function drilldownDashboardLabel(lblItem) {
  if (!lblItem) return;
  const params = {
    label_id: lblItem.id,
    is_transfer: '0',
    category_type: 'expense'
  };
  if (state.filters.account_id) params.account_id = state.filters.account_id;
  if (state.filters.start_date) params.start_date = state.filters.start_date;
  if (state.filters.end_date) params.end_date = state.filters.end_date;

  const dateSub = (state.filters.start_date && state.filters.end_date)
    ? `${formatDate(state.filters.start_date)} - ${formatDate(state.filters.end_date)}`
    : 'Aktueller Zeitraum';

  openTxDrilldownModal({
    title: `Label: ${lblItem.name}`,
    subtitle: `Ausgaben (${dateSub})`,
    color: lblItem.color || '#6366f1',
    icon: 'tag',
    params
  });
}

function drilldownDashboardLabelByIndex(idx) {
  if (state.lastActiveLabels && state.lastActiveLabels[idx]) {
    drilldownDashboardLabel(state.lastActiveLabels[idx]);
  }
}

function drilldownStatsCategory(catId, catName, catColor) {
  const params = {
    is_transfer: '0',
    category_type: 'expense'
  };
  if (state.filters.account_id) params.account_id = state.filters.account_id;
  if (state.filters.start_date) params.start_date = state.filters.start_date;
  if (state.filters.end_date) params.end_date = state.filters.end_date;

  if (catId === null || catId === undefined || catId === 'null' || catId === 'none') {
    params.category_id_exact = 'none';
  } else {
    // In stats view, categories can be parent or specific category
    params.category_id = catId;
  }

  const dateSub = (state.filters.start_date && state.filters.end_date)
    ? `${formatDate(state.filters.start_date)} - ${formatDate(state.filters.end_date)}`
    : 'Aktueller Zeitraum';

  openTxDrilldownModal({
    title: catName || 'Kategorie',
    subtitle: `Ausgaben (${dateSub})`,
    color: catColor || '#94a3b8',
    icon: 'pie-chart',
    params
  });
}

function drilldownStatsLabel(lblId, lblName, lblColor) {
  const params = {
    label_id: lblId,
    is_transfer: '0',
    category_type: 'expense'
  };
  if (state.filters.account_id) params.account_id = state.filters.account_id;
  if (state.filters.start_date) params.start_date = state.filters.start_date;
  if (state.filters.end_date) params.end_date = state.filters.end_date;

  const dateSub = (state.filters.start_date && state.filters.end_date)
    ? `${formatDate(state.filters.start_date)} - ${formatDate(state.filters.end_date)}`
    : 'Aktueller Zeitraum';

  openTxDrilldownModal({
    title: `Label: ${lblName}`,
    subtitle: `Ausgaben (${dateSub})`,
    color: lblColor || '#6366f1',
    icon: 'tag',
    params
  });
}

function drilldownCashflowCell(catId, subId, monthStr, isDirect) {
  const isIncome = state.categoryCashflow.type === 'income';
  const params = {
    is_transfer: '0',
    category_type: isIncome ? 'income' : 'expense'
  };
  if (state.filters.account_id) params.account_id = state.filters.account_id;

  // Month bounds: YYYY-MM -> start_date and end_date
  if (monthStr && /^\d{4}-\d{2}$/.test(monthStr)) {
    const [yStr, mStr] = monthStr.split('-');
    const year = parseInt(yStr, 10);
    const month = parseInt(mStr, 10);
    const lastDay = new Date(year, month, 0).getDate();
    params.start_date = `${monthStr}-01`;
    params.end_date = `${monthStr}-${String(lastDay).padStart(2, '0')}`;
  }

  // Find category / subcategory display info
  let displayName = 'Buchungen';
  let catColor = '#6366f1';
  let catIcon = isIncome ? 'trending-up' : 'trending-down';

  const cfData = state.categoryCashflow.data;
  const parentCat = cfData?.categories?.find(c => String(c.id) === String(catId));

  const isUncategorized = catId === 0 || catId === '0' || catId === 'none' || catId === null || catId === undefined || catId === 'null';

  if (isUncategorized) {
    params.category_id_exact = 'none';
    displayName = 'Ohne Kategorie';
    catColor = '#94a3b8';
    catIcon = 'help-circle';
  } else if (isDirect) {
    params.category_id_exact = String(catId);
    displayName = `${parentCat?.name || 'Kategorie'} (Direkt)`;
    catColor = parentCat?.color || '#6366f1';
  } else if (subId && subId !== 'null' && subId !== 'undefined') {
    params.category_id_exact = String(subId);
    const subObj = parentCat?.subcategories?.find(s => String(s.id) === String(subId));
    displayName = parentCat ? `${parentCat.name} › ${subObj?.name || 'Unterkategorie'}` : (subObj?.name || 'Unterkategorie');
    catColor = subObj?.color || parentCat?.color || '#6366f1';
  } else {
    // Whole category (includes subcategories)
    params.category_id = String(catId);
    displayName = parentCat?.name || 'Kategorie';
    catColor = parentCat?.color || '#6366f1';
  }

  const monthFormatted = monthStr || '';

  openTxDrilldownModal({
    title: displayName,
    subtitle: `${isIncome ? 'Einnahmen' : 'Ausgaben'} (${monthFormatted})`,
    color: catColor,
    icon: catIcon,
    params
  });
}

window.drilldownDashboardCategory = drilldownDashboardCategory;
window.drilldownDashboardCategoryByIndex = drilldownDashboardCategoryByIndex;
window.drilldownDashboardLabel = drilldownDashboardLabel;
window.drilldownDashboardLabelByIndex = drilldownDashboardLabelByIndex;
window.drilldownStatsCategory = drilldownStatsCategory;
window.drilldownStatsLabel = drilldownStatsLabel;
window.drilldownCashflowCell = drilldownCashflowCell;

function renderNetWorthTrendChart(data) {
  const canvas = document.getElementById('chart-net-worth-trend');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (state.charts.netWorthTrend) {
    state.charts.netWorthTrend.destroy();
    state.charts.netWorthTrend = null;
  }

  const badgeEl = document.getElementById('nw-resolution-badge');
  const startEl = document.getElementById('nw-start-balance');
  const endEl = document.getElementById('nw-end-balance');
  const deltaEl = document.getElementById('nw-delta');
  const deltaPctEl = document.getElementById('nw-delta-pct');
  const minEl = document.getElementById('nw-min-balance');
  const maxEl = document.getElementById('nw-max-balance');

  if (!data || !data.balances || data.balances.length === 0) {
    if (badgeEl) badgeEl.textContent = 'Keine Daten';
    if (startEl) startEl.textContent = '0,00 €';
    if (endEl) endEl.textContent = '0,00 €';
    if (deltaEl) {
      deltaEl.textContent = '+0,00 €';
      deltaEl.className = 'text-sm md:text-base font-bold text-slate-600';
    }
    if (deltaPctEl) {
      deltaPctEl.textContent = '(+0,0 %)';
      deltaPctEl.className = 'text-[11px] font-semibold text-slate-400';
    }
    if (minEl) minEl.textContent = '0,00 €';
    if (maxEl) maxEl.textContent = '0,00 €';
    return;
  }

  if (badgeEl) {
    badgeEl.textContent = data.is_daily ? 'Täglich' : 'Monatlich';
  }
  if (startEl) startEl.textContent = formatCurrency(data.start_balance);
  if (endEl) endEl.textContent = formatCurrency(data.end_balance);

  const isPositive = (data.delta || 0) >= 0;
  if (deltaEl) {
    deltaEl.textContent = `${isPositive ? '+' : ''}${formatCurrency(data.delta)}`;
    deltaEl.className = `text-sm md:text-base font-bold ${isPositive ? 'text-emerald-600' : 'text-rose-600'}`;
  }
  if (deltaPctEl) {
    const pctVal = typeof data.delta_pct === 'number' ? data.delta_pct : 0;
    deltaPctEl.textContent = `(${pctVal >= 0 ? '+' : ''}${pctVal.toFixed(1)} %)`;
    deltaPctEl.className = `text-[11px] font-semibold ${isPositive ? 'text-emerald-600' : 'text-rose-600'}`;
  }
  if (minEl) minEl.textContent = formatCurrency(data.min_balance);
  if (maxEl) maxEl.textContent = formatCurrency(data.max_balance);

  const gradient = ctx.createLinearGradient(0, 0, 0, 260);
  gradient.addColorStop(0, 'rgba(99, 102, 241, 0.22)');
  gradient.addColorStop(1, 'rgba(99, 102, 241, 0.00)');

  const pointCount = data.balances.length;
  const todayIdx = typeof data.today_index === 'number' ? data.today_index : null;
  const isFutureOnly = todayIdx === null && data.dates && data.dates.length > 0 && (data.dates[0] > (new Date().toISOString().slice(0, 10)));

  const pointRadius = (ctx) => {
    if (todayIdx !== null && ctx.dataIndex === todayIdx) return 5;
    return pointCount > 60 ? 0 : (pointCount > 30 ? 1.5 : 3);
  };

  const pointBackgroundColor = (ctx) => {
    if (todayIdx !== null && ctx.dataIndex === todayIdx) return '#4338ca';
    if (todayIdx !== null && ctx.dataIndex > todayIdx) return '#818cf8';
    return '#4f46e5';
  };

  state.charts.netWorthTrend = new Chart(ctx, {
    type: 'line',
    data: {
      labels: data.labels,
      datasets: [
        {
          label: 'Gesamtvermögen',
          data: data.balances,
          borderColor: '#6366f1',
          borderWidth: 2.5,
          backgroundColor: gradient,
          fill: true,
          tension: 0.25,
          pointRadius: pointRadius,
          pointHoverRadius: 5,
          pointBackgroundColor: pointBackgroundColor,
          pointBorderColor: '#ffffff',
          pointBorderWidth: 1.5,
          segment: {
            borderDash: (ctx) => {
              if (isFutureOnly) return [6, 4];
              if (todayIdx !== null && ctx.p0DataIndex >= todayIdx) return [6, 4];
              return undefined;
            }
          }
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: {
          display: false
        },
        tooltip: {
          backgroundColor: 'rgba(15, 23, 42, 0.9)',
          padding: 10,
          titleFont: { size: 12, weight: '600' },
          bodyFont: { size: 12 },
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return '';
              let formatted = items[0].label;
              const dateStr = data.dates && data.dates[idx];
              if (dateStr) {
                if (dateStr.length === 10) {
                  const parts = dateStr.split('-');
                  formatted = `${parts[2]}.${parts[1]}.${parts[0]}`;
                } else if (dateStr.length === 7) {
                  const parts = dateStr.split('-');
                  const months = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
                  const mIdx = parseInt(parts[1], 10) - 1;
                  formatted = `${months[mIdx] || parts[1]} ${parts[0]}`;
                }
              }
              const isFuture = isFutureOnly || (todayIdx !== null && idx > todayIdx);
              const isToday = todayIdx !== null && idx === todayIdx;
              if (isToday) {
                return `${formatted} (Heute)`;
              } else if (isFuture) {
                return `${formatted} (Prognose)`;
              }
              return formatted;
            },
            label: (ctx) => {
              const idx = ctx.dataIndex;
              const isFuture = isFutureOnly || (todayIdx !== null && idx > todayIdx);
              return `Vermögen${isFuture ? ' (Prognose)' : ''}: ${formatCurrency(ctx.raw)}`;
            }
          }
        }
      },
      scales: {
        y: {
          ticks: {
            callback: (v) => `${v.toLocaleString('de-DE')} €`,
            font: { size: 10 }
          },
          grid: { color: '#f1f5f9' }
        },
        x: {
          ticks: {
            font: { size: 10 },
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 12
          },
          grid: { color: '#f8fafc' }
        }
      }
    }
  });
}

// ============================================================================
// TRANSACTIONS VIEW
// ============================================================================
let searchDebounceTimer = null;
function debounceTxSearch() {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    state.filters.search = document.getElementById('tx-search-input').value;
    state.filters.amount = document.getElementById('tx-search-amount').value;
    state.filters.amount_mode = document.getElementById('tx-search-amount-mode').value;
    loadTransactions(1);
  }, 350);
}

function onAmountModeChanged() {
  const modeEl = document.getElementById('tx-search-amount-mode');
  const amtEl = document.getElementById('tx-search-amount');
  const searchEl = document.getElementById('tx-search-input');

  if (searchEl) state.filters.search = searchEl.value;
  if (amtEl) state.filters.amount = amtEl.value;
  if (modeEl) state.filters.amount_mode = modeEl.value;

  loadTransactions(1);
}

function toggleTxSort(field) {
  if (state.filters.sort_by !== field) {
    state.filters.sort_by = field;
    state.filters.sort_dir = 'desc';
  } else if (state.filters.sort_dir === 'desc') {
    state.filters.sort_dir = 'asc';
  } else {
    state.filters.sort_by = '';
    state.filters.sort_dir = '';
  }

  updateSortHeaderIcons();
  loadTransactions(1);
}

function updateSortHeaderIcons() {
  const fields = ['date', 'account', 'payee', 'category', 'labels', 'amount'];
  fields.forEach(f => {
    const iconId = `sort-icon-${f}`;
    const iconEl = document.getElementById(iconId);
    if (!iconEl) return;

    let iconName = 'arrow-up-down';
    let iconClass = 'w-3.5 h-3.5 text-slate-400';

    if (state.filters.sort_by === f) {
      if (state.filters.sort_dir === 'desc') {
        iconName = 'arrow-down';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      } else if (state.filters.sort_dir === 'asc') {
        iconName = 'arrow-up';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      }
    }

    const i = document.createElement('i');
    i.id = iconId;
    i.setAttribute('data-lucide', iconName);
    i.className = iconClass;
    iconEl.replaceWith(i);
  });
  refreshIcons();
}

async function loadTransactions(page = 1, scrollToTop = false) {
  state.filters.page = page;
  const params = new URLSearchParams({
    page: state.filters.page,
    limit: state.filters.limit
  });

  if (state.filters.account_id) params.append('account_id', state.filters.account_id);
  if (state.filters.start_date) params.append('start_date', state.filters.start_date);
  if (state.filters.end_date) params.append('end_date', state.filters.end_date);
  if (state.filters.search) params.append('search', state.filters.search);
  if (state.filters.amount) {
    params.append('amount', state.filters.amount);
    params.append('amount_mode', state.filters.amount_mode);
  }

  if (state.filters.category_ids && state.filters.category_ids.length > 0) {
    params.append('category_ids', state.filters.category_ids.join(','));
  }

  if (state.filters.label_ids && state.filters.label_ids.length > 0) {
    params.append('label_ids', state.filters.label_ids.join(','));
  }

  if (state.filters.ids && state.filters.ids.length > 0) {
    params.append('ids', state.filters.ids.join(','));
  }

  if (state.filters.sort_by) params.append('sort_by', state.filters.sort_by);
  if (state.filters.sort_dir) params.append('sort_dir', state.filters.sort_dir);

  try {
    const res = await fetch(`/api/transactions?${params}`).then(r => r.json());
    state.currentTransactions = res.transactions;
    renderTransactionsTable(res.transactions);
    renderMobileTransactionsList(res.transactions);
    renderPagination(res.page, res.pages, res.total);
    updateTxSelectionUI();
    updateSortHeaderIcons();

    const countEl = document.getElementById('filtered-count-badge');
    const sumEl = document.getElementById('filtered-sum-badge');
    if (countEl) countEl.textContent = `${res.total} Buchung${res.total === 1 ? '' : 'en'}`;
    if (sumEl) {
      sumEl.textContent = formatCurrency(res.filtered_sum);
      sumEl.className = `font-extrabold text-base ${res.filtered_sum >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
    }

    refreshIcons();

    if (scrollToTop) {
      focusFirstTxRow();
    }
  } catch (err) {
    console.error('Fehler beim Laden der Transaktionen:', err);
  }
}

function renderSavedFiltersSelect() {
  const container = document.getElementById('saved-searches-list');
  const countBadge = document.getElementById('saved-searches-count-badge');
  const starBtn = document.getElementById('btn-saved-searches-star');
  const clearBtn = document.getElementById('btn-clear-active-saved-search');

  const count = state.savedFilters ? state.savedFilters.length : 0;
  if (countBadge) countBadge.textContent = count;

  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !state.activeSavedFilterId);
  }

  // Update star button styling when an active saved filter is selected
  if (starBtn) {
    if (state.activeSavedFilterId) {
      starBtn.classList.remove('text-slate-400');
      starBtn.classList.add('text-amber-500', 'bg-amber-50', 'border-amber-200');
      starBtn.setAttribute('title', 'Aktive gespeicherte Suche ausgewählt');
    } else {
      starBtn.classList.remove('text-amber-500', 'bg-amber-50', 'border-amber-200');
      starBtn.classList.add('text-slate-400');
      starBtn.setAttribute('title', 'Gespeicherte Suchen & Favoriten');
    }
  }

  if (!container) return;

  if (!state.savedFilters || state.savedFilters.length === 0) {
    container.innerHTML = `
      <div class="text-center py-4 px-2 text-slate-400 text-xs">
        <i data-lucide="bookmark" class="w-5 h-5 mx-auto mb-1 opacity-50"></i>
        Keine gespeicherten Suchen vorhanden.
      </div>
    `;
    refreshIcons();
    return;
  }

  container.innerHTML = state.savedFilters.map(f => {
    const isActive = state.activeSavedFilterId === f.id;
    return `
      <div class="group flex items-center justify-between gap-2 p-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
        isActive 
          ? 'bg-amber-50 text-amber-900 border border-amber-200 font-semibold' 
          : 'text-slate-700 hover:bg-slate-50 border border-transparent'
      }" onclick="applySavedFilter(${f.id})">
        <div class="flex items-center gap-2 truncate flex-1 min-w-0">
          <i data-lucide="star" class="w-3.5 h-3.5 shrink-0 ${isActive ? 'text-amber-500 fill-amber-400' : 'text-slate-400 group-hover:text-amber-400'}"></i>
          <span class="truncate" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        </div>
        <button type="button" onclick="deleteSavedFilterById(${f.id}, event)" title="Löschen" class="p-1 rounded text-slate-300 hover:text-rose-600 hover:bg-rose-50 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function applySavedFilter(filterId) {
  const filter = state.savedFilters.find(f => f.id === filterId);
  if (!filter) return;

  state.activeSavedFilterId = filter.id;

  const accSel = document.getElementById('filter-account');
  if (accSel) {
    accSel.value = filter.account_id ? String(filter.account_id) : '';
    state.filters.account_id = accSel.value;
  }

  const periodSel = document.getElementById('filter-period');
  if (periodSel) {
    periodSel.value = filter.period || 'all';
    applyPeriodDates(periodSel.value);
    if (filter.period === 'custom') {
      state.filters.start_date = filter.start_date;
      state.filters.end_date = filter.end_date;
      document.getElementById('filter-start-date').value = filter.start_date || '';
      document.getElementById('filter-end-date').value = filter.end_date || '';
      document.getElementById('custom-date-container').classList.remove('hidden');
      document.getElementById('custom-date-container').classList.add('flex');
    } else {
      document.getElementById('custom-date-container').classList.remove('flex');
      document.getElementById('custom-date-container').classList.add('hidden');
    }
  }

  const searchInput = document.getElementById('tx-search-input');
  if (searchInput) {
    searchInput.value = filter.search || '';
    state.filters.search = filter.search || '';
  }
  const amtInput = document.getElementById('tx-search-amount');
  if (amtInput) {
    amtInput.value = filter.amount || '';
    state.filters.amount = filter.amount || '';
  }
  const modeInput = document.getElementById('tx-search-amount-mode');
  if (modeInput) {
    modeInput.value = filter.amount_mode || 'exact';
    state.filters.amount_mode = filter.amount_mode || 'exact';
  }

  state.filters.category_ids = (filter.category_ids || []).map(String);
  state.filters.label_ids = (filter.label_ids || []).map(Number);

  renderCategoryFilterCheckboxes();
  renderLabelFilterCheckboxes();
  renderActiveFilterChips();
  renderSavedFiltersSelect();
  closeSavedSearchesDropdown();

  loadTransactions(1);
}

function clearActiveSavedFilter() {
  state.activeSavedFilterId = null;
  renderSavedFiltersSelect();
}

async function deleteSavedFilterById(filterId, e) {
  if (e) e.stopPropagation();
  const filter = state.savedFilters.find(f => f.id === filterId);
  const name = filter ? filter.name : 'Suche';
  if (!confirm(`Gespeicherte Suche "${name}" wirklich löschen?`)) return;

  await fetch(`/api/filters/${filterId}`, { method: 'DELETE' });
  if (state.activeSavedFilterId === filterId) {
    state.activeSavedFilterId = null;
  }
  await loadMetadata();
  renderSavedFiltersSelect();
}

async function deleteActiveSavedFilter() {
  if (!state.activeSavedFilterId) return;
  await deleteSavedFilterById(state.activeSavedFilterId);
}

function openSaveFilterModal() {
  document.getElementById('filter-input-name').value = '';
  
  const periodVal = document.getElementById('filter-period').value;
  const periodText = document.getElementById('filter-period').selectedOptions[0]?.text || periodVal;
  const accVal = document.getElementById('filter-account').value;
  const accText = accVal ? (state.accounts.find(a => String(a.id) === String(accVal))?.name || 'Konto') : 'Alle Konten';
  
  const catNames = state.filters.category_ids.map(val => {
    if (val === 'none') return 'Ohne Kategorie';
    return state.categories.find(c => String(c.id) === val)?.name || val;
  });
  const lblNames = state.filters.label_ids.map(id => state.labels.find(l => l.id === id)?.name || id);

  let summaryHtml = `
    <div>- <b>Zeitraum:</b> ${escapeHtml(periodText)}</div>
    <div>- <b>Konto:</b> ${escapeHtml(accText)}</div>
    <div>- <b>Kategorien:</b> ${catNames.length > 0 ? escapeHtml(catNames.join(', ')) : 'Alle'}</div>
    <div>- <b>Labels:</b> ${lblNames.length > 0 ? escapeHtml(lblNames.join(', ')) : 'Alle'}</div>
  `;
  if (state.filters.search) {
    summaryHtml += `<div>- <b>Suche:</b> "${escapeHtml(state.filters.search)}"</div>`;
  }

  document.getElementById('save-filter-summary').innerHTML = summaryHtml;
  openModal('modal-save-filter');
}

async function saveCurrentFilterPreset(e) {
  e.preventDefault();
  const name = document.getElementById('filter-input-name').value.trim();
  if (!name) return;

  const periodVal = document.getElementById('filter-period').value;

  const payload = {
    name: name,
    period: periodVal,
    start_date: state.filters.start_date || '',
    end_date: state.filters.end_date || '',
    account_id: state.filters.account_id ? parseInt(state.filters.account_id) : null,
    category_ids: state.filters.category_ids,
    label_ids: state.filters.label_ids,
    search: state.filters.search || '',
    amount: state.filters.amount || null,
    amount_mode: state.filters.amount_mode || 'exact'
  };

  try {
    const res = await fetch('/api/filters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(r => r.json());

    closeModal('modal-save-filter');
    state.activeSavedFilterId = res.id;
    await loadMetadata();
    renderSavedFiltersSelect();
  } catch (err) {
    alert('Fehler beim Speichern des Filters: ' + err.message);
  }
}

function onSavedFilterSelected() {
  const sel = document.getElementById('select-saved-filter');
  if (sel && sel.value) {
    applySavedFilter(Number(sel.value));
  } else {
    clearActiveSavedFilter();
  }
}

function resetAllFilters() {
  state.activeSavedFilterId = null;

  document.getElementById('tx-search-input').value = '';
  state.filters.search = '';
  document.getElementById('tx-search-amount').value = '';
  state.filters.amount = '';
  document.getElementById('tx-search-amount-mode').value = 'exact';
  state.filters.amount_mode = 'exact';

  state.filters.category_ids = [];
  state.filters.label_ids = [];
  state.filters.ids = null;
  state.filters.sort_by = '';
  state.filters.sort_dir = '';

  renderCategoryFilterCheckboxes();
  renderLabelFilterCheckboxes();
  renderActiveFilterChips();
  renderSavedFiltersSelect();
  updateSortHeaderIcons();

  loadTransactions(1);
}

function renderTransactionsTable(transactions) {
  const tbody = document.getElementById('tx-desktop-tbody');
  if (!transactions || transactions.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-10 text-slate-400">Keine Buchungen gefunden.</td></tr>`;
    return;
  }

  // Group split transactions so split parts are nested under their split parent
  const seenParents = new Set();
  const htmlRows = [];

  for (const tx of transactions) {
    if (tx.split_parent_id) {
      if (!seenParents.has(tx.split_parent_id)) {
        seenParents.add(tx.split_parent_id);
        const splitOrigAmount = tx.split_original_amount !== null && tx.split_original_amount !== undefined ? tx.split_original_amount : tx.amount;
        const splitOrigDate = tx.split_original_date || tx.date;
        const splitOrigPayee = tx.split_original_payee || tx.payee || tx.payee_name || '—';
        const splitOrigPurpose = tx.split_original_purpose || tx.purpose || 'Aufgeteilte Buchung';
        const isOrigIncome = splitOrigAmount > 0;
        const origAmtClass = isOrigIncome ? 'text-slate-500' : 'text-slate-600';

        // Render parent summary / accordion header row
        htmlRows.push(`
          <tr class="bg-slate-50/80 border-t border-b border-dashed border-slate-300 text-slate-500 hover:bg-slate-100/80 transition-colors">
            <td class="py-2 px-4"></td>
            <td class="py-2 px-4 font-medium whitespace-nowrap text-xs text-slate-500">
              <div class="flex items-center gap-1.5">
                <button type="button" onclick="toggleSplitSubrows(${tx.split_parent_id}, this)" title="Teilbuchungen ein-/ausklappen" class="p-0.5 text-slate-400 hover:text-slate-700 rounded transition-colors" data-expanded="true">
                  <i data-lucide="chevron-down" class="w-4 h-4"></i>
                </button>
                <span>${formatDate(splitOrigDate)}</span>
              </div>
            </td>
            <td class="py-2 px-4 whitespace-nowrap text-xs">
              <span class="badge bg-slate-200/60 text-slate-600">${escapeHtml(tx.account_name)}</span>
            </td>
            <td class="py-2 px-4">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-semibold text-slate-700 text-xs">${escapeHtml(splitOrigPayee)}</span>
                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                  <i data-lucide="scissors" class="w-3 h-3 text-indigo-500"></i>
                  <span>Aufgeteilt (${tx.split_siblings_count || 'Teile'})</span>
                </span>
              </div>
              <div class="text-[11px] text-slate-400 italic truncate max-w-xs md:max-w-md">${escapeHtml(splitOrigPurpose)}</div>
            </td>
            <td class="py-2 px-4 text-xs italic text-slate-400 whitespace-nowrap">
              <span class="text-[11px] text-slate-400">—</span>
            </td>
            <td class="py-2 px-4 text-xs text-slate-400"></td>
            <td class="py-2 px-4 text-right font-medium whitespace-nowrap text-xs line-through ${origAmtClass}">
              ${formatCurrency(splitOrigAmount)}
            </td>
            <td class="py-2 px-4 text-center whitespace-nowrap">
              <button onclick="unsplitTransaction(${tx.split_parent_id})" title="Aufteilung rückgängig machen (Original wiederherstellen)" class="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors">
                <i data-lucide="undo-2" class="w-3 h-3 text-amber-600"></i>
                <span>Zusammenführen</span>
              </button>
            </td>
          </tr>
        `);
      }

      // Render child split transaction row indented
      const isIncome = tx.amount > 0;
      const isTrans = tx.is_transfer;
      const amtClass = isTrans ? 'amount-transfer' : (isIncome ? 'amount-positive' : 'amount-negative');

      let catBadge = '';
      if (tx.is_transfer) {
        catBadge = `<span class="badge bg-slate-100 text-slate-700 border border-slate-200 text-[11px] inline-flex items-center gap-1 cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie ändern">
          <i data-lucide="arrow-left-right" class="w-3 h-3 text-slate-400"></i>
          <span>Umbuchung</span>
          ${tx.transfer_account_name ? `<span class="text-indigo-600 font-semibold ml-0.5">➔ ${escapeHtml(tx.transfer_account_name)}</span>` : ''}
        </span>`;
      } else if (tx.category_name) {
        catBadge = `<span class="badge text-[11px] cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie ändern" style="background-color: ${tx.category_color}20; color: ${tx.category_color}">
             <span class="w-1.5 h-1.5 rounded-full mr-1.5" style="background-color: ${tx.category_color}"></span>
             ${tx.parent_name ? `<span class="text-slate-400 font-normal mr-1">${escapeHtml(tx.parent_name)} ></span>` : ''}
             ${escapeHtml(tx.category_name)}
           </span>`;
      } else {
        catBadge = `<span class="badge bg-slate-100 hover:bg-slate-200 text-slate-400 hover:text-slate-600 text-[11px] cursor-pointer transition-colors" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie zuweisen">Ohne Kategorie</span>`;
      }

      const labelBadges = (tx.labels || []).map(l => `
        <span class="badge cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickLabels(${tx.id}, this, event)" title="Labels bearbeiten" style="background-color: ${l.color}20; color: ${l.color}">
          ${escapeHtml(l.name)}
        </span>
      `).join(' ');

      const labelContainer = (tx.labels && tx.labels.length > 0)
        ? `<div class="flex flex-wrap gap-1 items-center">
             ${labelBadges}
             <button type="button" onclick="openTxQuickLabels(${tx.id}, this, event)" title="Label hinzufügen" class="text-slate-400 hover:text-brand-600 p-0.5 rounded hover:bg-slate-100 transition-colors">
               <i data-lucide="plus" class="w-3 h-3"></i>
             </button>
           </div>`
        : `<button type="button" onclick="openTxQuickLabels(${tx.id}, this, event)" class="badge bg-slate-50 hover:bg-slate-100 text-slate-400 hover:text-slate-600 border border-dashed border-slate-200 text-xs inline-flex items-center gap-1 cursor-pointer transition-colors" title="Label hinzufügen">
             <i data-lucide="plus" class="w-3 h-3"></i>
             <span>Label</span>
           </button>`;

      htmlRows.push(`
        <tr data-split-parent="${tx.split_parent_id}" class="bg-indigo-50/20 hover:bg-indigo-50/40 transition-colors border-l-4 border-indigo-400">
          <td class="py-2 px-4 pl-6"><input type="checkbox" class="tx-checkbox" value="${tx.id}" ${state.selectedTxIds && state.selectedTxIds.has(tx.id) ? 'checked' : ''} onchange="onTxCheckboxChange(this)"></td>
          <td class="py-2 px-4 font-medium text-slate-400 whitespace-nowrap text-xs">
            <span class="inline-flex items-center gap-1 text-slate-400">
              <i data-lucide="corner-down-right" class="w-3.5 h-3.5 text-indigo-400 ml-1"></i>
              <span class="text-slate-400 italic">Teilbuchung</span>
            </span>
          </td>
          <td class="py-2 px-4 whitespace-nowrap">
            <span class="badge bg-slate-100 text-slate-500 text-[11px]">${escapeHtml(tx.account_name)}</span>
          </td>
          <td class="py-2 px-4">
            ${(tx.purpose && tx.purpose.trim() && tx.purpose !== tx.split_original_purpose) ? `<div class="text-xs text-slate-500 font-normal truncate max-w-xs md:max-w-md">${escapeHtml(tx.purpose)}</div>` : ''}
            ${tx.notes ? `
              <div class="mt-1">
                <span onclick="openTxQuickNote(${tx.id}, this, event)" title="Notiz bearbeiten" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition-colors max-w-xs md:max-w-md truncate">
                  <i data-lucide="sticky-note" class="w-3 h-3 text-slate-500 flex-shrink-0"></i>
                  <span class="truncate">${escapeHtml(tx.notes)}</span>
                </span>
              </div>
            ` : ''}
          </td>
          <td class="py-2 px-4 whitespace-nowrap">${catBadge}</td>
          <td class="py-2 px-4">${labelContainer}</td>
          <td class="py-2 px-4 text-right font-bold whitespace-nowrap ${amtClass}">${formatCurrency(tx.amount)}</td>
          <td class="py-2 px-4 text-center whitespace-nowrap">
            <button onclick="openTxQuickNote(${tx.id}, this, event)" title="${tx.notes ? 'Notiz: ' + escapeHtml(tx.notes) : 'Notiz hinzufügen'}" class="p-1 ${tx.notes ? 'text-slate-600 hover:text-slate-800' : 'text-slate-400 hover:text-slate-600'} transition-colors"><i data-lucide="sticky-note" class="w-4 h-4"></i></button>
            <button onclick="splitTransaction(${tx.id})" title="Teilbuchung weiter aufteilen" class="p-1 text-slate-400 hover:text-indigo-600 transition-colors"><i data-lucide="scissors" class="w-4 h-4"></i></button>
            <button onclick="editTransaction(${tx.id})" title="Bearbeiten" class="p-1 text-slate-400 hover:text-brand-600 transition-colors"><i data-lucide="edit-3" class="w-4 h-4"></i></button>
            <button onclick="deleteTransaction(${tx.id})" title="Löschen" class="p-1 text-slate-400 hover:text-rose-600 transition-colors"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
          </td>
        </tr>
      `);
      continue;
    }

    // Normal non-split transaction row
    const isIncome = tx.amount > 0;
    const isTrans = tx.is_transfer;
    const amtClass = isTrans ? 'amount-transfer' : (isIncome ? 'amount-positive' : 'amount-negative');

    let catBadge = '';
    if (tx.is_transfer) {
      catBadge = `<span class="badge bg-slate-100 text-slate-700 border border-slate-200 text-[11px] inline-flex items-center gap-1 cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie ändern">
        <i data-lucide="arrow-left-right" class="w-3 h-3 text-slate-400"></i>
        <span>Umbuchung</span>
        ${tx.transfer_account_name ? `<span class="text-indigo-600 font-semibold ml-0.5">➔ ${escapeHtml(tx.transfer_account_name)}</span>` : ''}
      </span>`;
    } else if (tx.category_name) {
      catBadge = `<span class="badge text-[11px] cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie ändern" style="background-color: ${tx.category_color}20; color: ${tx.category_color}">
           <span class="w-1.5 h-1.5 rounded-full mr-1.5" style="background-color: ${tx.category_color}"></span>
           ${tx.parent_name ? `<span class="text-slate-400 font-normal mr-1">${escapeHtml(tx.parent_name)} ></span>` : ''}
           ${escapeHtml(tx.category_name)}
         </span>`;
    } else {
      catBadge = `<span class="badge bg-slate-100 hover:bg-slate-200 text-slate-400 hover:text-slate-600 text-[11px] cursor-pointer transition-colors" onclick="openTxQuickCategory(${tx.id}, this, event)" title="Kategorie zuweisen">Ohne Kategorie</span>`;
    }

    const labelBadges = (tx.labels || []).map(l => `
      <span class="badge cursor-pointer hover:opacity-80 transition-opacity" onclick="openTxQuickLabels(${tx.id}, this, event)" title="Labels bearbeiten" style="background-color: ${l.color}20; color: ${l.color}">
        ${escapeHtml(l.name)}
      </span>
    `).join(' ');

    const labelContainer = (tx.labels && tx.labels.length > 0)
      ? `<div class="flex flex-wrap gap-1 items-center">
           ${labelBadges}
           <button type="button" onclick="openTxQuickLabels(${tx.id}, this, event)" title="Label hinzufügen" class="text-slate-400 hover:text-brand-600 p-0.5 rounded hover:bg-slate-100 transition-colors">
             <i data-lucide="plus" class="w-3 h-3"></i>
           </button>
         </div>`
      : `<button type="button" onclick="openTxQuickLabels(${tx.id}, this, event)" class="badge bg-slate-50 hover:bg-slate-100 text-slate-400 hover:text-slate-600 border border-dashed border-slate-200 text-xs inline-flex items-center gap-1 cursor-pointer transition-colors" title="Label hinzufügen">
           <i data-lucide="plus" class="w-3 h-3"></i>
           <span>Label</span>
         </button>`;

    const amortBadge = tx.amortization_plan_id ? `
      <span class="badge bg-blue-50 text-blue-700 border border-blue-200 text-[11px] font-semibold inline-flex items-center gap-1 ml-1" title="Verknüpft mit Tilgungsplan ${escapeHtml(tx.amortization_plan_name)}">
        <i data-lucide="calculator" class="w-3 h-3 text-blue-600"></i>
        <span>Rate #${tx.amortization_installment_number} (${escapeHtml(tx.amortization_plan_name)})</span>
      </span>
    ` : '';

    const recurringBadge = tx.is_recurring 
      ? `<span title="Regelmäßige Buchung (${tx.recurrence_interval})" class="ml-1 inline-flex items-center text-indigo-500"><i data-lucide="repeat" class="w-3.5 h-3.5"></i></span>` 
      : '';

    htmlRows.push(`
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="py-2.5 px-4"><input type="checkbox" class="tx-checkbox" value="${tx.id}" ${state.selectedTxIds && state.selectedTxIds.has(tx.id) ? 'checked' : ''} onchange="onTxCheckboxChange(this)"></td>
        <td class="py-2.5 px-4 font-medium text-slate-600 whitespace-nowrap">
          ${formatDate(tx.date)}
          ${recurringBadge}
        </td>
        <td class="py-2.5 px-4 whitespace-nowrap">
          <span class="badge bg-slate-100 text-slate-700">${escapeHtml(tx.account_name)}</span>
        </td>
        <td class="py-2.5 px-4">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="font-semibold text-slate-900">${escapeHtml(tx.payee_name || tx.payee || '—')}</span>
            ${tx.payee_name && tx.payee && tx.payee !== tx.payee_name ? `<span class="text-[10px] text-slate-400 font-normal">(${escapeHtml(tx.payee)})</span>` : ''}
            ${tx.order_url ? `
              <a href="${escapeHtml(tx.order_url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="Bestellung öffnen (${escapeHtml(tx.order_id || '')})" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 transition-colors">
                <i data-lucide="external-link" class="w-3 h-3 text-amber-600"></i>
                <span>Bestellung</span>
              </a>
            ` : ''}
          </div>
          <div class="text-[11px] text-slate-500 truncate max-w-xs md:max-w-md">${escapeHtml(tx.purpose || '—')}</div>
          ${tx.notes ? `
            <div class="mt-1">
              <span onclick="openTxQuickNote(${tx.id}, this, event)" title="Notiz bearbeiten" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition-colors max-w-xs md:max-w-md truncate">
                <i data-lucide="sticky-note" class="w-3 h-3 text-slate-500 flex-shrink-0"></i>
                <span class="truncate">${escapeHtml(tx.notes)}</span>
              </span>
            </div>
          ` : ''}
        </td>
        <td class="py-2.5 px-4 whitespace-nowrap">${catBadge} ${amortBadge}</td>
        <td class="py-2.5 px-4">${labelContainer}</td>
        <td class="py-2.5 px-4 text-right font-bold whitespace-nowrap ${amtClass}">${formatCurrency(tx.amount)}</td>
        <td class="py-2.5 px-4 text-center whitespace-nowrap">
          <button onclick="openLinkTxToAmortizationModal(${tx.id})" title="Mit Tilgungsplan verknüpfen" class="p-1 ${tx.amortization_plan_id ? 'text-blue-600 font-bold' : 'text-slate-400 hover:text-blue-600'} transition-colors"><i data-lucide="calculator" class="w-4 h-4"></i></button>
          <button onclick="openTxQuickNote(${tx.id}, this, event)" title="${tx.notes ? 'Notiz: ' + escapeHtml(tx.notes) : 'Notiz hinzufügen'}" class="p-1 ${tx.notes ? 'text-slate-600 hover:text-slate-800' : 'text-slate-400 hover:text-slate-600'} transition-colors"><i data-lucide="sticky-note" class="w-4 h-4"></i></button>
          <button onclick="openRuleTesterModal(null, ${tx.id})" title="Mit Regel-Tester prüfen" class="p-1 text-slate-400 hover:text-indigo-600 transition-colors"><i data-lucide="flask-conical" class="w-4 h-4"></i></button>
          <button onclick="splitTransaction(${tx.id})" title="Buchung in mehrere Teile aufteilen" class="p-1 text-slate-400 hover:text-indigo-600 transition-colors"><i data-lucide="scissors" class="w-4 h-4"></i></button>
          <button onclick="editTransaction(${tx.id})" title="Bearbeiten" class="p-1 text-slate-400 hover:text-brand-600 transition-colors"><i data-lucide="edit-3" class="w-4 h-4"></i></button>
          <button onclick="deleteTransaction(${tx.id})" title="Löschen" class="p-1 text-slate-400 hover:text-rose-600 transition-colors"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
        </td>
      </tr>
    `);
  }

  tbody.innerHTML = htmlRows.join('');
}

function renderMobileTransactionsList(transactions) {
  const container = document.getElementById('tx-mobile-container');
  if (!transactions || transactions.length === 0) {
    container.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs bg-white rounded-xl border border-slate-200">Keine Buchungen vorhanden</div>`;
    return;
  }

  const seenParents = new Set();
  const htmlItems = [];

  for (const tx of transactions) {
    if (tx.split_parent_id) {
      if (!seenParents.has(tx.split_parent_id)) {
        seenParents.add(tx.split_parent_id);
        const splitOrigAmount = tx.split_original_amount !== null && tx.split_original_amount !== undefined ? tx.split_original_amount : tx.amount;
        const splitOrigDate = tx.split_original_date || tx.date;
        const splitOrigPayee = tx.split_original_payee || tx.payee || tx.payee_name || '—';
        const splitOrigPurpose = tx.split_original_purpose || tx.purpose || 'Aufgeteilte Buchung';
        const isOrigIncome = splitOrigAmount > 0;
        const origAmtClass = isOrigIncome ? 'text-slate-500' : 'text-slate-600';

        htmlItems.push(`
          <div class="bg-slate-50 border border-slate-200 border-dashed rounded-xl p-3 card-shadow">
            <div class="flex items-center justify-between text-xs text-slate-500 mb-1">
              <div class="flex items-center gap-1.5">
                <button type="button" onclick="toggleSplitSubrows(${tx.split_parent_id}, this)" class="p-0.5 text-slate-400 hover:text-slate-700" data-expanded="true">
                  <i data-lucide="chevron-down" class="w-4 h-4"></i>
                </button>
                <span>${formatDate(splitOrigDate)}</span>
                <span class="badge bg-slate-200/60 text-slate-600 text-[10px]">${escapeHtml(tx.account_name)}</span>
              </div>
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                <i data-lucide="scissors" class="w-3 h-3 text-indigo-500"></i>
                <span>Aufgeteilt (${tx.split_siblings_count || 'Teile'})</span>
              </span>
            </div>
            <div class="flex items-center justify-between">
              <div>
                <div class="font-semibold text-slate-700 text-xs">${escapeHtml(splitOrigPayee)}</div>
                <div class="text-[11px] text-slate-400 italic truncate max-w-[200px]">${escapeHtml(splitOrigPurpose)}</div>
              </div>
              <div class="flex items-center gap-2">
                <div class="text-sm font-medium line-through ${origAmtClass}">${formatCurrency(splitOrigAmount)}</div>
                <button onclick="unsplitTransaction(${tx.split_parent_id})" title="Aufteilung rückgängig machen" class="p-1.5 text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg">
                  <i data-lucide="undo-2" class="w-4 h-4 text-amber-600"></i>
                </button>
              </div>
            </div>
          </div>
        `);
      }

      // Child mobile card
      const isIncome = tx.amount > 0;
      const isTrans = tx.is_transfer;
      const amtClass = isTrans ? 'amount-transfer' : (isIncome ? 'amount-positive' : 'amount-negative');

      htmlItems.push(`
        <div data-split-parent="${tx.split_parent_id}" class="bg-indigo-50/30 p-3 rounded-xl border border-indigo-200 card-shadow transition-all flex items-center justify-between ml-3 border-l-4 border-l-indigo-400">
          <div class="flex items-start gap-2 min-w-0 pr-2">
            <input type="checkbox" class="tx-checkbox mt-1" value="${tx.id}" ${state.selectedTxIds && state.selectedTxIds.has(tx.id) ? 'checked' : ''} onchange="onTxCheckboxChange(this)">
            <div class="truncate cursor-pointer" onclick="editTransaction(${tx.id})">
              <div class="flex items-center gap-1 mb-0.5 flex-wrap">
                <i data-lucide="corner-down-right" class="w-3 h-3 text-indigo-400"></i>
                ${tx.category_name ? `
                  <span class="badge text-[10px]" style="background-color: ${tx.category_color}20; color: ${tx.category_color}">
                    ${tx.parent_name ? `${escapeHtml(tx.parent_name)} > ` : ''}${escapeHtml(tx.category_name)}
                  </span>
                ` : `<span class="badge bg-slate-100 text-slate-400 text-[10px]">Ohne Kategorie</span>`}
              </div>
              ${(tx.purpose && tx.purpose.trim() && tx.purpose !== tx.split_original_purpose) ? `
                <div class="text-slate-500 font-normal text-xs truncate max-w-[200px]">
                  ${escapeHtml(tx.purpose)}
                </div>
              ` : ''}
              ${tx.notes ? `
                <div class="text-[10px] text-slate-500 italic truncate mt-0.5">${escapeHtml(tx.notes)}</div>
              ` : ''}
              ${tx.labels.length > 0 ? `
                <div class="flex flex-wrap gap-1 mt-1">
                  ${tx.labels.map(l => `<span class="badge text-[10px]" style="background-color:${l.color}20; color:${l.color}">${escapeHtml(l.name)}</span>`).join('')}
                </div>
              ` : ''}
            </div>
          </div>
          <div class="text-right flex-shrink-0 flex items-center gap-1.5">
            <div class="text-sm font-extrabold ${amtClass}">${formatCurrency(tx.amount)}</div>
            <button onclick="splitTransaction(${tx.id})" title="Teil weiter aufteilen" class="p-1.5 text-slate-400 hover:text-indigo-600 bg-white rounded-lg">
              <i data-lucide="scissors" class="w-3.5 h-3.5"></i>
            </button>
            <button onclick="deleteTransaction(${tx.id})" title="Löschen" class="p-1.5 text-slate-400 hover:text-rose-600 bg-white rounded-lg">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>
      `);
      continue;
    }

    // Normal non-split card
    const isIncome = tx.amount > 0;
    const isTrans = tx.is_transfer;
    const amtClass = isTrans ? 'amount-transfer' : (isIncome ? 'amount-positive' : 'amount-negative');

    htmlItems.push(`
      <div class="bg-white p-3.5 rounded-xl border border-slate-200 card-shadow transition-all flex items-center justify-between">
        <div class="flex items-start gap-2.5 min-w-0 pr-2">
          <input type="checkbox" class="tx-checkbox mt-1" value="${tx.id}" ${state.selectedTxIds && state.selectedTxIds.has(tx.id) ? 'checked' : ''} onchange="onTxCheckboxChange(this)">
          <div class="truncate cursor-pointer" onclick="editTransaction(${tx.id})">
            <div class="flex items-center gap-1.5 mb-1 flex-wrap">
              <span class="text-[11px] text-slate-400">${formatDate(tx.date)}</span>
              ${tx.is_recurring ? `<span title="Regelmäßig" class="text-indigo-500"><i data-lucide="repeat" class="w-3 h-3"></i></span>` : ''}
              ${tx.is_transfer ? `
                <span class="badge bg-slate-100 text-slate-700 text-[10px] inline-flex items-center gap-1">
                  <i data-lucide="arrow-left-right" class="w-3 h-3 text-slate-400"></i>
                  <span>Umbuchung ${tx.transfer_account_name ? `➔ ${escapeHtml(tx.transfer_account_name)}` : ''}</span>
                </span>
              ` : (tx.category_name ? `
                <span class="badge text-[10px]" style="background-color: ${tx.category_color}20; color: ${tx.category_color}">
                  ${tx.parent_name ? `${escapeHtml(tx.parent_name)} > ` : ''}${escapeHtml(tx.category_name)}
                </span>
              ` : '')}
              ${tx.amortization_plan_id ? `
                <span class="badge bg-blue-50 text-blue-700 border border-blue-200 text-[10px] inline-flex items-center gap-1 font-semibold">
                  <i data-lucide="calculator" class="w-3 h-3 text-blue-600"></i>
                  <span>Rate #${tx.amortization_installment_number} (${escapeHtml(tx.amortization_plan_name)})</span>
                </span>
              ` : ''}
            </div>
            <div class="font-bold text-slate-900 text-sm flex items-center gap-1.5 flex-wrap">
              <span>${escapeHtml(tx.payee_name || tx.payee || tx.purpose || 'Buchung')}</span>
              ${tx.order_url ? `
                <a href="${escapeHtml(tx.order_url)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" title="Bestellung öffnen (${escapeHtml(tx.order_id || '')})" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 transition-colors">
                  <i data-lucide="external-link" class="w-3 h-3 text-amber-600"></i>
                  <span>Bestellung</span>
                </a>
              ` : ''}
            </div>
            ${tx.notes ? `
              <div class="mt-1">
                <span onclick="openTxQuickNote(${tx.id}, this, event)" title="Notiz bearbeiten" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 cursor-pointer transition-colors max-w-[220px] truncate">
                  <i data-lucide="sticky-note" class="w-3 h-3 text-slate-500 flex-shrink-0"></i>
                  <span class="truncate">${escapeHtml(tx.notes)}</span>
                </span>
              </div>
            ` : ''}
            ${tx.labels.length > 0 ? `
              <div class="flex flex-wrap gap-1 mt-1">
                ${tx.labels.map(l => `<span class="badge text-[10px]" style="background-color:${l.color}20; color:${l.color}">${escapeHtml(l.name)}</span>`).join('')}
              </div>
            ` : ''}
          </div>
        </div>
        <div class="text-right flex-shrink-0 flex items-center gap-1.5">
          <div class="text-base font-extrabold ${amtClass}">${formatCurrency(tx.amount)}</div>
          <button onclick="openTxQuickNote(${tx.id}, this, event)" title="${tx.notes ? 'Notiz: ' + escapeHtml(tx.notes) : 'Notiz hinzufügen'}" class="p-1.5 ${tx.notes ? 'text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200' : 'text-slate-400 hover:text-slate-600 bg-slate-50 hover:bg-slate-100'} rounded-lg transition-colors">
            <i data-lucide="sticky-note" class="w-4 h-4"></i>
          </button>
          <button onclick="openLinkTxToAmortizationModal(${tx.id})" title="Mit Tilgungsplan verknüpfen" class="p-1.5 ${tx.amortization_plan_id ? 'text-blue-600 bg-blue-50' : 'text-slate-400 hover:text-blue-600 bg-slate-50 hover:bg-blue-50'} rounded-lg transition-colors">
            <i data-lucide="calculator" class="w-4 h-4"></i>
          </button>
          <button onclick="splitTransaction(${tx.id})" title="Buchung aufteilen" class="p-1.5 text-slate-400 hover:text-indigo-600 bg-slate-50 hover:bg-indigo-50 rounded-lg">
            <i data-lucide="scissors" class="w-4 h-4"></i>
          </button>
        </div>
      </div>
    `);
  }

  container.innerHTML = htmlItems.join('');
}

function renderPagination(page, pages, total) {
  document.getElementById('tx-pagination-info').textContent = `Zeige Seite ${page} von ${pages || 1} (${total} Buchungen gesamt)`;
  document.getElementById('tx-pagination-current').textContent = `${page} / ${pages || 1}`;
  document.getElementById('btn-page-prev').disabled = page <= 1;
  document.getElementById('btn-page-next').disabled = page >= pages;

  const limitSel = document.getElementById('tx-page-limit-select');
  if (limitSel) {
    limitSel.value = String(state.filters.limit || 30);
  }
}

function focusFirstTxRow() {
  requestAnimationFrame(() => {
    const isMobile = window.matchMedia && window.matchMedia('(max-width: 768px)').matches;
    if (isMobile) {
      const mobileContainer = document.getElementById('tx-mobile-container');
      const firstCard = mobileContainer ? mobileContainer.firstElementChild : null;
      if (firstCard) {
        firstCard.setAttribute('tabindex', '-1');
        firstCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        firstCard.focus({ preventScroll: true });
      }
    } else {
      const tableContainer = document.getElementById('tx-table-container');
      if (tableContainer) {
        tableContainer.scrollTop = 0;
        tableContainer.scrollLeft = 0;
      }
      const tableCard = document.getElementById('tx-table-card') || tableContainer;
      if (tableCard) {
        tableCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      const firstRow = document.querySelector('#tx-desktop-tbody tr');
      if (firstRow) {
        firstRow.setAttribute('tabindex', '-1');
        firstRow.focus({ preventScroll: true });
      }
    }
  });
}

function changeTxPage(delta) {
  const newPage = state.filters.page + delta;
  if (newPage >= 1) loadTransactions(newPage, true);
}

function changeTxPageLimit(limit) {
  state.filters.limit = parseInt(limit) || 30;
  loadTransactions(1, true);
}

function onTxCheckboxChange(cb) {
  if (!state.selectedTxIds) state.selectedTxIds = new Set();
  const txId = parseInt(cb.value);
  if (cb.checked) {
    state.selectedTxIds.add(txId);
  } else {
    state.selectedTxIds.delete(txId);
  }
  updateTxSelectionUI();
}

function toggleSelectAllTx(master) {
  if (!state.selectedTxIds) state.selectedTxIds = new Set();
  const checkboxes = document.querySelectorAll('.tx-checkbox');
  checkboxes.forEach(cb => {
    cb.checked = master.checked;
    const txId = parseInt(cb.value);
    if (master.checked) {
      state.selectedTxIds.add(txId);
    } else {
      state.selectedTxIds.delete(txId);
    }
  });
  updateTxSelectionUI();
}

function clearTxSelection() {
  if (!state.selectedTxIds) state.selectedTxIds = new Set();
  state.selectedTxIds.clear();
  document.querySelectorAll('.tx-checkbox').forEach(cb => cb.checked = false);
  const master = document.getElementById('tx-select-all');
  if (master) {
    master.checked = false;
    master.indeterminate = false;
  }
  updateTxSelectionUI();
}

function updateTxSelectionUI() {
  if (!state.selectedTxIds) state.selectedTxIds = new Set();
  const count = state.selectedTxIds.size;
  const bar = document.getElementById('bulk-action-bar');
  const countEl = document.getElementById('bulk-selected-count');

  if (countEl) {
    countEl.textContent = `${count} Buchung${count === 1 ? '' : 'en'} ausgewählt`;
  }

  if (bar) {
    if (count > 0) {
      bar.classList.remove('hidden');
      bar.classList.add('flex');
    } else {
      bar.classList.add('hidden');
      bar.classList.remove('flex');
    }
  }

  const visibleCheckboxes = Array.from(document.querySelectorAll('.tx-checkbox'));
  const master = document.getElementById('tx-select-all');
  if (master && visibleCheckboxes.length > 0) {
    const checkedCount = visibleCheckboxes.filter(cb => cb.checked).length;
    if (checkedCount === visibleCheckboxes.length) {
      master.checked = true;
      master.indeterminate = false;
    } else if (checkedCount > 0) {
      master.checked = false;
      master.indeterminate = true;
    } else {
      master.checked = false;
      master.indeterminate = false;
    }
  }
}

function toggleBulkSection(section) {
  if (section === 'category') {
    const enabled = document.getElementById('bulk-enable-category').checked;
    document.getElementById('bulk-category-container').classList.toggle('hidden', !enabled);
  } else if (section === 'labels') {
    const enabled = document.getElementById('bulk-enable-labels').checked;
    document.getElementById('bulk-labels-container').classList.toggle('hidden', !enabled);
  } else if (section === 'transfer') {
    const enabled = document.getElementById('bulk-enable-transfer').checked;
    document.getElementById('bulk-transfer-container').classList.toggle('hidden', !enabled);
  }
}

function toggleBulkTransferFields() {
  const isTrans = document.getElementById('bulk-input-is-transfer').value === '1';
  document.getElementById('bulk-transfer-fields').classList.toggle('hidden', !isTrans);
}

function openBulkEditModal() {
  if (!state.selectedTxIds || state.selectedTxIds.size === 0) {
    alert('Keine Buchungen ausgewählt');
    return;
  }

  const count = state.selectedTxIds.size;
  document.getElementById('bulk-edit-subtitle').textContent = `${count} Buchung${count === 1 ? '' : 'en'} gleichzeitig bearbeiten`;
  const submitBtn = document.getElementById('btn-submit-bulk-edit');
  if (submitBtn) {
    const labelSpan = submitBtn.querySelector('span');
    if (labelSpan) labelSpan.textContent = `${count} Buchung${count === 1 ? '' : 'en'} aktualisieren`;
  }

  document.getElementById('bulk-enable-category').checked = false;
  document.getElementById('bulk-enable-labels').checked = false;
  document.getElementById('bulk-enable-transfer').checked = false;

  toggleBulkSection('category');
  toggleBulkSection('labels');
  toggleBulkSection('transfer');

  setCategoryPickerValue('bulk', '');

  const accSelect = document.getElementById('bulk-input-transfer-account');
  accSelect.innerHTML = `<option value="">Gegenkonto auswählen...</option>` + state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)} (${formatCurrency(a.current_balance)})</option>`).join('');

  document.getElementById('bulk-label-mode').value = 'add';
  renderBulkModalLabels();

  document.getElementById('bulk-input-is-transfer').value = '1';
  document.getElementById('bulk-input-create-counterpart').checked = true;
  toggleBulkTransferFields();

  openModal('modal-bulk-edit');
}

function renderBulkModalLabels() {
  const container = document.getElementById('bulk-input-labels-container');
  if (!container) return;
  if (!state.labels || state.labels.length === 0) {
    container.innerHTML = '<span class="text-xs text-slate-400">Keine Labels vorhanden</span>';
    return;
  }

  container.innerHTML = state.labels.map(l => `
    <label class="cursor-pointer select-none">
      <input type="checkbox" name="bulk_labels" value="${l.id}" class="hidden peer">
      <span class="badge opacity-60 peer-checked:opacity-100 peer-checked:ring-2 peer-checked:ring-offset-1 peer-checked:ring-indigo-500 transition-all text-xs" style="background-color: ${l.color}20; color: ${l.color}">
        ${escapeHtml(l.name)}
      </span>
    </label>
  `).join(' ');
}

async function saveBulkEdit(event) {
  event.preventDefault();

  const updateCat = document.getElementById('bulk-enable-category').checked;
  const updateLbl = document.getElementById('bulk-enable-labels').checked;
  const updateTrans = document.getElementById('bulk-enable-transfer').checked;

  if (!updateCat && !updateLbl && !updateTrans) {
    alert('Bitte mindestens eine Eigenschaft (Kategorie, Labels oder Umbuchung) zum Ändern aktivieren');
    return;
  }

  const catVal = document.getElementById('bulk-input-category').value;
  if (updateCat && catVal === '') {
    alert('Bitte wähle eine Kategorie aus oder wähle "Ohne Kategorie"');
    return;
  }

  const isTrans = document.getElementById('bulk-input-is-transfer').value === '1';
  const transAccVal = document.getElementById('bulk-input-transfer-account').value;

  if (updateTrans && isTrans && !transAccVal) {
    alert('Bitte wähle ein Zielkonto für die Umbuchung aus');
    return;
  }

  const selectedLabels = Array.from(document.querySelectorAll('input[name="bulk_labels"]:checked')).map(cb => parseInt(cb.value));

  const payload = {
    ids: Array.from(state.selectedTxIds),
    update_category: updateCat,
    category_id: catVal,
    update_labels: updateLbl,
    label_mode: document.getElementById('bulk-label-mode').value,
    labels: selectedLabels,
    update_transfer: updateTrans,
    is_transfer: isTrans,
    transfer_account_id: transAccVal ? parseInt(transAccVal) : null,
    create_counterpart: document.getElementById('bulk-input-create-counterpart').checked
  };

  const btn = document.getElementById('btn-submit-bulk-edit');
  const origHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Speichere...</span>';
  if (window.lucide) window.lucide.createIcons();

  try {
    const res = await fetch('/api/transactions/batch-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.ok) {
      alert(data.message || 'Buchungen erfolgreich aktualisiert');
      closeModal('modal-bulk-edit');
      clearTxSelection();
      await loadTransactions(state.filters.page);
      await loadMetadata();
    } else {
      alert(data.error || 'Fehler beim Bearbeiten der Buchungen');
    }
  } catch (err) {
    alert('Fehler bei der Netzwerkanfrage: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.innerHTML = origHtml;
    if (window.lucide) window.lucide.createIcons();
  }
}

async function applyRulesToSelectedTransactions() {
  if (!state.selectedTxIds || state.selectedTxIds.size === 0) {
    alert('Keine Buchungen ausgewählt');
    return;
  }
  const count = state.selectedTxIds.size;
  if (!confirm(
    `Regeln anwenden:\n\n` +
    `Möchten Sie aktive Kategorie- und Wiederholungs-Regeln auf die ${count} ausgewählte(n) Buchung(en) anwenden?\n\n` +
    `(Bestehende Kategorien der ausgewählten Buchungen können hierbei neu bestimmt und überschrieben werden.)`
  )) {
    return;
  }

  const btn = document.getElementById('btn-bulk-apply-rules');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Wende an...</span>';
    if (window.lucide) window.lucide.createIcons();
  }

  try {
    const res = await fetch('/api/transactions/apply-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: Array.from(state.selectedTxIds) })
    });
    const data = await res.json();
    if (res.ok) {
      alert(data.message || `${data.updated || 0} Buchungen aktualisiert`);
      clearTxSelection();
      await loadTransactions(state.filters.page);
      await loadMetadata();
      if (state.currentView === 'dashboard') loadDashboard();
    } else {
      alert(data.error || 'Fehler beim Anwenden der Regeln');
    }
  } catch (err) {
    alert('Fehler beim Anwenden der Regeln: ' + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      if (window.lucide) window.lucide.createIcons();
    }
  }
}

async function deleteSelectedTransactions() {
  if (!state.selectedTxIds || state.selectedTxIds.size === 0) return;
  const count = state.selectedTxIds.size;
  if (!confirm(`Möchtest du wirklich ${count} ausgewählte Buchung${count === 1 ? '' : 'en'} löschen?`)) return;

  try {
    const res = await fetch('/api/transactions/batch-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: Array.from(state.selectedTxIds) })
    });
    const data = await res.json();
    if (res.ok) {
      alert(data.message || `${count} Buchungen gelöscht`);
      clearTxSelection();
      await loadTransactions(state.filters.page);
      await loadMetadata();
    } else {
      alert(data.error || 'Fehler beim Löschen');
    }
  } catch (err) {
    alert('Fehler beim Löschen der Buchungen: ' + err.message);
  }
}

// ============================================================================
// BUDGETS VIEW (Independent Month Navigation & Income/Expense handling)
// ============================================================================
function changeBudgetMonth(delta) {
  const d = new Date(state.budgetDate);
  d.setMonth(d.getMonth() + delta);
  state.budgetDate = d;
  loadBudgetsView();
}

function resetBudgetMonthToCurrent() {
  state.budgetDate = new Date();
  loadBudgetsView();
}

async function loadBudgetsView() {
  const year = state.budgetDate.getFullYear();
  const month = state.budgetDate.getMonth(); // 0-based
  
  const startDate = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const lastDay = new Date(year, month + 1, 0).getDate();
  const endDate = `${year}-${String(month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const monthNames = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const monthDisp = document.getElementById('budget-month-display');
  if (monthDisp) {
    monthDisp.textContent = `${monthNames[month]} ${year}`;
  }

  try {
    const report = await fetch(`/api/stats/budgets?start_date=${startDate}&end_date=${endDate}`).then(r => r.json());
    
    state.lastBudgetReport = report;
    let totalExpenseBudget = 0.0;
    let totalSpent = 0.0;
    let overCount = 0;

    const parents = report.filter(r => !r.parent_id);
    parents.forEach(p => {
      if (p.type === 'expense') {
        const effAlloc = p.rollover_enabled ? p.available : p.budget;
        totalExpenseBudget += effAlloc;
        totalSpent += p.spent;
        if (p.is_over_budget) overCount++;
      }
    });

    const subs = report.filter(r => r.parent_id);
    subs.forEach(s => {
      if (s.type === 'expense' && s.is_over_budget) overCount++;
    });

    const totalRemaining = totalExpenseBudget - totalSpent;

    document.getElementById('budget-sum-total').textContent = formatCurrency(totalExpenseBudget);
    document.getElementById('budget-sum-spent').textContent = formatCurrency(totalSpent);
    document.getElementById('budget-sum-remaining').textContent = formatCurrency(totalRemaining);
    document.getElementById('budget-sum-remaining').className = `text-lg md:text-xl font-bold ${totalRemaining >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
    document.getElementById('budget-over-count').textContent = `${overCount} Kategorie${overCount === 1 ? '' : 'n'}`;

    const container = document.getElementById('budgets-manager-list');
    if (!container) return;

    if (parents.length === 0) {
      state.lastBudgetParentsWithSubs = [];
      updateToggleAllBudgetsButton();
      container.innerHTML = '<div class="text-center py-8 text-slate-400">Keine Kategorien vorhanden.</div>';
      return;
    }

    const childrenMap = {};
    subs.forEach(s => {
      if (!childrenMap[s.parent_id]) childrenMap[s.parent_id] = [];
      childrenMap[s.parent_id].push(s);
    });

    state.lastBudgetReport = report;
    state.lastBudgetParentsWithSubs = parents.filter(p => (childrenMap[p.category_id] || []).length > 0).map(p => p.category_id);

    container.innerHTML = parents.map(p => {
      const pSubs = childrenMap[p.category_id] || [];
      const hasSubs = pSubs.length > 0;
      const isExpanded = hasSubs && state.expandedBudgetCategories.has(p.category_id);
      const isIncome = p.type === 'income';
      const pct = p.percentage;

      let barColor = 'bg-emerald-500';
      if (!isIncome) {
        if (pct >= 100) barColor = 'bg-rose-500';
        else if (pct >= 80) barColor = 'bg-amber-500';
      } else {
        if (pct >= 100) barColor = 'bg-emerald-500';
        else if (pct >= 50) barColor = 'bg-cyan-500';
        else barColor = 'bg-amber-500';
      }

      const labelAction = isIncome ? 'Eingenommen' : 'Ausgegeben';
      const labelTarget = isIncome ? 'Ziel' : 'Budget';
      const isRollover = !!p.rollover_enabled;

      let periodBadge = '';
      if (p.period && p.period !== 'monthly') {
        const periodNames = {
          'quarterly': 'vierteljährlich',
          'semi_annual': 'halbjährlich',
          'yearly': 'jährlich'
        };
        const periodName = periodNames[p.period] || p.period;
        periodBadge = `<span class="badge bg-slate-100 text-slate-600 border border-slate-200 text-[10px]">${periodName} (${formatCurrency(p.raw_amount)})</span>`;
      }

      let rolloverBadge = '';
      if (isRollover) {
        rolloverBadge = `<span class="badge bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] inline-flex items-center gap-1 font-medium" title="Spartopf / Rollover aktiv"><i data-lucide="piggy-bank" class="w-3 h-3"></i> Spartopf</span>`;
      }

      let budgetSubtitle = '';
      if (isRollover) {
        const rolloverDetail = (p.carryover !== 0)
          ? `(Monatsrate: ${formatCurrency(p.budget)}, Übertrag: ${p.carryover > 0 ? '+' : ''}${formatCurrency(p.carryover)})`
          : `(Monatsrate: ${formatCurrency(p.budget)})`;
        budgetSubtitle = `${labelAction}: <b>${formatCurrency(p.spent)}</b> von verfügbar <b>${formatCurrency(p.available)}</b> <span class="text-slate-400 font-normal text-[10px] ml-1">${rolloverDetail}</span>`;
      } else {
        budgetSubtitle = `${labelAction}: <b>${formatCurrency(p.spent)}</b> von ${labelTarget} <b>${formatCurrency(p.budget)}</b>`;
      }

      return `
        <div class="bg-white rounded-xl border border-slate-200 card-shadow overflow-hidden">
          <!-- Parent Category Budget Header -->
          <div class="p-4 bg-slate-50/80 border-b border-slate-200 space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2 sm:gap-3">
                ${hasSubs ? `
                  <button type="button" onclick="toggleBudgetCategory(${p.category_id})" class="p-1 -ml-1 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors flex items-center justify-center" title="${isExpanded ? 'Unterkategorien zuklappen' : 'Unterkategorien aufklappen'}">
                    <i id="budget-chevron-${p.category_id}" data-lucide="chevron-right" class="w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}"></i>
                  </button>
                ` : ''}
                <div class="w-9 h-9 rounded-xl flex items-center justify-center text-white shadow-sm flex-shrink-0" style="background-color: ${p.color}">
                  <i data-lucide="${p.icon || 'tag'}" class="w-5 h-5"></i>
                </div>
                <div>
                  <div class="flex items-center gap-2">
                    <span class="font-bold text-slate-900 text-sm md:text-base">${escapeHtml(p.name)}</span>
                    <span class="badge ${isIncome ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'} text-[10px]">${isIncome ? 'Einnahme' : 'Ausgabe'}</span>
                    ${rolloverBadge}
                    ${periodBadge}
                    ${p.is_parent ? (hasSubs ? `
                      <button type="button" onclick="toggleBudgetCategory(${p.category_id})" class="badge bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-semibold cursor-pointer transition-colors inline-flex items-center gap-1">
                        <span>${pSubs.length} Unterkategorie${pSubs.length === 1 ? '' : 'n'}</span>
                      </button>
                    ` : '<span class="badge bg-slate-200 text-slate-700 text-[10px]">Summe Unterkategorien</span>') : ''}
                  </div>
                  <div class="text-[11px] text-slate-500">
                    ${budgetSubtitle}
                  </div>
                </div>
              </div>

              <div class="flex items-center gap-2">
                <div class="text-right">
                  <div class="font-extrabold text-sm md:text-base ${isIncome ? (p.remaining >= 0 ? 'text-emerald-600' : 'text-amber-600') : (p.remaining >= 0 ? 'text-emerald-600' : 'text-rose-600')}">
                    ${isIncome
                      ? (p.remaining >= 0
                          ? (p.remaining === 0 ? 'Ziel erreicht: 0,00 €' : `Überschuss: +${formatCurrency(p.remaining)}`)
                          : `Fehlen: -${formatCurrency(Math.abs(p.remaining))}`)
                      : (p.remaining >= 0 ? 'Verbleibend: ' : 'Überzogen: ') + formatCurrency(Math.abs(p.remaining))}
                  </div>
                  <div class="text-[11px] text-slate-400 font-semibold">${pct}% ${isIncome ? 'erreicht' : 'verbraucht'}</div>
                </div>
                <button onclick="openBudgetSuggestionModal(${p.category_id})" title="Budget-Vorschlag aus Buchungen der Vergangenheit berechnen" class="p-1.5 text-brand-700 bg-brand-50 hover:bg-brand-100 rounded-lg border border-brand-200 transition-colors flex items-center gap-1.5 text-xs font-semibold">
                  <i data-lucide="calculator" class="w-4 h-4 text-brand-600"></i>
                  <span class="hidden sm:inline">Vorschlag</span>
                </button>
                <button onclick="openSetBudgetModal(${p.category_id})" title="Budget festlegen" class="px-2.5 py-1.5 text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-semibold rounded-lg border border-emerald-200 transition-colors">
                  Budget anpassen
                </button>
              </div>
            </div>

            <div class="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
              <div class="${barColor} h-2.5 rounded-full transition-all" style="width: ${Math.min(pct, 100)}%"></div>
            </div>
          </div>

          <!-- Subcategories Budget breakdown -->
          ${hasSubs ? `
            <div id="budget-subs-${p.category_id}" class="p-3.5 divide-y divide-slate-100 space-y-2 bg-white ${isExpanded ? '' : 'hidden'}">
              ${pSubs.map(s => {
                const sIsIncome = s.type === 'income';
                const sPct = s.percentage;
                let sBarColor = 'bg-emerald-500';
                if (!sIsIncome) {
                  if (sPct >= 100) sBarColor = 'bg-rose-500';
                  else if (sPct >= 80) sBarColor = 'bg-amber-500';
                } else {
                  if (sPct >= 100) sBarColor = 'bg-emerald-500';
                  else if (sPct >= 50) sBarColor = 'bg-cyan-500';
                  else sBarColor = 'bg-amber-500';
                }

                const sIsRollover = !!s.rollover_enabled;
                let sPeriodBadge = '';
                if (s.period && s.period !== 'monthly') {
                  const sPeriodNames = {
                    'quarterly': '1/4 J.',
                    'semi_annual': '1/2 J.',
                    'yearly': '1 J.'
                  };
                  const sPeriodName = sPeriodNames[s.period] || s.period;
                  sPeriodBadge = `<span class="badge bg-slate-100 text-slate-600 border border-slate-200 text-[9px] py-0 px-1">${sPeriodName} (${formatCurrency(s.raw_amount)})</span>`;
                }

                let sRolloverBadge = '';
                if (sIsRollover) {
                  sRolloverBadge = `<span class="badge bg-indigo-50 text-indigo-700 border border-indigo-200 text-[9px] py-0 px-1 inline-flex items-center gap-0.5 font-medium" title="Spartopf / Rollover aktiv"><i data-lucide="piggy-bank" class="w-2.5 h-2.5"></i> Spartopf</span>`;
                }

                const sEffectiveTarget = sIsRollover ? s.available : s.budget;
                const sCarryoverInfo = (sIsRollover && s.carryover !== 0)
                  ? `<span class="text-[10px] text-slate-400 font-normal ml-0.5" title="Übertrag aus Vormonaten">(${s.carryover > 0 ? '+' : ''}${formatCurrency(s.carryover)})</span>`
                  : '';

                return `
                  <div class="pt-2">
                    <div class="flex items-center justify-between mb-1 text-xs">
                      <div class="flex items-center gap-2">
                        <span class="w-2 h-2 rounded-full" style="background-color: ${s.color}"></span>
                        <span class="font-semibold text-slate-800">${escapeHtml(s.name)}</span>
                        ${sRolloverBadge}
                        ${sPeriodBadge}
                      </div>
                      <div class="flex items-center gap-2">
                        <span class="text-slate-600">
                          <b>${formatCurrency(s.spent)}</b> / <b>${formatCurrency(sEffectiveTarget)}</b>${sCarryoverInfo}
                        </span>
                        <span class="font-bold ${sIsIncome ? (s.remaining >= 0 ? 'text-emerald-600' : 'text-amber-600') : (s.remaining >= 0 ? 'text-emerald-600' : 'text-rose-600')} w-24 text-right" title="${sIsIncome ? (s.remaining >= 0 ? 'Überschuss' : 'Fehlt zum Ziel') : (s.remaining >= 0 ? 'Verbleibend' : 'Überzogen')}">
                          ${s.remaining > 0 ? '+' : ''}${formatCurrency(s.remaining)}
                        </span>
                        <button onclick="openBudgetSuggestionModal(${s.category_id})" title="Budget-Vorschlag aus Buchungen der Vergangenheit berechnen" class="p-1 text-slate-400 hover:text-brand-600 rounded hover:bg-slate-100 transition-colors">
                          <i data-lucide="calculator" class="w-3.5 h-3.5"></i>
                        </button>
                        <button onclick="openSetBudgetModal(${s.category_id})" title="Budget manuell festlegen" class="p-1 text-slate-400 hover:text-emerald-600 rounded hover:bg-slate-100 transition-colors">
                          <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
                        </button>
                      </div>
                    </div>
                    <div class="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                      <div class="${sBarColor} h-1.5 rounded-full transition-all" style="width: ${Math.min(sPct, 100)}%"></div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    updateToggleAllBudgetsButton();
    refreshIcons();
  } catch (err) {
    console.error('Fehler beim Laden der Budgets:', err);
  }
}

function toggleBudgetCategory(catId) {
  const subsEl = document.getElementById(`budget-subs-${catId}`);
  const chevronEl = document.getElementById(`budget-chevron-${catId}`);
  const isExpanded = state.expandedBudgetCategories.has(catId);

  if (isExpanded) {
    state.expandedBudgetCategories.delete(catId);
    if (subsEl) subsEl.classList.add('hidden');
    if (chevronEl) chevronEl.classList.remove('rotate-90');
  } else {
    state.expandedBudgetCategories.add(catId);
    if (subsEl) subsEl.classList.remove('hidden');
    if (chevronEl) chevronEl.classList.add('rotate-90');
  }
  updateToggleAllBudgetsButton();
}

function toggleAllBudgetCategories() {
  const parentIds = state.lastBudgetParentsWithSubs || [];
  if (parentIds.length === 0) return;

  const allExpanded = parentIds.every(id => state.expandedBudgetCategories.has(id));

  if (allExpanded) {
    state.expandedBudgetCategories.clear();
    parentIds.forEach(id => {
      const subsEl = document.getElementById(`budget-subs-${id}`);
      const chevronEl = document.getElementById(`budget-chevron-${id}`);
      if (subsEl) subsEl.classList.add('hidden');
      if (chevronEl) chevronEl.classList.remove('rotate-90');
    });
  } else {
    parentIds.forEach(id => {
      state.expandedBudgetCategories.add(id);
      const subsEl = document.getElementById(`budget-subs-${id}`);
      const chevronEl = document.getElementById(`budget-chevron-${id}`);
      if (subsEl) subsEl.classList.remove('hidden');
      if (chevronEl) chevronEl.classList.add('rotate-90');
    });
  }
  updateToggleAllBudgetsButton();
}

function updateToggleAllBudgetsButton() {
  const btn = document.getElementById('btn-toggle-all-budgets');
  const textEl = document.getElementById('btn-toggle-all-budgets-text');
  const iconContainer = document.getElementById('btn-toggle-all-budgets-icon');
  if (!btn) return;

  const parentIds = state.lastBudgetParentsWithSubs || [];
  if (parentIds.length === 0) {
    btn.classList.add('opacity-50', 'pointer-events-none');
    return;
  }
  btn.classList.remove('opacity-50', 'pointer-events-none');

  const allExpanded = parentIds.every(id => state.expandedBudgetCategories.has(id));
  if (textEl) {
    textEl.textContent = allExpanded ? 'Alle zuklappen' : 'Alle aufklappen';
  }
  if (iconContainer) {
    iconContainer.outerHTML = `<i id="btn-toggle-all-budgets-icon" data-lucide="${allExpanded ? 'chevrons-up' : 'chevrons-down'}" class="w-4 h-4"></i>`;
    refreshIcons();
  }
}

function updateBudgetMonthlyEquiv() {
  const amountEl = document.getElementById('budget-input-amount');
  const periodEl = document.getElementById('budget-input-period');
  const hintEl = document.getElementById('budget-monthly-equiv-hint');
  const valEl = document.getElementById('budget-monthly-equiv-value');
  if (!amountEl || !periodEl || !hintEl || !valEl) return;

  const amount = parseFloat(amountEl.value) || 0;
  const period = periodEl.value || 'monthly';

  if (period === 'monthly' || amount <= 0) {
    hintEl.classList.add('hidden');
  } else {
    let factor = 1;
    if (period === 'quarterly') factor = 3;
    else if (period === 'semi_annual') factor = 6;
    else if (period === 'yearly') factor = 12;

    const monthlyVal = (amount / factor).toFixed(2);
    valEl.textContent = formatCurrency(parseFloat(monthlyVal));
    hintEl.classList.remove('hidden');
  }
}

function toggleBudgetRolloverSettings() {
  const checkbox = document.getElementById('budget-input-rollover');
  const detailsEl = document.getElementById('budget-rollover-details');
  if (!checkbox || !detailsEl) return;

  if (checkbox.checked) {
    detailsEl.classList.remove('hidden');
    const startInput = document.getElementById('budget-input-rollover-start');
    if (startInput && !startInput.value) {
      const now = new Date();
      const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      startInput.value = ym;
    }
  } else {
    detailsEl.classList.add('hidden');
  }
}

function populateBudgetModalFieldsForCategory(catId) {
  if (!catId) return;
  const numId = parseInt(catId, 10);
  const b = state.lastBudgetReport ? state.lastBudgetReport.find(item => item.category_id === numId) : null;
  const amountInput = document.getElementById('budget-input-amount');
  const periodInput = document.getElementById('budget-input-period');
  const rolloverCheck = document.getElementById('budget-input-rollover');
  const rolloverStart = document.getElementById('budget-input-rollover-start');
  const initialBal = document.getElementById('budget-input-initial-balance');

  if (b && (b.raw_amount > 0 || b.direct_budget > 0 || b.budget > 0 || b.rollover_enabled)) {
    const rawAmt = (b.raw_amount !== undefined && b.raw_amount !== null && b.raw_amount > 0)
      ? b.raw_amount
      : (b.direct_budget || b.budget || 0);
    if (amountInput) amountInput.value = rawAmt ? parseFloat(rawAmt).toFixed(2) : '';
    if (periodInput) periodInput.value = b.period || 'monthly';
    if (rolloverCheck) rolloverCheck.checked = !!b.rollover_enabled;
    if (rolloverStart) rolloverStart.value = b.rollover_start_date || '';
    if (initialBal) initialBal.value = (b.initial_balance !== null && b.initial_balance !== undefined && b.initial_balance !== 0) ? b.initial_balance : '';
  } else {
    if (periodInput) periodInput.value = 'monthly';
    if (rolloverCheck) rolloverCheck.checked = false;
    if (rolloverStart) rolloverStart.value = '';
    if (initialBal) initialBal.value = '';
  }
  toggleBudgetRolloverSettings();
  updateBudgetMonthlyEquiv();
}

function openSetBudgetModal(catId = null, currentBudget = null) {
  setCategoryPickerValue('budget', catId || '');
  if (catId) {
    populateBudgetModalFieldsForCategory(catId);
    if (currentBudget !== null && currentBudget !== undefined && !document.getElementById('budget-input-amount').value) {
      document.getElementById('budget-input-amount').value = parseFloat(currentBudget).toFixed(2);
    }
  } else {
    document.getElementById('budget-input-amount').value = '';
    document.getElementById('budget-input-period').value = 'monthly';
    document.getElementById('budget-input-rollover').checked = false;
    document.getElementById('budget-input-rollover-start').value = '';
    document.getElementById('budget-input-initial-balance').value = '';
    toggleBudgetRolloverSettings();
    updateBudgetMonthlyEquiv();
  }
  openModal('modal-budget');
}

async function saveCategoryBudget(e) {
  e.preventDefault();
  const categoryId = parseInt(document.getElementById('budget-input-category').value, 10);
  const amount = parseFloat(document.getElementById('budget-input-amount').value || 0);
  const period = document.getElementById('budget-input-period').value || 'monthly';
  const rolloverEnabled = document.getElementById('budget-input-rollover').checked ? 1 : 0;
  const rolloverStartDate = document.getElementById('budget-input-rollover-start').value || null;
  const initialBalance = parseFloat(document.getElementById('budget-input-initial-balance').value || 0) || 0;

  if (!categoryId) return;

  try {
    await fetch('/api/budgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category_id: categoryId,
        amount: amount,
        period: period,
        rollover_enabled: rolloverEnabled,
        rollover_start_date: rolloverStartDate,
        initial_balance: initialBalance
      })
    });

    closeModal('modal-budget');
    await loadMetadata();
    loadBudgetsView();
  } catch (err) {
    alert('Fehler beim Speichern des Budgets: ' + err.message);
  }
}

// ============================================================================
// BUDGET SUGGESTION MODAL (History-based Budget Calculation)
// ============================================================================
let currentBudgetSuggestion = null;

async function openBudgetSuggestionModal(categoryId) {
  if (!categoryId) return;

  const loadingEl = document.getElementById('budget-suggest-loading');
  const contentEl = document.getElementById('budget-suggest-content');
  const historyListEl = document.getElementById('budget-suggest-history-list');
  const chevronEl = document.getElementById('budget-suggest-history-chevron');

  if (loadingEl) loadingEl.classList.remove('hidden');
  if (contentEl) contentEl.classList.add('hidden');
  if (historyListEl) historyListEl.classList.add('hidden');
  if (chevronEl) chevronEl.classList.remove('rotate-180');

  openModal('modal-budget-suggestion');

  try {
    const refDate = state.budgetDate ? `${state.budgetDate.getFullYear()}-${String(state.budgetDate.getMonth() + 1).padStart(2, '0')}-01` : '';
    const res = await fetch(`/api/budgets/suggest?category_id=${categoryId}&ref_date=${refDate}`);
    if (!res.ok) {
      throw new Error(`Fehler beim Berechnen: ${res.statusText}`);
    }
    const data = await res.json();
    currentBudgetSuggestion = data;

    // Header info
    const titleEl = document.getElementById('budget-suggest-title-name');
    if (titleEl) titleEl.textContent = data.name;

    const catNameEl = document.getElementById('budget-suggest-cat-name');
    if (catNameEl) {
      if (data.is_parent) {
        catNameEl.textContent = `Hauptkategorie (${data.subcategories_count} Unterkategorien)`;
      } else {
        catNameEl.textContent = data.type === 'expense' ? 'Ausgaben-Kategorie' : 'Einnahmen-Kategorie';
      }
    }

    const typeBadge = document.getElementById('budget-suggest-type-badge');
    if (typeBadge) {
      const isIncome = data.type === 'income';
      typeBadge.textContent = isIncome ? 'Einnahme' : 'Ausgabe';
      typeBadge.className = `badge text-[10px] ${isIncome ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`;
    }

    const iconCont = document.getElementById('budget-suggest-cat-icon-container');
    if (iconCont) {
      iconCont.style.backgroundColor = data.color || '#6366f1';
      iconCont.innerHTML = `<i data-lucide="${data.icon || 'tag'}" class="w-5 h-5 text-white"></i>`;
    }

    // Period quick-select values
    const val3m = document.getElementById('val-period-3m');
    if (val3m) val3m.textContent = formatCurrency(data.averages['3m']);

    const val6m = document.getElementById('val-period-6m');
    if (val6m) val6m.textContent = formatCurrency(data.averages['6m']);

    const val12m = document.getElementById('val-period-12m');
    if (val12m) val12m.textContent = formatCurrency(data.averages['12m']);

    highlightSuggestionPeriod(data.default_period || '3m');

    // Input field
    const inputEl = document.getElementById('budget-suggest-input');
    if (inputEl) {
      inputEl.value = (data.suggested_amount !== undefined && data.suggested_amount !== null)
        ? parseFloat(data.suggested_amount).toFixed(2)
        : '0.00';
    }

    // Current budget compare info
    const currentInfoEl = document.getElementById('budget-suggest-current-info');
    if (currentInfoEl) {
      currentInfoEl.textContent = `Aktuell: ${formatCurrency(data.current_budget || 0)}`;
    }

    // Parent notice & No-data banner
    const parentNoticeEl = document.getElementById('budget-suggest-parent-notice');
    if (parentNoticeEl) {
      parentNoticeEl.classList.toggle('hidden', !data.is_parent);
    }

    const noDataEl = document.getElementById('budget-suggest-no-data');
    if (noDataEl) {
      noDataEl.classList.toggle('hidden', data.has_data);
    }

    const cardsEl = document.getElementById('budget-suggest-period-cards');
    if (cardsEl) {
      cardsEl.classList.toggle('hidden', !data.has_data);
    }

    // Render monthly history list
    if (historyListEl) {
      if (data.history && data.history.length > 0) {
        historyListEl.innerHTML = data.history.map(h => `
          <div class="flex items-center justify-between p-2 rounded-lg ${h.is_current ? 'bg-amber-50/70 border border-amber-200' : 'bg-slate-50 border border-slate-100'} text-xs">
            <span class="text-slate-700 font-medium">${escapeHtml(h.label)}</span>
            <div class="flex items-center gap-3">
              <span class="text-[11px] text-slate-400 font-normal">${h.count} Buchung${h.count === 1 ? '' : 'en'}</span>
              <span class="font-bold text-slate-900">${formatCurrency(h.total)}</span>
            </div>
          </div>
        `).join('');
      } else {
        historyListEl.innerHTML = '<div class="text-slate-400 text-xs py-2 text-center">Keine historischen Buchungen vorhanden.</div>';
      }
    }

    if (loadingEl) loadingEl.classList.add('hidden');
    if (contentEl) contentEl.classList.remove('hidden');

    refreshIcons();
    if (inputEl) {
      setTimeout(() => {
        inputEl.focus();
        inputEl.select();
      }, 50);
    }
  } catch (err) {
    console.error('Fehler bei openBudgetSuggestionModal:', err);
    alert('Fehler beim Laden des Budget-Vorschlags: ' + err.message);
    closeModal('modal-budget-suggestion');
  }
}

function highlightSuggestionPeriod(periodKey) {
  ['3m', '6m', '12m'].forEach(k => {
    const btn = document.getElementById('btn-period-' + k);
    if (!btn) return;
    if (k === periodKey) {
      btn.className = 'p-2.5 rounded-xl border-2 border-brand-500 bg-brand-50 text-brand-900 text-left transition-all shadow-sm';
    } else {
      btn.className = 'p-2.5 rounded-xl border border-slate-200 hover:border-brand-300 hover:bg-slate-50 text-left transition-all';
    }
  });
}

function selectSuggestionPeriod(periodKey) {
  if (!currentBudgetSuggestion) return;
  highlightSuggestionPeriod(periodKey);
  const avg = currentBudgetSuggestion.averages ? currentBudgetSuggestion.averages[periodKey] : 0.0;
  const inputEl = document.getElementById('budget-suggest-input');
  if (inputEl) {
    inputEl.value = parseFloat(avg || 0).toFixed(2);
    inputEl.focus();
  }
}

function roundSuggestionInput(roundTo = 10) {
  const inputEl = document.getElementById('budget-suggest-input');
  if (!inputEl) return;
  let val = parseFloat(inputEl.value || 0);
  if (val > 0) {
    val = Math.ceil(val / roundTo) * roundTo;
    inputEl.value = val.toFixed(2);
  }
}

function toggleSuggestionHistory() {
  const listEl = document.getElementById('budget-suggest-history-list');
  const chevronEl = document.getElementById('budget-suggest-history-chevron');
  if (!listEl) return;
  const isHidden = listEl.classList.toggle('hidden');
  if (chevronEl) {
    chevronEl.classList.toggle('rotate-180', !isHidden);
  }
}

async function applySuggestedBudget() {
  if (!currentBudgetSuggestion) return;
  const inputEl = document.getElementById('budget-suggest-input');
  const amount = parseFloat(inputEl ? inputEl.value : 0) || 0;

  const existing = state.lastBudgetReport ? state.lastBudgetReport.find(b => b.category_id === currentBudgetSuggestion.category_id) : null;

  try {
    await fetch('/api/budgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category_id: currentBudgetSuggestion.category_id,
        amount: amount,
        period: existing ? (existing.period || 'monthly') : 'monthly',
        rollover_enabled: existing ? (existing.rollover_enabled ? 1 : 0) : 0,
        rollover_start_date: existing ? existing.rollover_start_date : null,
        initial_balance: existing ? (existing.initial_balance || 0.0) : 0.0
      })
    });

    closeModal('modal-budget-suggestion');
    await loadMetadata();
    loadBudgetsView();
  } catch (err) {
    alert('Fehler beim Übernehmen des Budgets: ' + err.message);
  }
}

function openBudgetSuggestionForCurrentInput() {
  const catInput = document.getElementById('budget-input-category');
  const catId = catInput ? parseInt(catInput.value) : null;
  if (!catId) {
    alert('Bitte wähle zuerst eine Kategorie aus.');
    return;
  }
  closeModal('modal-budget');
  openBudgetSuggestionModal(catId);
}

// ============================================================================
// BERICHTE & AUSWERTUNGEN (REPORTS) VIEW
// ============================================================================
const UNTERHALT_STORAGE_KEY = 'vaukash_unterhalt_labels';
const LEGACY_UNTERHALT_STORAGE_KEY = 'finanzmanager_unterhalt_labels';
const REPORT_PRESETS_STORAGE_KEY = 'vaukash_report_presets';

function getSavedUnterhaltLabelIds() {
  try {
    const saved = localStorage.getItem(UNTERHALT_STORAGE_KEY) || localStorage.getItem(LEGACY_UNTERHALT_STORAGE_KEY);
    if (saved !== null) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return parsed.map(Number);
    }
  } catch (e) {
    console.warn('Fehler beim Lesen der gespeicherten Unterhalt-Labels:', e);
  }
  return null;
}

function saveUnterhaltLabelIds(ids) {
  try {
    localStorage.setItem(UNTERHALT_STORAGE_KEY, JSON.stringify(ids));
  } catch (e) {
    console.warn('Fehler beim Speichern der Unterhalt-Labels:', e);
  }
}

function getSavedReportPresets() {
  try {
    const raw = localStorage.getItem(REPORT_PRESETS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    console.warn('Fehler beim Laden der Report-Presets:', e);
  }
  return [];
}

function saveReportPresetsToStorage(presets) {
  try {
    localStorage.setItem(REPORT_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch (e) {
    console.warn('Fehler beim Speichern der Report-Presets:', e);
  }
}

async function syncLocalReportPresetsToBackend() {
  try {
    const raw = localStorage.getItem(REPORT_PRESETS_STORAGE_KEY);
    if (!raw) return;
    const localPresets = JSON.parse(raw);
    if (!Array.isArray(localPresets) || localPresets.length === 0) return;

    for (const p of localPresets) {
      if (p && p.name) {
        const exists = (state.reportPresets || []).some(
          existing => existing.name.toLowerCase() === p.name.trim().toLowerCase()
        );
        if (!exists) {
          await fetch('/api/report-presets', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: p.name.trim(),
              label_ids: Array.isArray(p.label_ids) ? p.label_ids : [],
              category_ids: Array.isArray(p.category_ids) ? p.category_ids : []
            })
          });
        }
      }
    }
    // Refresh presets from backend
    const updated = await fetch('/api/report-presets').then(r => r.json());
    if (Array.isArray(updated)) {
      state.reportPresets = updated;
      saveReportPresetsToStorage(updated);
      renderReportPresetSelect();
    }
  } catch (e) {
    console.warn('Fehler bei automatischer Migration der lokalen Report-Presets:', e);
  }
}

async function getReportPresetsFromApi() {
  try {
    const res = await fetch('/api/report-presets');
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        state.reportPresets = data;
        saveReportPresetsToStorage(data);
        return data;
      }
    }
  } catch (e) {
    console.warn('Fehler beim Laden der Report-Presets von der API:', e);
  }
  return getSavedReportPresets();
}

function renderReportPresetSelect() {
  const select = document.getElementById('report-preset-select');
  const deleteBtn = document.getElementById('btn-report-delete-preset');
  if (!select) return;

  const presets = state.reportPresets || [];
  let html = '<option value="">-- Preset wählen --</option>';
  presets.forEach(p => {
    const isSelected = state.activeReportPresetName === p.name ? 'selected' : '';
    html += `<option value="${escapeHtml(p.id)}" ${isSelected}>${escapeHtml(p.name)}</option>`;
  });
  select.innerHTML = html;

  if (deleteBtn) {
    if (state.activeReportPresetName) {
      deleteBtn.classList.remove('hidden');
    } else {
      deleteBtn.classList.add('hidden');
    }
  }
}

function onReportPresetSelected(presetId) {
  if (!presetId) {
    state.activeReportPresetName = '';
    renderReportPresetSelect();
    return;
  }
  const preset = (state.reportPresets || []).find(p => String(p.id) === String(presetId));
  if (!preset) return;

  state.activeReportPresetName = preset.name;
  state.unterhaltLabelIds = Array.isArray(preset.label_ids) ? [...preset.label_ids] : [];
  state.reportCategoryIds = Array.isArray(preset.category_ids) ? [...preset.category_ids] : [];

  saveUnterhaltLabelIds(state.unterhaltLabelIds);
  renderUnterhaltLabelChips();
  renderReportCategoryFilterCheckboxes();
  renderReportCategoryChips();
  renderReportPresetSelect();
  loadUnterhaltView();
}

async function saveReportPresetPrompt() {
  const defaultName = state.activeReportPresetName || '';
  const name = prompt('Bitte einen Namen für das Filter-Preset eingeben:', defaultName);
  if (!name || !name.trim()) return;

  const cleanName = name.trim();
  const labelIds = state.unterhaltLabelIds ? [...state.unterhaltLabelIds] : [];
  const categoryIds = state.reportCategoryIds ? [...state.reportCategoryIds] : [];

  try {
    const res = await fetch('/api/report-presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        label_ids: labelIds,
        category_ids: categoryIds
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast && showToast(err.error || 'Fehler beim Speichern', 'error');
      return;
    }
    const saved = await res.json();
    
    // Refresh presets from API
    const updated = await fetch('/api/report-presets').then(r => r.json());
    state.reportPresets = updated;
    saveReportPresetsToStorage(updated);

    state.activeReportPresetName = cleanName;
    renderReportPresetSelect();
    showToast && showToast(`Preset „${cleanName}“ gespeichert`, 'success');
  } catch (e) {
    console.error('Fehler beim Speichern des Report-Presets:', e);
    showToast && showToast('Fehler beim Speichern des Presets', 'error');
  }
}

async function deleteCurrentReportPreset() {
  if (!state.activeReportPresetName) return;
  if (!confirm(`Soll das Preset „${state.activeReportPresetName}“ wirklich gelöscht werden?`)) return;

  const preset = (state.reportPresets || []).find(p => p.name === state.activeReportPresetName);
  if (preset && preset.id) {
    try {
      const res = await fetch(`/api/report-presets/${preset.id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast && showToast('Fehler beim Löschen des Presets auf dem Server', 'error');
      }
    } catch (e) {
      console.error('Fehler beim Löschen des Presets:', e);
    }
  }

  // Update local presets
  let presets = (state.reportPresets || []).filter(p => p.name !== state.activeReportPresetName);
  state.reportPresets = presets;
  saveReportPresetsToStorage(presets);
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  showToast && showToast('Preset gelöscht', 'info');
}

function resetReportFilters() {
  state.unterhaltLabelIds = [];
  state.reportCategoryIds = [];
  state.activeReportPresetName = '';
  saveUnterhaltLabelIds([]);
  renderUnterhaltLabelChips();
  renderReportCategoryFilterCheckboxes();
  renderReportCategoryChips();
  renderReportPresetSelect();
  loadUnterhaltView();
}

function changeUnterhaltMonth(delta) {
  if (!state.unterhaltDate) {
    const d = new Date();
    d.setDate(1);
    state.unterhaltDate = d;
  }
  const d = new Date(state.unterhaltDate);
  d.setDate(1);
  d.setMonth(d.getMonth() + delta);
  state.unterhaltDate = d;
  loadUnterhaltView();
}

function resetUnterhaltMonthToPrevious() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  state.unterhaltDate = d;
  loadUnterhaltView();
}

function resetUnterhaltMonthToCurrent() {
  const d = new Date();
  d.setDate(1);
  state.unterhaltDate = d;
  loadUnterhaltView();
}

function toggleUnterhaltLabel(id) {
  const numId = Number(id);
  if (!state.unterhaltLabelIds) state.unterhaltLabelIds = [];
  if (state.unterhaltLabelIds.includes(numId)) {
    state.unterhaltLabelIds = state.unterhaltLabelIds.filter(x => x !== numId);
  } else {
    state.unterhaltLabelIds.push(numId);
  }
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  saveUnterhaltLabelIds(state.unterhaltLabelIds);
  renderUnterhaltLabelChips();
  loadUnterhaltView();
}

function selectAllUnterhaltLabels() {
  state.unterhaltLabelIds = state.labels.map(l => l.id);
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  saveUnterhaltLabelIds(state.unterhaltLabelIds);
  renderUnterhaltLabelChips();
  loadUnterhaltView();
}

function clearAllUnterhaltLabels() {
  state.unterhaltLabelIds = [];
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  saveUnterhaltLabelIds(state.unterhaltLabelIds);
  renderUnterhaltLabelChips();
  loadUnterhaltView();
}

function renderUnterhaltLabelChips() {
  const container = document.getElementById('unterhalt-label-chips');
  if (!container) return;

  if (!state.labels || state.labels.length === 0) {
    container.innerHTML = '<span class="text-xs text-slate-400">Keine Labels angelegt. Unter „Konten & Labels“ können Labels hinzugefügt werden.</span>';
    return;
  }

  const activeIds = state.unterhaltLabelIds || [];
  container.innerHTML = state.labels.map(l => {
    const isChecked = activeIds.includes(l.id);
    return `
      <button type="button" onclick="toggleUnterhaltLabel(${l.id})" class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer select-none ${
        isChecked 
          ? 'bg-purple-600 text-white border-purple-600 shadow-xs' 
          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
      }">
        <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${isChecked ? '#ffffff' : l.color}"></span>
        <span>${escapeHtml(l.name)}</span>
        ${isChecked ? '<i data-lucide="check" class="w-3.5 h-3.5 ml-0.5"></i>' : ''}
      </button>
    `;
  }).join('');

  refreshIcons();
}

// Category filter functions for Reports
function toggleReportCategoryDropdown(e) {
  closeQuickPopovers();
  if (e) e.stopPropagation();
  const pop = document.getElementById('popover-report-categories');
  if (pop) {
    pop.classList.toggle('hidden');
    if (!pop.classList.contains('hidden')) {
      renderReportCategoryFilterCheckboxes();
      setTimeout(() => {
        const searchInput = document.getElementById('report-category-filter-search');
        if (searchInput) searchInput.focus();
      }, 50);
    }
  }
  refreshIcons();
}

function renderReportCategoryFilterCheckboxes() {
  const container = document.getElementById('report-category-checkboxes-list');
  if (!container) return;

  const searchInput = document.getElementById('report-category-filter-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const parents = (state.categories || []).filter(c => !c.parent_id);
  const childrenMap = {};
  (state.categories || []).filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  const selectedCatIds = state.reportCategoryIds || [];
  const isNoneChecked = selectedCatIds.includes('none');

  let html = '';
  if (!query || 'ohne kategorie'.includes(query) || 'keine'.includes(query)) {
    html += `
      <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer">
        <input type="checkbox" value="none" ${isNoneChecked ? 'checked' : ''} onchange="onReportCategoryFilterCheckboxChange(this)" class="rounded text-purple-600 focus:ring-0">
        <span class="text-slate-700">[!] Ohne Kategorie</span>
      </label>
    `;
  }

  parents.forEach(p => {
    const children = childrenMap[p.id] || [];
    const parentMatches = !query || p.name.toLowerCase().includes(query);
    const matchingChildren = children.filter(c => !query || c.name.toLowerCase().includes(query));

    if (parentMatches || matchingChildren.length > 0) {
      const isParentChecked = selectedCatIds.includes(String(p.id));
      html += `
        <div class="py-1">
          <label class="flex items-center gap-2 p-1 hover:bg-slate-50 rounded font-semibold text-slate-800 cursor-pointer">
            <input type="checkbox" value="${p.id}" ${isParentChecked ? 'checked' : ''} onchange="onReportCategoryFilterCheckboxChange(this)" class="rounded text-purple-600 focus:ring-0">
            <span>${escapeHtml(p.name)}</span>
          </label>
      `;

      const displayChildren = parentMatches && !query ? children : (query ? matchingChildren : children);
      if (displayChildren.length > 0) {
        html += `<div class="pl-5 space-y-1">`;
        displayChildren.forEach(c => {
          const isChildChecked = selectedCatIds.includes(String(c.id));
          html += `
            <label class="flex items-center gap-2 p-1 hover:bg-slate-50 rounded text-slate-600 cursor-pointer">
              <input type="checkbox" value="${c.id}" ${isChildChecked ? 'checked' : ''} onchange="onReportCategoryFilterCheckboxChange(this)" class="rounded text-purple-600 focus:ring-0">
              <span>${escapeHtml(c.name)}</span>
            </label>
          `;
        });
        html += `</div>`;
      }
      html += `</div>`;
    }
  });

  container.innerHTML = html;
  refreshIcons();
}

function onReportCategoryFilterCheckboxChange(cb) {
  const val = cb.value;
  if (!state.reportCategoryIds) state.reportCategoryIds = [];
  if (cb.checked) {
    if (!state.reportCategoryIds.includes(val)) {
      state.reportCategoryIds.push(val);
    }
  } else {
    state.reportCategoryIds = state.reportCategoryIds.filter(x => x !== val);
  }
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  renderReportCategoryChips();
  loadUnterhaltView();
}

function selectAllReportCategories(all = true) {
  if (all) {
    const ids = ['none'];
    (state.categories || []).forEach(c => ids.push(String(c.id)));
    state.reportCategoryIds = ids;
  } else {
    state.reportCategoryIds = [];
  }
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  renderReportCategoryFilterCheckboxes();
  renderReportCategoryChips();
  loadUnterhaltView();
}

function clearAllReportCategories() {
  selectAllReportCategories(false);
}

function removeReportCategoryFilter(catId) {
  state.reportCategoryIds = (state.reportCategoryIds || []).filter(x => x !== String(catId));
  state.activeReportPresetName = '';
  renderReportPresetSelect();
  renderReportCategoryFilterCheckboxes();
  renderReportCategoryChips();
  loadUnterhaltView();
}

function renderReportCategoryChips() {
  const container = document.getElementById('report-category-chips');
  const triggerLabel = document.getElementById('label-report-selected-categories');
  const selected = state.reportCategoryIds || [];

  if (triggerLabel) {
    if (selected.length === 0) {
      triggerLabel.textContent = 'Alle Kategorien (Kein Filter)';
    } else {
      triggerLabel.textContent = `${selected.length} Kategorie${selected.length === 1 ? '' : 'n'} gefiltert`;
    }
  }

  if (!container) return;
  if (selected.length === 0) {
    container.innerHTML = '<span class="text-[11px] text-slate-400">Keine Einschränkung (alle Kategorien eingeschlossen)</span>';
    return;
  }

  let html = '';
  selected.forEach(id => {
    let name = '';
    if (id === 'none') {
      name = 'Ohne Kategorie';
    } else {
      const cat = (state.categories || []).find(c => String(c.id) === String(id));
      name = cat ? cat.name : `Kat. #${id}`;
    }
    html += `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-100 text-purple-800 text-[11px] font-medium">
        <span>${escapeHtml(name)}</span>
        <button type="button" onclick="removeReportCategoryFilter('${id}')" class="hover:text-purple-950 font-bold ml-0.5">×</button>
      </span>
    `;
  });
  container.innerHTML = html;
}

async function loadUnterhaltView() {
  if (state.unterhaltLabelIds === null || state.unterhaltLabelIds === undefined) {
    const saved = getSavedUnterhaltLabelIds();
    state.unterhaltLabelIds = saved !== null ? saved : [];
  }

  if (!state.reportPresets || state.reportPresets.length === 0) {
    await getReportPresetsFromApi();
  }
  // Auto-sync existing local presets from this browser to DB if any
  syncLocalReportPresetsToBackend();

  renderUnterhaltLabelChips();
  renderReportCategoryChips();
  renderReportPresetSelect();

  const startDate = state.filters.start_date || '';
  const endDate = state.filters.end_date || '';

  const labelSummaryEl = document.getElementById('unterhalt-labels-summary');
  if (labelSummaryEl) {
    const activeLabelNames = (state.unterhaltLabelIds || []).map(id => state.labels.find(l => l.id === id)?.name || id);
    const activeCatCount = (state.reportCategoryIds || []).length;
    const parts = [];
    if (activeLabelNames.length > 0) parts.push(`Labels: ${activeLabelNames.join(', ')}`);
    if (activeCatCount > 0) parts.push(`${activeCatCount} Kategorie(n)`);
    if (parts.length === 0) {
      labelSummaryEl.textContent = 'Alle Umsätze (keine Filter)';
      labelSummaryEl.title = 'Alle Umsätze (keine Filter)';
    } else {
      const summaryText = parts.join(' | ');
      labelSummaryEl.textContent = summaryText;
      labelSummaryEl.title = summaryText;
    }
  }

  try {
    const params = new URLSearchParams();
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (state.unterhaltLabelIds && state.unterhaltLabelIds.length > 0) {
      params.set('label_ids', state.unterhaltLabelIds.join(','));
    }
    if (state.reportCategoryIds && state.reportCategoryIds.length > 0) {
      params.set('category_ids', state.reportCategoryIds.join(','));
    }

    const res = await fetch(`/api/reports?${params.toString()}`).then(r => r.json());
    window._unterhaltData = res;
    renderUnterhaltTable(res, false);
  } catch (err) {
    console.error('Fehler beim Laden der Berichtsdaten:', err);
  }
}

function getReportDateRangeString() {
  const start = state.filters.start_date;
  const end = state.filters.end_date;
  if (start && end) {
    if (start === end) return formatDate(start);
    return `${formatDate(start)} - ${formatDate(end)}`;
  } else if (start) {
    return `ab ${formatDate(start)}`;
  } else if (end) {
    return `bis ${formatDate(end)}`;
  }
  return 'Gesamter Zeitraum';
}

function renderUnterhaltTable(data, noFilters = false) {
  const sumEl = document.getElementById('unterhalt-sum-total');
  const countEl = document.getElementById('unterhalt-count-total');
  const catCountEl = document.getElementById('unterhalt-cat-count');
  const tbody = document.getElementById('unterhalt-categories-tbody');
  const tfoot = document.getElementById('unterhalt-categories-tfoot');
  const emptyState = document.getElementById('unterhalt-empty-state');
  const emptyTitle = document.getElementById('unterhalt-empty-title');
  const emptyDesc = document.getElementById('unterhalt-empty-desc');
  const tableEl = document.getElementById('unterhalt-table');
  const exportBtn = document.getElementById('btn-unterhalt-pdf');
  const exportCsvBtn = document.getElementById('btn-unterhalt-csv');

  const totalAmount = data ? (data.total_amount || 0) : 0;
  const totalCount = data ? (data.total_count || 0) : 0;
  const categories = (data && data.categories) ? data.categories : [];

  if (sumEl) sumEl.textContent = formatCurrency(totalAmount);
  if (countEl) countEl.textContent = `${totalCount} Buchung${totalCount === 1 ? '' : 'en'}`;
  if (catCountEl) catCountEl.textContent = `${categories.length} Kategorie${categories.length === 1 ? '' : 'n'}`;

  if (categories.length === 0) {
    const periodText = getReportDateRangeString();

    if (emptyState) {
      emptyState.classList.remove('hidden');
      if (emptyTitle) emptyTitle.textContent = 'Keine Buchungen gefunden';
      if (emptyDesc) emptyDesc.textContent = `Für den Zeitraum ${periodText} wurden keine passenden Buchungen gefunden.`;
    }
    if (tbody) tbody.innerHTML = '';
    if (tfoot) tfoot.innerHTML = '';
    if (tableEl) tableEl.classList.add('hidden');
    if (exportBtn) exportBtn.disabled = true;
    if (exportCsvBtn) exportCsvBtn.disabled = true;
    refreshIcons();
    return;
  }

  if (emptyState) emptyState.classList.add('hidden');
  if (tableEl) tableEl.classList.remove('hidden');
  if (exportBtn) exportBtn.disabled = false;
  if (exportCsvBtn) exportCsvBtn.disabled = false;

  // Render Table Rows
  if (tbody) {
    tbody.innerHTML = categories.map((cat, idx) => `
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="py-3 px-4 text-center">
          <span class="w-8 h-8 rounded-xl inline-flex items-center justify-center text-white shadow-xs" style="background-color: ${cat.color}">
            <i data-lucide="${cat.icon || 'tag'}" class="w-4 h-4"></i>
          </span>
        </td>
        <td class="py-3 px-4">
          <div class="font-bold text-slate-800 text-sm md:text-base">${escapeHtml(cat.display_name)}</div>
          ${cat.parent_name ? `<div class="text-[11px] text-slate-400">Hauptkategorie: ${escapeHtml(cat.parent_name)}</div>` : ''}
        </td>
        <td class="py-3 px-4 text-center">
          <span class="badge bg-slate-100 text-slate-700 font-semibold text-xs">${cat.count} Buchung${cat.count === 1 ? '' : 'en'}</span>
        </td>
        <td class="py-3 px-4 text-right">
          <span class="font-bold text-slate-900 text-sm md:text-base">${formatCurrency(cat.total_amount)}</span>
        </td>
        <td class="py-3 px-4 text-center">
          <button type="button" onclick="toggleUnterhaltCategoryDetail(${idx})" class="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 transition-colors inline-flex items-center gap-1 text-xs">
            <span id="detail-btn-text-${idx}">Details</span>
            <i data-lucide="chevron-down" id="detail-chevron-${idx}" class="w-3.5 h-3.5 transition-transform duration-200"></i>
          </button>
        </td>
      </tr>
      <tr id="unterhalt-detail-row-${idx}" class="hidden bg-slate-50/80">
        <td colspan="5" class="p-3 md:p-4">
          <div class="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-100/80 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th class="py-2 px-3 w-24">Datum</th>
                  <th class="py-2 px-3">Empfänger & Verwendungszweck</th>
                  <th class="py-2 px-3 w-36">Konto</th>
                  <th class="py-2 px-3 w-36">Labels</th>
                  <th class="py-2 px-3 text-right w-28">Betrag</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100">
                ${(cat.transactions || []).map(tx => `
                  <tr class="hover:bg-slate-50">
                    <td class="py-2 px-3 font-medium text-slate-600 whitespace-nowrap">${formatDate(tx.date)}</td>
                    <td class="py-2 px-3">
                      <div class="font-semibold text-slate-800">${escapeHtml(tx.payee || tx.purpose || 'Ohne Empfänger')}</div>
                      ${tx.payee && tx.purpose ? `<div class="text-[11px] text-slate-400 line-clamp-1">${escapeHtml(tx.purpose)}</div>` : ''}
                    </td>
                    <td class="py-2 px-3 text-slate-600">${escapeHtml(tx.account_name || '-')}</td>
                    <td class="py-2 px-3">
                      <div class="flex flex-wrap gap-1">
                        ${(tx.labels || []).map(l => `<span class="badge text-[10px]" style="background-color: ${l.color}20; color: ${l.color}">${escapeHtml(l.name)}</span>`).join('')}
                      </div>
                    </td>
                    <td class="py-2 px-3 text-right font-bold text-slate-900">${formatCurrency(tx.cost)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </td>
      </tr>
    `).join('');
  }

  // Render Gesamtsumme Table Footer
  if (tfoot) {
    tfoot.innerHTML = `
      <tr class="bg-purple-50/80 text-purple-950 font-bold border-t-2 border-purple-200">
        <td class="py-3.5 px-4 text-center">
          <i data-lucide="calculator" class="w-5 h-5 text-purple-600 inline"></i>
        </td>
        <td class="py-3.5 px-4 text-sm md:text-base font-extrabold uppercase tracking-wide">
          Gesamtsumme
        </td>
        <td class="py-3.5 px-4 text-center font-bold text-slate-700">
          ${totalCount} Buchung${totalCount === 1 ? '' : 'en'} in ${categories.length} Kategorie${categories.length === 1 ? '' : 'n'}
        </td>
        <td class="py-3.5 px-4 text-right font-black text-base md:text-lg text-purple-700">
          ${formatCurrency(totalAmount)}
        </td>
        <td></td>
      </tr>
    `;
  }

  refreshIcons();
}

function toggleUnterhaltCategoryDetail(idx) {
  const row = document.getElementById(`unterhalt-detail-row-${idx}`);
  const chevron = document.getElementById(`detail-chevron-${idx}`);
  const btnText = document.getElementById(`detail-btn-text-${idx}`);
  if (!row) return;

  const isHidden = row.classList.contains('hidden');
  row.classList.toggle('hidden', !isHidden);
  if (chevron) chevron.classList.toggle('rotate-180', isHidden);
  if (btnText) btnText.textContent = isHidden ? 'Schließen' : 'Details';
}

let unterhaltAllExpanded = false;
function toggleAllUnterhaltDetails() {
  unterhaltAllExpanded = !unterhaltAllExpanded;
  const data = window._unterhaltData;
  if (!data || !data.categories) return;

  data.categories.forEach((_, idx) => {
    const row = document.getElementById(`unterhalt-detail-row-${idx}`);
    const chevron = document.getElementById(`detail-chevron-${idx}`);
    const btnText = document.getElementById(`detail-btn-text-${idx}`);
    if (row) row.classList.toggle('hidden', !unterhaltAllExpanded);
    if (chevron) chevron.classList.toggle('rotate-180', unterhaltAllExpanded);
    if (btnText) btnText.textContent = unterhaltAllExpanded ? 'Schließen' : 'Details';
  });

  const btnTextEl = document.getElementById('btn-toggle-all-unterhalt-text');
  if (btnTextEl) {
    btnTextEl.textContent = unterhaltAllExpanded ? 'Alle Buchungen einklappen' : 'Alle Buchungen aufklappen';
  }
}

function getReportFileBaseName(year, month) {
  let periodStr = '';
  if (state.filters.start_date && state.filters.end_date) {
    periodStr = `${state.filters.start_date}_bis_${state.filters.end_date}`;
  } else if (state.filters.start_date) {
    periodStr = `ab_${state.filters.start_date}`;
  } else if (state.filters.end_date) {
    periodStr = `bis_${state.filters.end_date}`;
  } else if (year !== undefined && month !== undefined) {
    periodStr = `${year}_${String(month + 1).padStart(2, '0')}`;
  } else {
    periodStr = 'gesamt';
  }

  const presetName = state.activeReportPresetName ? state.activeReportPresetName.trim() : '';
  if (presetName) {
    const sanitizedPreset = presetName.replace(/[/\\?%*:|"<>]/g, '_').trim();
    return `${sanitizedPreset}_${periodStr}`;
  }
  return `Bericht_${periodStr}`;
}

function exportUnterhaltCSV() {
  if (!window._unterhaltData || !window._unterhaltData.transactions || window._unterhaltData.transactions.length === 0) {
    alert('Keine Buchungsdaten für den ausgewählten Zeitraum vorhanden.');
    return;
  }

  const data = window._unterhaltData;
  const filename = `${getReportFileBaseName()}.csv`;

  const headers = ['Datum', 'Kategorie', 'Hauptkategorie', 'Empfänger', 'Verwendungszweck', 'Konto', 'Labels', 'Betrag'];
  const rows = data.transactions.map(t => [
    t.date || '',
    t.category_name || 'Ohne Kategorie',
    t.parent_category_name || '',
    t.payee || '',
    t.purpose || '',
    t.account_name || '',
    t.labels_str || '',
    (typeof t.cost === 'number' ? t.cost.toFixed(2).replace('.', ',') : (t.cost || '0,00'))
  ]);

  const escapeCsvCell = (val) => {
    const str = String(val == null ? '' : val);
    if (str.includes(';') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const csvContent = '\uFEFF' + [
    headers.map(escapeCsvCell).join(';'),
    ...rows.map(r => r.map(escapeCsvCell).join(';'))
  ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function exportUnterhaltPDF() {
  if (!window._unterhaltData || !window._unterhaltData.categories || window._unterhaltData.categories.length === 0) {
    alert('Keine Buchungsdaten für den ausgewählten Zeitraum vorhanden.');
    return;
  }

  const data = window._unterhaltData;
  const periodText = getReportDateRangeString();

  const activeLabelNames = (state.unterhaltLabelIds || [])
    .map(id => state.labels.find(l => l.id === id)?.name)
    .filter(Boolean)
    .join(', ') || 'Keine / Alle';

  const jsPDFClass = (window.jspdf && window.jspdf.jsPDF) ? window.jspdf.jsPDF : window.jsPDF;
  if (!jsPDFClass) {
    window.print();
    return;
  }

  const doc = new jsPDFClass({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const primaryColor = [126, 34, 206]; // purple-700
  const slateHeader = [71, 85, 105];   // slate-600
  const darkText = [30, 41, 59];       // slate-800
  const mutedText = [100, 116, 139];   // slate-500

  const reportTitle = (state.activeReportPresetName && state.activeReportPresetName.trim()) 
    ? state.activeReportPresetName.trim() 
    : 'Berichte & Auswertungen';

  // Document Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(20);
  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.text(reportTitle, 14, 20);

  // Subtitle / Period
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(darkText[0], darkText[1], darkText[2]);
  doc.text(`Zeitraum: ${periodText}`, 14, 28);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(darkText[0], darkText[1], darkText[2]);
  doc.text(`Berücksichtigte Labels: ${activeLabelNames}`, 14, 34);

  const nowStr = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  doc.setFontSize(9);
  doc.setTextColor(mutedText[0], mutedText[1], mutedText[2]);
  doc.text(`Erstellt am: ${nowStr} | VauKash`, 14, 40);

  // Summary Banner Box
  doc.setFillColor(245, 243, 255); // purple-50
  doc.setDrawColor(216, 180, 254); // purple-300
  doc.roundedRect(14, 44, 182, 16, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(darkText[0], darkText[1], darkText[2]);
  doc.text('Gesamtsumme:', 18, 54);

  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.setFontSize(13);
  doc.text(formatCurrency(data.total_amount), 55, 54);

  // Table 1: Categories Summary
  const catRows = data.categories.map((c, i) => [
    `${i + 1}`,
    c.display_name,
    `${c.count}`,
    formatCurrency(c.total_amount)
  ]);

  if (typeof doc.autoTable === 'function') {
    doc.autoTable({
      startY: 64,
      head: [['#', 'Kategorie', 'Buchungen', 'Summe']],
      body: catRows,
      foot: [
        [
          { content: '', styles: { halign: 'center' } },
          { content: 'Gesamtsumme', styles: { fontStyle: 'bold' } },
          { content: `${data.total_count}`, styles: { halign: 'center', fontStyle: 'bold' } },
          { content: formatCurrency(data.total_amount), styles: { halign: 'right', fontStyle: 'bold' } }
        ]
      ],
      theme: 'grid',
      headStyles: {
        fillColor: primaryColor,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 9.5
      },
      footStyles: {
        fillColor: [243, 232, 255], // purple-100
        textColor: primaryColor,
        fontStyle: 'bold',
        fontSize: 10
      },
      styles: {
        font: 'helvetica',
        fontSize: 9,
        cellPadding: 3
      },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 110 },
        2: { cellWidth: 26, halign: 'center' },
        3: { cellWidth: 36, halign: 'right' }
      }
    });

    // Table 2: Detailed Transactions Proof
    const detailStartY = doc.lastAutoTable.finalY + 10;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(darkText[0], darkText[1], darkText[2]);
    doc.text('Einzelnachweis der Buchungen', 14, detailStartY);

    const txRows = data.transactions.map(t => [
      formatDate(t.date),
      t.category_name || 'Ohne Kategorie',
      (t.payee ? t.payee + (t.purpose ? ` - ${t.purpose}` : '') : (t.purpose || '-')),
      t.account_name || '-',
      t.labels_str || '-',
      formatCurrency(t.cost)
    ]);

    doc.autoTable({
      startY: detailStartY + 4,
      showFoot: 'lastPage',
      head: [['Datum', 'Kategorie', 'Empfänger / Verwendungszweck', 'Konto', 'Labels', 'Betrag']],
      body: txRows,
      foot: [
        [
          { content: '', colSpan: 2 },
          { content: 'Gesamtsumme', styles: { fontStyle: 'bold' } },
          { content: '', colSpan: 2 },
          { content: formatCurrency(data.total_amount), styles: { halign: 'right', fontStyle: 'bold' } }
        ]
      ],
      theme: 'striped',
      headStyles: {
        fillColor: slateHeader,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8.5
      },
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 9
      },
      styles: {
        font: 'helvetica',
        fontSize: 8,
        cellPadding: 2.5,
        overflow: 'linebreak'
      },
      columnStyles: {
        0: { cellWidth: 20 },
        1: { cellWidth: 32 },
        2: { cellWidth: 62 },
        3: { cellWidth: 26 },
        4: { cellWidth: 22 },
        5: { cellWidth: 20, halign: 'right' }
      },
      didDrawPage: function(pageData) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(148, 163, 184);
        doc.text(
          `VauKash | ${reportTitle} ${periodText} | Seite ${pageData.pageNumber}`,
          doc.internal.pageSize.width / 2,
          doc.internal.pageSize.height - 8,
          { align: 'center' }
        );
      }
    });
  }

  const filename = `${getReportFileBaseName()}.pdf`;
  doc.save(filename);
}

// ============================================================================
// TRANSACTION EDIT / CREATE MODAL
// ============================================================================
let currentEditingTx = null;

function onSourceAccountChanged() {
  const isTransfer = document.getElementById('tx-input-transfer')?.checked;
  if (isTransfer) {
    populateTransferAccountSelect();
  }
}

function toggleTransferFields() {
  const isTransfer = document.getElementById('tx-input-transfer')?.checked;
  const section = document.getElementById('tx-transfer-section');
  if (section) section.classList.toggle('hidden', !isTransfer);

  if (isTransfer) {
    populateTransferAccountSelect(currentEditingTx ? currentEditingTx.transfer_account_id : null);
    if (!currentEditingTx || !currentEditingTx.transfer_tx_id) {
      const counterpartCheck = document.getElementById('label-create-counterpart');
      if (counterpartCheck) counterpartCheck.classList.remove('hidden');
      document.getElementById('tx-input-create-counterpart').checked = true;
    }
    const catSelect = document.getElementById('tx-input-category');
    if (catSelect && !catSelect.value) {
      const transferCat = state.categories.find(c => c.is_transfer || c.name.toLowerCase().includes('umbuchung'));
      if (transferCat) catSelect.value = transferCat.id;
    }
  }
}

function toggleRecurrenceFields() {
  const isRec = document.getElementById('tx-input-is-recurring')?.checked;
  const section = document.getElementById('tx-recurrence-section');
  if (section) section.classList.toggle('hidden', !isRec);
}

function populateTransferAccountSelect(selectedTransferAccId = null) {
  const select = document.getElementById('tx-input-transfer-account');
  if (!select) return;

  const currentAccId = document.getElementById('tx-input-account').value;
  const otherAccounts = state.accounts.filter(a => String(a.id) !== String(currentAccId));

  select.innerHTML = '<option value="">Gegenkonto auswählen...</option>' + 
    otherAccounts.map(a => `<option value="${a.id}" ${String(a.id) === String(selectedTransferAccId) ? 'selected' : ''}>${escapeHtml(a.name)} (${formatCurrency(a.current_balance)})</option>`).join('');

  if (selectedTransferAccId) {
    select.value = selectedTransferAccId;
  }
}

function renderModalLabelsContainer(selectedLabelIds = []) {
  const container = document.getElementById('tx-input-labels-container');
  container.innerHTML = state.labels.map(l => {
    const isChecked = selectedLabelIds.includes(l.id);
    return `
      <label class="cursor-pointer">
        <input type="checkbox" name="tx_labels" value="${l.id}" ${isChecked ? 'checked' : ''} class="hidden peer">
        <span class="badge peer-checked:ring-2 peer-checked:ring-offset-1 transition-all select-none" style="background-color: ${l.color}20; color: ${l.color}; --tw-ring-color: ${l.color}">
          ${escapeHtml(l.name)}
        </span>
      </label>
    `;
  }).join('');
}

async function getTransactionById(id) {
  if (state.currentTransactions && state.currentTransactions.length > 0) {
    const found = state.currentTransactions.find(t => t.id === id);
    if (found) return found;
  }
  try {
    const res = await fetch(`/api/transactions/${id}`);
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('Fehler beim Abrufen der Transaktion:', err);
  }
  return null;
}

async function editTransaction(id) {
  try {
    const tx = await getTransactionById(id);
    if (!tx) {
      alert('Buchung konnte nicht gefunden werden.');
      return;
    }
    currentEditingTx = tx;

    document.getElementById('modal-tx-title').textContent = 'Buchung bearbeiten';
    document.getElementById('tx-edit-id').value = currentEditingTx.id;
    document.getElementById('tx-input-account').value = currentEditingTx.account_id;
    document.getElementById('tx-input-date').value = currentEditingTx.date;
    document.getElementById('tx-input-amount').value = parseFloat(currentEditingTx.amount || 0).toFixed(2);
    document.getElementById('tx-input-payee').value = currentEditingTx.payee || '';
    document.getElementById('tx-input-purpose').value = currentEditingTx.purpose || '';
    document.getElementById('tx-input-category').value = currentEditingTx.category_id || '';
    setCategoryPickerValue('tx', currentEditingTx.category_id || '');
    
    const isTrans = Boolean(currentEditingTx.is_transfer);
    document.getElementById('tx-input-transfer').checked = isTrans;
    toggleTransferFields();
    if (isTrans) {
      populateTransferAccountSelect(currentEditingTx.transfer_account_id);
      const counterpartCheck = document.getElementById('label-create-counterpart');
      if (counterpartCheck) {
        if (currentEditingTx.transfer_tx_id) {
          counterpartCheck.classList.add('hidden');
          document.getElementById('tx-input-create-counterpart').checked = false;
        } else {
          counterpartCheck.classList.remove('hidden');
          document.getElementById('tx-input-create-counterpart').checked = true;
        }
      }
    } else {
      document.getElementById('tx-input-create-counterpart').checked = true;
      document.getElementById('label-create-counterpart')?.classList.remove('hidden');
    }

    document.getElementById('tx-input-is-recurring').checked = Boolean(currentEditingTx.is_recurring);
    document.getElementById('tx-input-recurrence-interval').value = currentEditingTx.recurrence_interval || 'monthly';
    toggleRecurrenceFields();

    const activeLabelIds = (currentEditingTx.labels || []).map(l => l.id);
    renderModalLabelsContainer(activeLabelIds);

    await populateAmortizationInstallmentSelect(currentEditingTx.amortization_installment_id || null);

    const notesInput = document.getElementById('tx-input-notes');
    if (notesInput) {
      notesInput.value = currentEditingTx.notes || '';
    }
    updateTxNotesCount();

    // Payee info box & Order link
    const payeeBox = document.getElementById('tx-payee-info-box');
    const payeeNameEl = document.getElementById('tx-payee-info-name');
    const payeeLinkWrapper = document.getElementById('tx-payee-order-link-wrapper');
    if (payeeBox) {
      if (currentEditingTx.payee_name) {
        payeeBox.classList.remove('hidden');
        if (payeeNameEl) payeeNameEl.textContent = currentEditingTx.payee_name;
        if (payeeLinkWrapper) {
          if (currentEditingTx.order_url) {
            payeeLinkWrapper.innerHTML = `
              <a href="${escapeHtml(currentEditingTx.order_url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 font-semibold transition-colors">
                <i data-lucide="external-link" class="w-3.5 h-3.5 text-amber-700"></i>
                <span>Bestellung ansehen (${escapeHtml(currentEditingTx.order_id || '')})</span>
              </a>
            `;
          } else {
            payeeLinkWrapper.innerHTML = '';
          }
        }
      } else {
        payeeBox.classList.add('hidden');
        if (payeeNameEl) payeeNameEl.textContent = '';
        if (payeeLinkWrapper) payeeLinkWrapper.innerHTML = '';
      }
    }

    document.getElementById('btn-create-rule-from-tx').classList.remove('hidden');

    openModal('modal-transaction');
  } catch (err) {
    console.error(err);
  }
}

async function saveTransaction(e) {
  e.preventDefault();
  const editId = document.getElementById('tx-edit-id').value;

  const selectedLabels = Array.from(document.querySelectorAll('input[name="tx_labels"]:checked'))
    .map(cb => parseInt(cb.value));

  const isTransfer = document.getElementById('tx-input-transfer').checked ? 1 : 0;
  const transferAccountId = document.getElementById('tx-input-transfer-account').value ? parseInt(document.getElementById('tx-input-transfer-account').value) : null;
  const createCounterpart = document.getElementById('tx-input-create-counterpart').checked;
  const notes = (document.getElementById('tx-input-notes')?.value || '').trim();

  if (notes.length > 255) {
    alert('Notiz darf maximal 255 Zeichen lang sein.');
    return;
  }

  const payload = {
    account_id: parseInt(document.getElementById('tx-input-account').value),
    date: document.getElementById('tx-input-date').value,
    amount: parseFloat(document.getElementById('tx-input-amount').value),
    payee: document.getElementById('tx-input-payee').value,
    purpose: document.getElementById('tx-input-purpose').value,
    notes: notes,
    category_id: document.getElementById('tx-input-category').value ? parseInt(document.getElementById('tx-input-category').value) : null,
    is_transfer: isTransfer,
    transfer_account_id: transferAccountId,
    create_counterpart: createCounterpart,
    is_recurring: document.getElementById('tx-input-is-recurring').checked ? 1 : 0,
    recurrence_interval: document.getElementById('tx-input-recurrence-interval').value,
    labels: selectedLabels,
    amortization_installment_id: document.getElementById('tx-input-amortization-installment')?.value ? parseInt(document.getElementById('tx-input-amortization-installment').value) : null
  };

  try {
    if (editId) {
      await fetch(`/api/transactions/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch('/api/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    closeModal('modal-transaction');
    await loadMetadata();
    if (state.currentView === 'transactions') loadTransactions(state.filters.page);
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Speichern: ' + err.message);
  }
}

async function deleteTransaction(id) {
  if (!confirm('Buchung wirklich löschen?')) return;
  await fetch(`/api/transactions/${id}`, { method: 'DELETE' });
  await loadMetadata();
  if (state.currentView === 'transactions') loadTransactions(state.filters.page);
  if (state.currentView === 'dashboard') loadDashboard();
}

async function unsplitTransaction(splitParentIdOrTxId) {
  if (!confirm('Möchtest du diese Aufteilung wirklich rückgängig machen? Alle Teilbuchungen werden gelöscht und die Originalbuchung wiederhergestellt.')) {
    return;
  }
  try {
    const res = await fetch('/api/transactions/unsplit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ split_parent_id: splitParentIdOrTxId })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Fehler beim Wiederherstellen der Originalbuchung');
      return;
    }
    await loadMetadata();
    if (state.currentView === 'transactions') loadTransactions(state.filters.page);
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

function toggleSplitSubrows(parentId, btnEl) {
  const rows = document.querySelectorAll(`[data-split-parent="${parentId}"]`);
  let isCurrentlyHidden = false;
  rows.forEach(r => {
    if (r.classList.contains('hidden')) {
      r.classList.remove('hidden');
      isCurrentlyHidden = true;
    } else {
      r.classList.add('hidden');
    }
  });
  if (btnEl) {
    const icon = btnEl.querySelector('i');
    if (icon) {
      if (isCurrentlyHidden) {
        btnEl.setAttribute('data-expanded', 'true');
        icon.setAttribute('data-lucide', 'chevron-down');
      } else {
        btnEl.setAttribute('data-expanded', 'false');
        icon.setAttribute('data-lucide', 'chevron-right');
      }
      refreshIcons();
    }
  }
}

// ============================================================================
// SPLIT TRANSACTION FEATURE
// ============================================================================
async function splitTransaction(id) {
  try {
    const tx = await getTransactionById(id);
    if (!tx) {
      alert('Buchung konnte nicht gefunden werden.');
      return;
    }

    const parts = [
      { amount: tx.amount, category_id: tx.category_id, labels: (tx.labels || []).map(l => l.id), purpose: tx.purpose }
    ];

    let modal = document.getElementById('modal-split-transaction');
    if (!modal) {
      const m = document.createElement('div');
      m.id = 'modal-split-transaction';
      m.className = 'fixed inset-0 z-50 hidden items-center justify-center p-4';
      m.innerHTML = `
        <div class="fixed inset-0 modal-overlay" onclick="closeModal('modal-split-transaction')"></div>
        <div class="bg-white rounded-2xl border border-slate-200 card-shadow w-full max-w-2xl relative z-10 overflow-hidden flex flex-col max-h-[90vh]">
          <div class="p-4 border-b border-slate-200 flex items-center justify-between">
            <h3 class="font-bold text-base text-slate-900">Buchung in mehrere Teile aufteilen</h3>
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="openHelp('modal-split-transaction')" title="Hilfe zu Buchungs-Splittung" class="p-1 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-slate-100 transition-colors">
                <i data-lucide="help-circle" class="w-5 h-5"></i>
              </button>
              <button onclick="closeModal('modal-split-transaction')" class="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                <i data-lucide="x" class="w-5 h-5"></i>
              </button>
            </div>
          </div>
          <div class="p-4 overflow-y-auto space-y-4 text-xs md:text-sm">
            <div class="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between">
              <div>
                <div class="font-semibold text-slate-800">Originalbuchung</div>
                <div class="text-slate-600">${escapeHtml(tx.payee_name || tx.payee || tx.purpose || '')} (${formatDate(tx.date)})</div>
              </div>
              <div class="font-bold text-base text-slate-900">${formatCurrency(tx.amount)}</div>
            </div>
            <div id="split-parts-container" class="space-y-3"></div>
            <div class="flex gap-2">
              <button onclick="addSplitPart()" class="flex-1 py-2 border-2 border-dashed border-slate-300 rounded-xl text-slate-600 hover:border-brand-500 hover:text-brand-600 text-xs font-semibold transition-colors">
                + Weiterer Teil
              </button>
              <button onclick="autoFillRemainingSplit()" class="px-3 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-semibold border border-indigo-200 transition-colors" title="Verbleibenden Restbetrag in einen neuen Teil einfügen">
                Restbetrag zuweisen
              </button>
            </div>
            <div class="flex items-center justify-between p-3 bg-indigo-50 border border-indigo-200 rounded-xl">
              <span class="font-semibold text-indigo-900">Summe der Aufteilungen:</span>
              <span id="split-sum-display" class="font-extrabold text-lg text-indigo-900">0,00 €</span>
            </div>
          </div>
          <div class="p-4 border-t border-slate-200 flex justify-end gap-2">
            <button onclick="closeModal('modal-split-transaction')" class="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg">Abbrechen</button>
            <button onclick="executeSplit(${id})" class="px-4 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg shadow-sm">Aufteilung speichern</button>
          </div>
        </div>
      `;
      document.body.appendChild(m);
    } else {
      modal.querySelector('.bg-slate-50').innerHTML = `
        <div>
          <div class="font-semibold text-slate-800">Originalbuchung</div>
          <div class="text-slate-600">${escapeHtml(tx.payee_name || tx.payee || tx.purpose || '')} (${formatDate(tx.date)})</div>
        </div>
        <div class="font-bold text-base text-slate-900">${formatCurrency(tx.amount)}</div>
      `;
    }

    window._splitTxId = id;
    window._splitOriginal = tx;
    window._splitParts = parts;
    openModal('modal-split-transaction');
    renderSplitParts();
    refreshIcons();
  } catch (err) {
    console.error(err);
  }
}

function renderSplitParts() {
  const container = document.getElementById('split-parts-container');
  if (!container) return;
  container.innerHTML = window._splitParts.map((p, idx) => `
    <div class="p-3 bg-white border border-slate-200 rounded-xl space-y-2.5 shadow-sm">
      <div class="flex items-center justify-between">
        <span class="font-bold text-slate-800">Teilbuchung ${idx + 1}</span>
        ${window._splitParts.length > 1 ? `<button onclick="removeSplitPart(${idx})" class="text-rose-500 hover:text-rose-700 text-xs font-medium">Entfernen</button>` : ''}
      </div>
      <div class="grid grid-cols-2 gap-2">
        <div>
          <label class="block text-[11px] font-medium text-slate-600 mb-0.5">Betrag (€) *</label>
          <input type="number" step="0.01" value="${p.amount}" oninput="window._splitParts[${idx}].amount = parseFloat(this.value) || 0; updateSplitSum()" class="w-full p-1.5 bg-slate-50 border border-slate-200 rounded text-xs font-semibold">
        </div>
        <div>
          <label class="block text-[11px] font-medium text-slate-600 mb-0.5">Kategorie</label>
          <div class="relative category-picker-single-wrapper" id="cat-picker-wrapper-split-${idx}">
            <input type="hidden" id="split-input-category-${idx}" value="${p.category_id || ''}">
            <button type="button" id="cat-picker-btn-split-${idx}" onclick="toggleCategoryPickerSingle('split-${idx}', event)" class="w-full flex items-center justify-between text-xs bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-700 font-medium transition-colors">
              <div class="flex items-center gap-1.5 truncate">
                <i data-lucide="tag" id="cat-picker-icon-split-${idx}" class="w-3.5 h-3.5 text-slate-500 flex-shrink-0"></i>
                <span id="cat-picker-dot-split-${idx}" class="w-2 h-2 rounded-full flex-shrink-0 hidden"></span>
                <span id="cat-picker-label-split-${idx}" class="truncate text-slate-500">Ohne Kategorie</span>
              </div>
              <i data-lucide="chevron-down" class="w-3 h-3 text-slate-400 flex-shrink-0"></i>
            </button>
            <div id="cat-picker-popover-split-${idx}" class="hidden absolute left-0 right-0 z-50 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl p-3 space-y-2 min-w-[240px]">
              <div class="flex items-center justify-between pb-2 border-b border-slate-100 text-xs">
                <span class="font-bold text-slate-700">Kategorie auswählen</span>
                <button type="button" onclick="selectCategoryPickerItem('split-${idx}', '', 'Ohne Kategorie', null)" class="text-slate-400 hover:text-slate-600 text-xs hover:underline">Keine</button>
              </div>
              <div class="relative">
                <i data-lucide="search" class="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5"></i>
                <input type="text" id="cat-picker-search-split-${idx}" oninput="renderCategoryPickerSingleList('split-${idx}')" onkeydown="onCategoryPickerSearchKeydown('split-${idx}', event)" placeholder="Kategorie suchen..." class="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-brand-500">
              </div>
              <div id="cat-picker-list-split-${idx}" class="space-y-1.5 text-xs max-h-48 overflow-y-auto"></div>
            </div>
          </div>
        </div>
      </div>
      <div>
        <label class="block text-[11px] font-medium text-slate-600 mb-0.5">Labels</label>
        <div class="flex flex-wrap gap-1">
          ${state.labels.map(l => `
            <label class="cursor-pointer">
              <input type="checkbox" ${ (p.labels || []).includes(l.id) ? 'checked' : '' } onchange="toggleSplitLabel(${idx}, ${l.id}, this.checked)" class="hidden peer">
              <span class="badge peer-checked:ring-2 peer-checked:ring-offset-1 select-none text-[10px]" style="background-color: ${l.color}20; color: ${l.color}; --tw-ring-color: ${l.color}">
                ${escapeHtml(l.name)}
              </span>
            </label>
          `).join('')}
        </div>
      </div>
      <div>
        <label class="block text-[11px] font-medium text-slate-600 mb-0.5">Verwendungszweck / Hinweis</label>
        <input type="text" value="${escapeHtml(p.purpose || '')}" onchange="window._splitParts[${idx}].purpose = this.value" placeholder="z. B. Teil 1" class="w-full p-1.5 bg-slate-50 border border-slate-200 rounded text-xs">
      </div>
    </div>
  `).join('');
  window._splitParts.forEach((p, idx) => {
    setCategoryPickerValue(`split-${idx}`, p.category_id || '');
  });
  updateSplitSum();
  refreshIcons();
}

function toggleSplitLabel(idx, lid, checked) {
  if (!window._splitParts[idx].labels) window._splitParts[idx].labels = [];
  if (checked) {
    if (!window._splitParts[idx].labels.includes(lid)) window._splitParts[idx].labels.push(lid);
  } else {
    window._splitParts[idx].labels = window._splitParts[idx].labels.filter(x => x !== lid);
  }
}

function addSplitPart() {
  const currentSum = window._splitParts.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const remaining = roundTwo(window._splitOriginal.amount - currentSum);
  window._splitParts.push({ amount: remaining, category_id: null, labels: [], purpose: window._splitOriginal.purpose });
  renderSplitParts();
}

function autoFillRemainingSplit() {
  const currentSum = window._splitParts.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const remaining = roundTwo(window._splitOriginal.amount - currentSum);
  if (Math.abs(remaining) > 0.001) {
    window._splitParts.push({ amount: remaining, category_id: null, labels: [], purpose: window._splitOriginal.purpose });
    renderSplitParts();
  }
}

function removeSplitPart(idx) {
  if (window._splitParts.length > 1) {
    window._splitParts.splice(idx, 1);
    renderSplitParts();
  }
}

function roundTwo(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function updateSplitSum() {
  const total = window._splitParts.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const el = document.getElementById('split-sum-display');
  if (el) {
    el.textContent = formatCurrency(total);
    const orig = window._splitOriginal.amount;
    const matches = Math.abs(total - orig) < 0.01;
    el.className = `font-extrabold text-lg ${matches ? 'text-emerald-600' : 'text-rose-600'}`;
  }
}

async function executeSplit(id) {
  const parts = window._splitParts;
  const orig = window._splitOriginal;
  const total = parts.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  if (Math.abs(total - orig.amount) > 0.01) {
    alert(`Summe der Teile (${formatCurrency(total)}) stimmt nicht mit Original (${formatCurrency(orig.amount)}) überein.`);
    return;
  }

  try {
    await fetch(`/api/transactions/${id}/split`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parts: parts })
    });
    closeModal('modal-split-transaction');
    await loadMetadata();
    loadTransactions(state.filters.page);
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Aufteilen: ' + err.message);
  }
}

function createRuleFromCurrentTx() {
  const payee = document.getElementById('tx-input-payee').value;
  const purpose = document.getElementById('tx-input-purpose').value;
  const catId = document.getElementById('tx-input-category').value;
  const amt = document.getElementById('tx-input-amount').value;
  const selectedLabels = Array.from(document.querySelectorAll('input[name="tx_labels"]:checked'))
    .map(cb => parseInt(cb.value));

  closeModal('modal-transaction');
  openCreateRuleModal();

  document.getElementById('rule-input-name').value = payee ? `Regel für ${payee}` : 'Neue Regel';
  document.getElementById('rule-input-pattern').value = payee || purpose;
  document.getElementById('rule-input-target-amount').value = amt ? parseFloat(amt) : '';
  document.getElementById('rule-input-category').value = catId;
  
  renderRuleModalLabels(selectedLabels);
}

// ============================================================================
// CSV IMPORT WIZARD
// ============================================================================
function initImportView() {
  const presetSelect = document.getElementById('import-bank-preset');
  presetSelect.innerHTML = '<option value="auto">Automatisch erkennen (Empfohlen)</option>' + 
    state.importProfiles.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
}

function initDragAndDrop() {
  const dropZone = document.getElementById('drop-zone');
  if (!dropZone) return;

  ['dragenter', 'dragover'].forEach(name => {
    dropZone.addEventListener(name, (e) => {
      e.preventDefault();
      dropZone.classList.add('border-brand-500', 'bg-brand-50/40');
    });
  });

  ['dragleave', 'drop'].forEach(name => {
    dropZone.addEventListener(name, (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-brand-500', 'bg-brand-50/40');
    });
  });

  dropZone.addEventListener('drop', (e) => {
    const files = e.dataTransfer.files;
    if (files.length > 0) readCsvFile(files[0]);
  });
}

function handleCsvFileSelected(e) {
  const file = e.target.files[0];
  if (file) readCsvFile(file);
}

function readCsvFile(file) {
  document.getElementById('drop-zone-text').innerHTML = `<b>${escapeHtml(file.name)}</b> (${(file.size / 1024).toFixed(1)} KB geladen)`;
  const reader = new FileReader();
  reader.onload = async (e) => {
    state.csvState.rawText = e.target.result;
    await previewCsvData();
  };
  reader.readAsText(file, 'utf-8');
}

function onImportTargetAccountChanged() {
  if (state.csvState.rawText) {
    previewCsvData();
  }
}

async function previewCsvData() {
  const accountId = document.getElementById('import-target-account').value;
  const payload = {
    account_id: accountId ? parseInt(accountId) : null,
    csv_text: state.csvState.rawText,
    delimiter: document.getElementById('import-opt-delimiter').value,
    decimal_sep: document.getElementById('import-opt-decimal').value,
    date_format: document.getElementById('import-opt-datefmt').value
  };

  try {
    const res = await fetch('/api/import/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(r => r.json());

    if (res.error) {
      alert(res.error);
      return;
    }

    state.csvState.headers = res.headers;
    state.csvState.delimiter = res.delimiter;

    if (res.delimiter) document.getElementById('import-opt-delimiter').value = res.delimiter;
    if (res.decimal_sep) document.getElementById('import-opt-decimal').value = res.decimal_sep;
    if (res.date_format) document.getElementById('import-opt-datefmt').value = res.date_format;

    const cols = ['date', 'payee', 'purpose', 'amount'];
    cols.forEach(col => {
      const select = document.getElementById(`map-col-${col}`);
      select.innerHTML = '<option value="">(Nicht zugeordnet)</option>' + 
        res.headers.map(h => `<option value="${h}">${h}</option>`).join('');

      const suggested = res.suggested_mapping[`col_${col}`];
      if (suggested && res.headers.includes(suggested)) {
        select.value = suggested;
      }
    });

    renderImportPreviewTable(res.headers, res.sample_rows);

    document.getElementById('import-stats-preview').textContent = `${res.total_lines} Zeilen in Datei erkannt`;
    document.getElementById('import-preview-section').classList.remove('hidden');
    refreshIcons();
  } catch (err) {
    console.error(err);
  }
}

function renderImportPreviewTable(headers, rows) {
  const thead = document.getElementById('import-preview-thead');
  const tbody = document.getElementById('import-preview-tbody');

  thead.innerHTML = `<tr>${headers.map(h => `<th class="py-2 px-3 border-r border-slate-200">${escapeHtml(h)}</th>`).join('')}</tr>`;
  tbody.innerHTML = rows.map(r => `
    <tr>
      ${headers.map(h => `<td class="py-1.5 px-3 border-r border-slate-100 truncate max-w-[200px]">${escapeHtml(r[h] || '')}</td>`).join('')}
    </tr>
  `).join('');
}

async function executeImport() {
  const accountId = parseInt(document.getElementById('import-target-account').value);
  if (!accountId) {
    alert('Bitte ein Zielkonto auswählen!');
    return;
  }

  const btn = document.getElementById('btn-run-import');
  btn.disabled = true;
  btn.innerHTML = '<span>Import läuft...</span>';

  const mapping = {
    col_date: document.getElementById('map-col-date').value,
    col_payee: document.getElementById('map-col-payee').value,
    col_purpose: document.getElementById('map-col-purpose').value,
    col_amount: document.getElementById('map-col-amount').value,
    delimiter: document.getElementById('import-opt-delimiter').value,
    decimal_sep: document.getElementById('import-opt-decimal').value,
    date_format: document.getElementById('import-opt-datefmt').value
  };

  try {
    const res = await fetch('/api/import/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account_id: accountId,
        csv_text: state.csvState.rawText,
        mapping: mapping
      })
    }).then(r => r.json());

    btn.disabled = false;
    btn.innerHTML = '<i data-lucide="check" class="w-4 h-4"></i><span>Import jetzt ausführen</span>';

    document.getElementById('import-preview-section').classList.add('hidden');
    const resSection = document.getElementById('import-result-section');
    resSection.classList.remove('hidden');

    document.getElementById('import-result-details').innerHTML = `
      <div>- <b>${res.imported}</b> neue Buchungen erfolgreich importiert.</div>
      <div>- <b>${res.duplicates}</b> bereits vorhandene Dubletten automatisch übersprungen.</div>
      <div>- <b>${res.categorized}</b> Buchungen wurden direkt über Erkennungsregeln kategorisiert.</div>
    `;

    await loadMetadata();
    refreshIcons();
  } catch (err) {
    alert('Fehler beim Import: ' + err.message);
    btn.disabled = false;
  }
}

function cancelImport() {
  document.getElementById('import-preview-section').classList.add('hidden');
  resetImportForm();
}

function resetImportForm() {
  document.getElementById('csv-file-input').value = '';
  document.getElementById('drop-zone-text').textContent = 'Hier klicken oder CSV-Datei per Drag & Drop hineinziehen';
  document.getElementById('import-preview-section').classList.add('hidden');
  document.getElementById('import-result-section').classList.add('hidden');
  state.csvState.rawText = '';
}

function onBankPresetSelected() {
  const val = document.getElementById('import-bank-preset').value;
  if (val === 'auto') return;

  const prof = state.importProfiles.find(p => p.id === parseInt(val));
  if (prof) {
    document.getElementById('import-opt-delimiter').value = prof.delimiter;
    document.getElementById('import-opt-decimal').value = prof.decimal_sep;
    document.getElementById('import-opt-datefmt').value = prof.date_format;
    if (state.csvState.rawText) previewCsvData();
  }
}

async function handleRestoreBackupSelected(e) {
  const file = e.target.files[0];
  if (!file) return;

  const confirmed = confirm(
    `Möchtest du die Datenbank aus der Sicherung "${file.name}" wirklich wiederherstellen?\n\nACHTUNG: Alle aktuellen Konten und Buchungen werden durch die Sicherungsdatei ersetzt!`
  );
  if (!confirmed) {
    e.target.value = '';
    return;
  }

  const reader = new FileReader();
  reader.onload = async (evt) => {
    try {
      const base64Data = evt.target.result;
      const res = await fetch('/api/backup/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_data: base64Data })
      }).then(r => r.json());

      if (res.error) {
        alert('Fehler beim Wiederherstellen der Sicherung: ' + res.error);
      } else {
        alert('Sicherung erfolgreich wiederhergestellt! Die Anwendung wird neu geladen.');
        location.reload();
      }
    } catch (err) {
      alert('Fehler beim Wiederherstellen: ' + err.message);
    } finally {
      e.target.value = '';
    }
  };
  reader.readAsDataURL(file);
}

// ============================================================================
// CATEGORY CASHFLOW STATS WIDGET
// ============================================================================

function hexToRgba(hex, alpha = 1) {
  if (!hex || typeof hex !== 'string') return `rgba(100, 116, 139, ${alpha})`;
  let c = hex.replace('#', '').trim();
  if (c.length === 3) {
    c = c.split('').map(x => x + x).join('');
  }
  if (c.length !== 6) {
    return `rgba(100, 116, 139, ${alpha})`;
  }
  const num = parseInt(c, 16);
  if (isNaN(num)) return `rgba(100, 116, 139, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

async function loadCategoryCashflow() {
  const params = new URLSearchParams();
  params.append('months', state.categoryCashflow.months || 6);
  params.append('category_type', state.categoryCashflow.type || 'expense');
  if (state.filters.account_id) params.append('account_id', state.filters.account_id);
  if (state.filters.end_date) params.append('end_date', state.filters.end_date);

  try {
    const data = await fetch(`/api/stats/category-cashflow?${params}`).then(r => r.json());
    state.categoryCashflow.data = data;
    renderCashflowTable();
    renderCategoryCashflowChart();
    updateCashflowControlsUI();
  } catch (err) {
    console.error('Fehler beim Laden des Kategorie-Cashflows:', err);
  }
}

function updateCashflowControlsUI() {
  const data = state.categoryCashflow.data;

  // Type buttons
  const btnExpense = document.getElementById('btn-cashflow-type-expense');
  const btnIncome = document.getElementById('btn-cashflow-type-income');
  if (btnExpense && btnIncome) {
    if (state.categoryCashflow.type === 'expense') {
      btnExpense.className = 'px-3 py-1.5 rounded-md bg-white text-brand-600 font-semibold shadow-xs transition-colors';
      btnIncome.className = 'px-3 py-1.5 rounded-md text-slate-600 hover:text-slate-900 transition-colors';
    } else {
      btnIncome.className = 'px-3 py-1.5 rounded-md bg-white text-brand-600 font-semibold shadow-xs transition-colors';
      btnExpense.className = 'px-3 py-1.5 rounded-md text-slate-600 hover:text-slate-900 transition-colors';
    }
  }

  // Presets
  const currentMonths = state.categoryCashflow.months;
  document.querySelectorAll('.btn-cashflow-preset').forEach(btn => {
    const m = parseInt(btn.dataset.cashflowMonths, 10);
    if (m === currentMonths) {
      btn.className = 'btn-cashflow-preset px-2.5 py-1.5 rounded-md bg-white text-brand-600 font-semibold shadow-xs transition-colors';
    } else {
      btn.className = 'btn-cashflow-preset px-2.5 py-1.5 rounded-md text-slate-600 hover:text-slate-900 transition-colors';
    }
  });

  // Custom months input
  const customInput = document.getElementById('cashflow-custom-months');
  if (customInput && document.activeElement !== customInput) {
    customInput.value = currentMonths;
  }

  // Highlight reset button and active label
  const resetBtn = document.getElementById('btn-cashflow-reset-highlight');
  const labelEl = document.getElementById('cashflow-active-highlight-label');
  const highlightedId = state.categoryCashflow.highlightedId;

  if (highlightedId && data && data.categories) {
    let name = '';
    if (highlightedId.startsWith('cat_')) {
      const pId = highlightedId.replace('cat_', '');
      const cat = data.categories.find(c => String(c.id) === pId);
      if (cat) name = cat.name;
    } else if (highlightedId.startsWith('sub_')) {
      const sId = highlightedId.replace('sub_', '');
      for (const c of data.categories) {
        const sub = (c.subcategories || []).find(s => String(s.id) === sId);
        if (sub) {
          name = `${c.name} › ${sub.name}`;
          break;
        }
      }
    }

    if (resetBtn) resetBtn.classList.remove('hidden');
    if (labelEl) {
      labelEl.textContent = name ? `Hervorgehoben: ${name}` : 'Hervorgehoben';
      labelEl.classList.remove('hidden');
    }
  } else {
    if (resetBtn) resetBtn.classList.add('hidden');
    if (labelEl) labelEl.classList.add('hidden');
  }
}

function setCashflowType(type) {
  if (type !== 'expense' && type !== 'income') return;
  state.categoryCashflow.type = type;
  state.categoryCashflow.expandedCategories.clear();
  state.categoryCashflow.highlightedId = null;
  loadCategoryCashflow();
}

function setCashflowMonths(n) {
  const m = parseInt(n, 10);
  if (isNaN(m) || m < 1 || m > 60) return;
  state.categoryCashflow.months = m;
  loadCategoryCashflow();
}

function applyCustomCashflowMonths() {
  const input = document.getElementById('cashflow-custom-months');
  if (!input) return;
  let val = parseInt(input.value, 10);
  if (isNaN(val)) val = 6;
  val = Math.max(1, Math.min(60, val));
  input.value = val;
  setCashflowMonths(val);
}

function toggleCashflowCategory(catId, event) {
  if (event) event.stopPropagation();
  if (catId === undefined || catId === null) return;
  const key = String(catId);
  if (state.categoryCashflow.expandedCategories.has(key)) {
    state.categoryCashflow.expandedCategories.delete(key);
    // If a subcategory of this category was highlighted, clear highlight
    if (state.categoryCashflow.highlightedId && state.categoryCashflow.highlightedId.startsWith('sub_')) {
      const currentSubId = state.categoryCashflow.highlightedId.replace('sub_', '');
      const data = state.categoryCashflow.data;
      const parentCat = (data?.categories || []).find(c => String(c.id) === key);
      if (parentCat && (parentCat.subcategories || []).some(s => String(s.id) === currentSubId)) {
        state.categoryCashflow.highlightedId = null;
      }
    }
  } else {
    state.categoryCashflow.expandedCategories.add(key);
  }
  renderCashflowTable();
  renderCategoryCashflowChart();
  updateCashflowControlsUI();
}

function toggleAllCashflowCategories(expand) {
  const data = state.categoryCashflow.data;
  if (!data || !data.categories) return;

  if (expand) {
    data.categories.forEach(c => {
      if (c.has_subcategories) {
        state.categoryCashflow.expandedCategories.add(String(c.id));
      }
    });
  } else {
    state.categoryCashflow.expandedCategories.clear();
    // If a subcategory was highlighted, clear highlight
    if (state.categoryCashflow.highlightedId && state.categoryCashflow.highlightedId.startsWith('sub_')) {
      state.categoryCashflow.highlightedId = null;
    }
  }
  renderCashflowTable();
  renderCategoryCashflowChart();
  updateCashflowControlsUI();
}

function highlightCashflowSeries(seriesId) {
  if (state.categoryCashflow.highlightedId === seriesId) {
    state.categoryCashflow.highlightedId = null;
  } else {
    state.categoryCashflow.highlightedId = seriesId;
  }
  renderCashflowTable();
  renderCategoryCashflowChart();
  updateCashflowControlsUI();
}

function resetCashflowHighlight() {
  state.categoryCashflow.highlightedId = null;
  renderCashflowTable();
  renderCategoryCashflowChart();
  updateCashflowControlsUI();
}

function buildCashflowDatasets(data) {
  const datasets = [];
  const highlightedId = state.categoryCashflow.highlightedId;
  const hasHighlight = !!highlightedId;

  data.categories.forEach(cat => {
    const catId = `cat_${cat.id}`;
    const isCatHighlighted = highlightedId === catId;
    const catColor = cat.color || '#64748b';

    let borderColor;
    let backgroundColor = 'transparent';
    let borderWidth;
    let pointRadius;

    if (hasHighlight) {
      if (isCatHighlighted) {
        borderColor = catColor;
        backgroundColor = hexToRgba(catColor, 0.08);
        borderWidth = 3.5;
        pointRadius = 5;
      } else {
        borderColor = hexToRgba(catColor, 0.15);
        borderWidth = 1;
        pointRadius = 0;
      }
    } else {
      borderColor = catColor;
      borderWidth = 2;
      pointRadius = 3;
    }

    datasets.push({
      id: catId,
      isSubcategory: false,
      label: cat.name,
      data: data.months.map(m => cat.monthly_amounts[m] || 0),
      borderColor: borderColor,
      backgroundColor: backgroundColor,
      borderWidth: borderWidth,
      borderDash: [],
      tension: 0.25,
      fill: isCatHighlighted,
      pointRadius: pointRadius,
      pointHoverRadius: isCatHighlighted ? 7 : (hasHighlight ? 2 : 5),
      pointHitRadius: 10,
      pointBackgroundColor: catColor,
      pointBorderColor: '#ffffff',
      pointBorderWidth: 1.5,
      order: isCatHighlighted ? -10 : 0
    });

    // If expanded, include subcategories
    if (cat.has_subcategories && state.categoryCashflow.expandedCategories.has(String(cat.id))) {
      (cat.subcategories || []).forEach(sub => {
        const subId = `sub_${sub.id}`;
        const isSubHighlighted = highlightedId === subId;
        const subColor = sub.color || catColor;

        let subBorderColor;
        let subBgColor = 'transparent';
        let subBorderWidth;
        let subPointRadius;

        if (hasHighlight) {
          if (isSubHighlighted) {
            subBorderColor = subColor;
            subBgColor = hexToRgba(subColor, 0.08);
            subBorderWidth = 3.5;
            subPointRadius = 5;
          } else {
            subBorderColor = hexToRgba(subColor, 0.12);
            subBorderWidth = 1;
            subPointRadius = 0;
          }
        } else {
          subBorderColor = subColor;
          subBorderWidth = 1.5;
          subPointRadius = 2;
        }

        datasets.push({
          id: subId,
          isSubcategory: true,
          label: `${cat.name} › ${sub.name}`,
          data: data.months.map(m => sub.monthly_amounts[m] || 0),
          borderColor: subBorderColor,
          backgroundColor: subBgColor,
          borderWidth: subBorderWidth,
          borderDash: [5, 5],
          tension: 0.25,
          fill: isSubHighlighted,
          pointRadius: subPointRadius,
          pointHoverRadius: isSubHighlighted ? 7 : (hasHighlight ? 2 : 4),
          pointHitRadius: 10,
          pointBackgroundColor: subColor,
          pointBorderColor: '#ffffff',
          pointBorderWidth: 1,
          order: isSubHighlighted ? -10 : 5
        });
      });
    }
  });

  return datasets;
}

function renderCategoryCashflowChart() {
  const canvas = document.getElementById('category-cashflow-chart');
  if (!canvas) return;

  const data = state.categoryCashflow.data;
  if (!data || !data.months || !data.categories) {
    if (state.charts.categoryCashflow) {
      state.charts.categoryCashflow.destroy();
      state.charts.categoryCashflow = null;
    }
    return;
  }

  const datasets = buildCashflowDatasets(data);

  if (state.charts.categoryCashflow) {
    state.charts.categoryCashflow.destroy();
  }

  const ctx = canvas.getContext('2d');
  state.charts.categoryCashflow = new Chart(ctx, {
    type: 'line',
    data: {
      labels: data.month_labels,
      datasets: datasets
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: {
        duration: 300
      },
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: {
          position: 'top',
          labels: {
            boxWidth: 12,
            font: { size: 11 },
            filter: (legendItem, chartData) => {
              const ds = chartData.datasets[legendItem.datasetIndex];
              return ds && !ds.isSubcategory;
            }
          }
        },
        tooltip: {
          backgroundColor: 'rgba(15, 23, 42, 0.9)',
          padding: 10,
          titleFont: { size: 12, weight: '600' },
          bodyFont: { size: 11 },
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${formatCurrency(ctx.raw)}`
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          ticks: {
            callback: (v) => formatCurrency(v),
            font: { size: 10 }
          },
          grid: { color: '#f1f5f9' }
        },
        x: {
          ticks: { font: { size: 10 } },
          grid: { color: '#f8fafc' }
        }
      },
      onClick: (evt, elements, chart) => {
        if (elements && elements.length > 0) {
          const dsIdx = elements[0].datasetIndex;
          const ds = chart.data.datasets[dsIdx];
          if (ds && ds.id) {
            highlightCashflowSeries(ds.id);
          }
        }
      }
    }
  });
}

function renderCashflowTable() {
  const headerRow = document.getElementById('cashflow-table-header-row');
  const tbody = document.getElementById('cashflow-table-tbody');
  const footerRow = document.getElementById('cashflow-table-footer-row');

  if (!headerRow || !tbody || !footerRow) return;

  const data = state.categoryCashflow.data;
  if (!data || !data.months || !data.categories) {
    headerRow.innerHTML = '';
    tbody.innerHTML = '<tr><td class="text-center py-6 text-slate-400">Keine Daten verfügbar.</td></tr>';
    footerRow.innerHTML = '';
    return;
  }

  // Header
  headerRow.innerHTML = `
    <th class="py-2.5 px-3 sticky top-0 left-0 z-30 bg-slate-100 border-r border-slate-200 text-slate-700 font-semibold min-w-[220px]">Kategorie</th>
    ${data.month_labels.map(ml => `
      <th class="py-2.5 px-3 text-right whitespace-nowrap text-slate-700 font-semibold min-w-[85px]">${escapeHtml(ml)}</th>
    `).join('')}
    <th class="py-2.5 px-3 text-right whitespace-nowrap text-slate-800 font-bold min-w-[95px] bg-slate-100/90 border-l border-slate-200">Gesamt</th>
    <th class="py-2.5 px-3 text-right whitespace-nowrap text-slate-800 font-bold min-w-[85px] bg-slate-100/90">Ø / Mt.</th>
  `;

  // Body
  if (data.categories.length === 0) {
    const colSpan = data.months.length + 3;
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="text-center py-8 text-slate-400">Keine Daten für den gewählten Zeitraum und Filter vorhanden.</td></tr>`;
    footerRow.innerHTML = '';
    return;
  }

  let bodyHtml = '';
  data.categories.forEach(cat => {
    const seriesId = `cat_${cat.id}`;
    const isHighlighted = state.categoryCashflow.highlightedId === seriesId;
    const isExpanded = state.categoryCashflow.expandedCategories.has(String(cat.id));

    const rowBg = isHighlighted ? 'bg-amber-50/80 ring-1 ring-inset ring-amber-400 font-semibold text-amber-950' : 'hover:bg-slate-50/80 bg-white';
    const stickyBg = isHighlighted ? 'bg-amber-100/95' : 'bg-white group-hover:bg-slate-50';
    const totalBg = isHighlighted ? 'bg-amber-100/60' : 'bg-slate-50/60';

    bodyHtml += `
      <tr data-series-id="${seriesId}" class="cursor-pointer transition-colors group ${rowBg}" onclick="highlightCashflowSeries('${seriesId}')">
        <td class="py-2.5 px-3 sticky left-0 z-10 ${stickyBg} border-r border-slate-200">
          <div class="flex items-center gap-2">
            ${cat.has_subcategories ? `
              <button type="button" onclick="toggleCashflowCategory('${cat.id}', event)" class="w-5 h-5 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded transition-colors" title="${isExpanded ? 'Einklappen' : 'Ausklappen'}">
                <i data-lucide="${isExpanded ? 'chevron-down' : 'chevron-right'}" class="w-3.5 h-3.5"></i>
              </button>
            ` : `<span class="w-5 h-5 inline-block"></span>`}
            <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${escapeHtml(cat.color || '#94a3b8')}"></span>
            <span class="font-medium text-slate-900 truncate" title="${escapeHtml(cat.name)}">${escapeHtml(cat.name)}</span>
            ${cat.has_subcategories ? `<span class="text-[10px] text-slate-400 font-normal">(${cat.subcategories.length})</span>` : ''}
          </div>
        </td>
        ${data.months.map(m => {
          const amt = cat.monthly_amounts[m] || 0;
          const clickable = amt !== 0;
          return `<td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs ${amt === 0 ? 'text-slate-300' : 'text-slate-800 font-medium hover:text-brand-600 hover:underline cursor-pointer'}" ${clickable ? `onclick="event.stopPropagation(); drilldownCashflowCell('${cat.id}', null, '${m}', false);"` : ''} title="${clickable ? 'Buchungen anzeigen' : ''}">${amt === 0 ? '-' : formatCurrency(amt)}</td>`;
        }).join('')}
        <td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs font-bold text-slate-900 ${totalBg} border-l border-slate-200">${formatCurrency(cat.total)}</td>
        <td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs text-slate-600 ${totalBg}">${formatCurrency(cat.average)}</td>
      </tr>
    `;

    // Subcategories
    if (cat.has_subcategories && isExpanded) {
      (cat.subcategories || []).forEach(sub => {
        const subSeriesId = `sub_${sub.id}`;
        const isSubHighlighted = state.categoryCashflow.highlightedId === subSeriesId;
        const subRowBg = isSubHighlighted ? 'bg-amber-50/80 ring-1 ring-inset ring-amber-400 font-semibold text-amber-950' : 'hover:bg-slate-50/80 bg-slate-50/30';
        const subStickyBg = isSubHighlighted ? 'bg-amber-100/95' : 'bg-slate-50 group-hover:bg-slate-100';
        const subTotalBg = isSubHighlighted ? 'bg-amber-100/60' : 'bg-slate-100/50';

        bodyHtml += `
          <tr data-series-id="${subSeriesId}" class="cursor-pointer transition-colors group text-xs ${subRowBg}" onclick="highlightCashflowSeries('${subSeriesId}')">
            <td class="py-1.5 px-3 sticky left-0 z-10 ${subStickyBg} border-r border-slate-200 pl-8">
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${escapeHtml(sub.color || cat.color || '#94a3b8')}"></span>
                <span class="truncate ${sub.is_direct ? 'italic text-slate-500' : 'text-slate-600'}" title="${escapeHtml(sub.name)}">${escapeHtml(sub.name)}</span>
              </div>
            </td>
            ${data.months.map(m => {
              const amt = sub.monthly_amounts[m] || 0;
              const clickable = amt !== 0;
              return `<td class="py-1.5 px-3 text-right whitespace-nowrap font-mono text-xs ${amt === 0 ? 'text-slate-300' : 'text-slate-600 hover:text-brand-600 hover:underline cursor-pointer'}" ${clickable ? `onclick="event.stopPropagation(); drilldownCashflowCell('${cat.id}', '${sub.id}', '${m}', ${!!sub.is_direct});"` : ''} title="${clickable ? 'Buchungen anzeigen' : ''}">${amt === 0 ? '-' : formatCurrency(amt)}</td>`;
            }).join('')}
            <td class="py-1.5 px-3 text-right whitespace-nowrap font-mono text-xs font-semibold text-slate-700 ${subTotalBg} border-l border-slate-200">${formatCurrency(sub.total)}</td>
            <td class="py-1.5 px-3 text-right whitespace-nowrap font-mono text-xs text-slate-500 ${subTotalBg}">${formatCurrency(sub.average)}</td>
          </tr>
        `;
      });
    }
  });

  tbody.innerHTML = bodyHtml;

  // Footer
  footerRow.innerHTML = `
    <td class="py-2.5 px-3 sticky bottom-0 left-0 z-30 bg-slate-100 border-r border-slate-200 text-slate-900 font-bold">Gesamtsumme</td>
    ${data.months.map(m => `
      <td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs font-bold text-slate-900">${formatCurrency(data.totals[m] || 0)}</td>
    `).join('')}
    <td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs font-bold text-brand-700 bg-slate-200/50 border-l border-slate-200">${formatCurrency(data.grand_total)}</td>
    <td class="py-2.5 px-3 text-right whitespace-nowrap font-mono text-xs font-bold text-brand-700 bg-slate-200/50">${formatCurrency(data.grand_average)}</td>
  `;

  refreshIcons();
}

// Expose handlers globally
window.setCashflowType = setCashflowType;
window.setCashflowMonths = setCashflowMonths;
window.applyCustomCashflowMonths = applyCustomCashflowMonths;
window.toggleCashflowCategory = toggleCashflowCategory;
window.toggleAllCashflowCategories = toggleAllCashflowCategories;
window.highlightCashflowSeries = highlightCashflowSeries;
window.resetCashflowHighlight = resetCashflowHighlight;

// ============================================================================
// STATS & LABELS DETAILED VIEW
// ============================================================================
async function loadStatsView() {
  const params = new URLSearchParams();
  if (state.filters.account_id) params.append('account_id', state.filters.account_id);
  if (state.filters.start_date) params.append('start_date', state.filters.start_date);
  if (state.filters.end_date) params.append('end_date', state.filters.end_date);

  try {
    const [stats] = await Promise.all([
      fetch(`/api/stats/dashboard?${params}`).then(r => r.json()),
      loadCategoryCashflow()
    ]);

    const catTbody = document.getElementById('stats-category-tbody');
    catTbody.innerHTML = (stats.categories || []).map(c => `
      <tr class="hover:bg-slate-50/80 transition-colors cursor-pointer group" onclick="drilldownStatsCategory(${c.id ? `'${c.id}'` : 'null'}, '${escapeHtml(c.name)}', '${c.color}')">
        <td class="py-2 flex items-center gap-2">
          <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${c.color}"></span>
          <span class="font-medium text-slate-800 group-hover:text-brand-600 transition-colors">${escapeHtml(c.name)}</span>
        </td>
        <td class="py-2 text-right font-bold text-slate-900 group-hover:text-brand-600 transition-colors">${formatCurrency(c.amount)}</td>
        <td class="py-2 text-right text-slate-500">${c.percentage} %</td>
      </tr>
    `).join('');

    const labelTbody = document.getElementById('stats-label-tbody');
    if (labelTbody) {
      const activeLabels = (stats.labels || []).filter(l => l.amount > 0);
      const totalExpense = stats.total_expense || 0;
      if (activeLabels.length === 0) {
        labelTbody.innerHTML = '<tr><td colspan="3" class="text-center py-4 text-slate-400">Keine Ausgaben mit Labels in diesem Zeitraum.</td></tr>';
      } else {
        labelTbody.innerHTML = activeLabels.map(l => {
          const pct = totalExpense > 0 ? ((l.amount / totalExpense) * 100).toFixed(1) : 0;
          return `
            <tr class="hover:bg-slate-50/80 transition-colors cursor-pointer group" onclick="drilldownStatsLabel(${l.id}, '${escapeHtml(l.name)}', '${l.color}')">
              <td class="py-2 flex items-center gap-2">
                <span class="w-2.5 h-2.5 rounded-full flex-shrink-0" style="background-color: ${l.color}"></span>
                <span class="font-medium text-slate-800 group-hover:text-brand-600 transition-colors">${escapeHtml(l.name)}</span>
              </td>
              <td class="py-2 text-right font-bold text-slate-900 group-hover:text-brand-600 transition-colors">${formatCurrency(l.amount)}</td>
              <td class="py-2 text-right text-slate-500">${pct} %</td>
            </tr>
          `;
        }).join('');
      }
    }
  } catch (err) {
    console.error(err);
  }
}

// ============================================================================
// RULES & RECURRING RULES VIEW
// ============================================================================
function switchRuleTab(tab) {
  state.activeRuleTab = tab;
  const catTabBtn = document.getElementById('tab-btn-cat-rules');
  const recTabBtn = document.getElementById('tab-btn-rec-rules');
  const payeeTabBtn = document.getElementById('tab-btn-payee-rules');

  const catContainer = document.getElementById('rule-tab-category-container');
  const recContainer = document.getElementById('rule-tab-recurring-container');
  const payeeContainer = document.getElementById('rule-tab-payees-container');

  const addBtn = document.getElementById('btn-add-active-rule');
  const applyBtn = document.getElementById('btn-apply-active-rules');

  // Reset tab buttons styling
  [catTabBtn, recTabBtn, payeeTabBtn].forEach(btn => {
    if (btn) btn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-medium text-slate-600 hover:bg-slate-100';
  });

  // Hide all containers
  [catContainer, recContainer, payeeContainer].forEach(c => {
    if (c) c.classList.add('hidden');
  });

  if (tab === 'category') {
    if (catTabBtn) catTabBtn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold bg-brand-600 text-white shadow-sm';
    if (catContainer) catContainer.classList.remove('hidden');
    if (addBtn) {
      addBtn.setAttribute('onclick', 'openCreateRuleModal()');
      addBtn.innerHTML = `<i data-lucide="plus" class="w-4 h-4"></i><span>Neue Regel</span>`;
    }
    if (applyBtn) {
      applyBtn.textContent = 'Regeln anwenden';
      applyBtn.classList.remove('hidden');
    }
    loadRules();
  } else if (tab === 'recurring') {
    if (recTabBtn) recTabBtn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold bg-brand-600 text-white shadow-sm';
    if (recContainer) recContainer.classList.remove('hidden');
    if (addBtn) {
      addBtn.setAttribute('onclick', 'openCreateRecurringRuleModal()');
      addBtn.innerHTML = `<i data-lucide="plus" class="w-4 h-4"></i><span>Neue Prognose-Regel</span>`;
    }
    if (applyBtn) {
      applyBtn.textContent = 'Prognose anwenden';
      applyBtn.classList.remove('hidden');
    }
    loadRecurringRules();
  } else if (tab === 'payees') {
    if (payeeTabBtn) payeeTabBtn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold bg-brand-600 text-white shadow-sm';
    if (payeeContainer) payeeContainer.classList.remove('hidden');
    if (addBtn) {
      addBtn.setAttribute('onclick', 'openCreatePayeeModal()');
      addBtn.innerHTML = `<i data-lucide="plus" class="w-4 h-4"></i><span>Neuer Empfänger</span>`;
    }
    if (applyBtn) {
      applyBtn.textContent = 'Empfänger zuweisen';
      applyBtn.classList.remove('hidden');
    }
    loadPayees();
  }
  refreshIcons();
}

function applyActiveRules() {
  if (state.activeRuleTab === 'category') {
    applyRulesToAll();
  } else if (state.activeRuleTab === 'recurring') {
    applyRecurringRulesToAll();
  } else if (state.activeRuleTab === 'payees') {
    applyPayeesRetroactively();
  }
}

function loadRulesView() {
  renderRuleCategoryFilterCheckboxes();
  updateRuleCategoryDropdownLabel();
  switchRuleTab(state.activeRuleTab);
}

function loadRules() {
  fetch('/api/rules').then(r => r.json()).then(rules => {
    state.rules = rules;
    renderRulesTable();
  });
}

function loadRecurringRules() {
  fetch('/api/recurring-rules').then(r => r.json()).then(rules => {
    state.recurringRules = rules;
    renderRecurringRulesTable();
  });
}

function loadPayees() {
  fetch('/api/payees').then(r => r.json()).then(payees => {
    state.payees = payees;
    renderPayeesTable();
  });
}

// ----------------------------------------------------------------------------
// Rule Category Filter & Search
// ----------------------------------------------------------------------------
function toggleRuleCategoryDropdown(e) {
  if (e) e.stopPropagation();
  const pop = document.getElementById('popover-rule-categories');
  document.getElementById('popover-categories')?.classList.add('hidden');
  document.getElementById('popover-labels')?.classList.add('hidden');
  document.getElementById('popover-saved-searches')?.classList.add('hidden');
  document.querySelectorAll('.category-picker-single-wrapper [id^="cat-picker-popover-"]').forEach(p => p.classList.add('hidden'));
  if (pop) {
    pop.classList.toggle('hidden');
    if (!pop.classList.contains('hidden')) {
      setTimeout(() => {
        const searchInput = document.getElementById('rule-category-filter-search');
        if (searchInput) searchInput.focus();
      }, 50);
    }
  }
  refreshIcons();
}

function renderRuleCategoryFilterCheckboxes() {
  const container = document.getElementById('rule-category-checkboxes-list');
  if (!container) return;

  const searchInput = document.getElementById('rule-category-filter-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  const selectedCats = state.ruleCategoryIds || [];
  const isNoneChecked = selectedCats.includes('none');

  let html = '';
  if (!query || 'ohne kategorie'.includes(query) || 'keine'.includes(query)) {
    html += `
      <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer">
        <input type="checkbox" value="none" ${isNoneChecked ? 'checked' : ''} onchange="onRuleCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
        <span class="text-slate-700">[!] Ohne Kategorie</span>
      </label>
    `;
  }

  parents.forEach(p => {
    const subs = childrenMap[p.id] || [];
    const parentSelfMatches = matchesCategorySearch(p, null, query);
    const matchingSubs = subs.filter(s => matchesCategorySearch(s, p, query));

    if (query && !parentSelfMatches && matchingSubs.length === 0) {
      return;
    }

    const isParentChecked = selectedCats.includes(String(p.id));
    const subsToRender = query ? (matchingSubs.length > 0 ? matchingSubs : (parentSelfMatches ? subs : [])) : subs;

    html += `
      <div class="pt-1 border-t border-slate-100">
        <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded cursor-pointer font-medium text-slate-800">
          <input type="checkbox" value="${p.id}" ${isParentChecked ? 'checked' : ''} onchange="onRuleCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
          <span class="w-2 h-2 rounded-full flex-shrink-0" style="background-color: ${p.color}"></span>
          <span class="truncate">${escapeHtml(p.name)}</span>
        </label>
    `;

    subsToRender.forEach(s => {
      const isSubChecked = selectedCats.includes(String(s.id));
      html += `
        <label class="flex items-center gap-2 py-1 px-1.5 pl-6 hover:bg-slate-50 rounded cursor-pointer text-slate-600">
          <input type="checkbox" value="${s.id}" ${isSubChecked ? 'checked' : ''} onchange="onRuleCategoryFilterCheckboxChange(this)" class="rounded text-brand-600 focus:ring-0">
          <span class="text-slate-400 flex-shrink-0">-</span>
          <span class="truncate">${escapeHtml(s.name)}</span>
        </label>
      `;
    });

    html += `</div>`;
  });

  container.innerHTML = html || '<div class="text-slate-400 text-xs py-2 text-center">Keine Kategorien gefunden</div>';
  updateRuleCategoryDropdownLabel();
}

function onRuleCategoryFilterCheckboxChange(cb) {
  const val = cb.value;
  if (!state.ruleCategoryIds) state.ruleCategoryIds = [];
  if (cb.checked) {
    if (!state.ruleCategoryIds.includes(val)) state.ruleCategoryIds.push(val);
  } else {
    state.ruleCategoryIds = state.ruleCategoryIds.filter(x => x !== val);
  }
  updateRuleCategoryDropdownLabel();
  filterRulesList();
}

function selectAllRuleCategories(select) {
  if (select) {
    state.ruleCategoryIds = ['none'].concat(state.categories.map(c => String(c.id)));
  } else {
    state.ruleCategoryIds = [];
  }
  renderRuleCategoryFilterCheckboxes();
  updateRuleCategoryDropdownLabel();
  filterRulesList();
}

function updateRuleCategoryDropdownLabel() {
  const lbl = document.getElementById('label-selected-rule-categories');
  if (!lbl) return;
  const count = (state.ruleCategoryIds || []).length;
  const allCount = state.categories.length + 1;
  if (count === 0 || count === allCount) {
    lbl.textContent = 'Alle Kategorien';
  } else if (count === 1) {
    const val = state.ruleCategoryIds[0];
    if (val === 'none') {
      lbl.textContent = 'Ohne Kategorie';
    } else {
      const c = state.categories.find(x => String(x.id) === String(val));
      lbl.textContent = c ? c.name : '1 Kategorie';
    }
  } else {
    lbl.textContent = `${count} Kategorien gewählt`;
  }
}

function resetRuleFilters() {
  const searchInput = document.getElementById('rules-search-input');
  if (searchInput) searchInput.value = '';
  const catSearch = document.getElementById('rule-category-filter-search');
  if (catSearch) catSearch.value = '';
  state.ruleCategoryIds = [];
  state.ruleSort = { field: '', dir: '' };
  renderRuleCategoryFilterCheckboxes();
  updateRuleCategoryDropdownLabel();
  updateRuleSortHeaderIcons();
  filterRulesList();
}

function filterRulesArray(rulesList) {
  let list = [...(rulesList || [])];

  // 1. Textsuche nach Name oder Muster der Regel / Empfänger
  const searchInput = document.getElementById('rules-search-input');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
  if (query) {
    list = list.filter(r => (r.name || '').toLowerCase().includes(query) || (r.pattern || '').toLowerCase().includes(query));
  }

  // 2. Suche über Kategorien (wie bei den Buchungen)
  if (state.ruleCategoryIds && state.ruleCategoryIds.length > 0) {
    const allCount = state.categories.length + 1;
    if (state.ruleCategoryIds.length < allCount) {
      const selectedIds = state.ruleCategoryIds;
      const hasNone = selectedIds.includes('none');

      const allowedCatIds = new Set();
      selectedIds.forEach(idStr => {
        if (idStr !== 'none') {
          const idNum = parseInt(idStr, 10);
          allowedCatIds.add(idNum);
          state.categories.forEach(c => {
            if (c.parent_id === idNum) {
              allowedCatIds.add(c.id);
            }
          });
        }
      });

      list = list.filter(r => {
        const catId = r.category_id !== undefined ? r.category_id : r.default_category_id;
        if (!catId) {
          return hasNone;
        }
        return allowedCatIds.has(Number(catId));
      });
    }
  }

  return list;
}

function filterRulesList() {
  if (state.activeRuleTab === 'category') {
    renderRulesTable();
  } else if (state.activeRuleTab === 'recurring') {
    renderRecurringRulesTable();
  } else if (state.activeRuleTab === 'payees') {
    renderPayeesTable();
  }
}

// ----------------------------------------------------------------------------
// Rule Sorting: Zuerst absteigend, dann aufsteigend, dann gar nicht sortiert
// ----------------------------------------------------------------------------
function toggleRuleSort(field) {
  if (!state.ruleSort) {
    state.ruleSort = { field: '', dir: '' };
  }
  if (state.ruleSort.field !== field) {
    state.ruleSort.field = field;
    state.ruleSort.dir = 'desc'; // 1. Absteigend
  } else if (state.ruleSort.dir === 'desc') {
    state.ruleSort.dir = 'asc';  // 2. Aufsteigend
  } else {
    state.ruleSort.field = '';   // 3. Gar nicht sortiert
    state.ruleSort.dir = '';
  }
  updateRuleSortHeaderIcons();
  filterRulesList();
}

function updateRuleSortHeaderIcons() {
  const catFields = ['status', 'name', 'field', 'pattern', 'amount', 'category', 'labels'];
  catFields.forEach(f => {
    const iconId = `rule-sort-icon-${f}`;
    const el = document.getElementById(iconId);
    if (!el) return;
    let iconName = 'arrow-up-down';
    let iconClass = 'w-3.5 h-3.5 text-slate-400';
    if (state.ruleSort && state.ruleSort.field === f && state.ruleSort.dir) {
      if (state.ruleSort.dir === 'desc') {
        iconName = 'arrow-down';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      } else if (state.ruleSort.dir === 'asc') {
        iconName = 'arrow-up';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      }
    }
    const i = document.createElement('i');
    i.id = iconId;
    i.setAttribute('data-lucide', iconName);
    i.className = iconClass;
    el.replaceWith(i);
  });

  const recFields = ['name', 'interval', 'pattern', 'amount', 'day'];
  recFields.forEach(f => {
    const iconId = `rec-rule-sort-icon-${f}`;
    const el = document.getElementById(iconId);
    if (!el) return;
    let iconName = 'arrow-up-down';
    let iconClass = 'w-3.5 h-3.5 text-slate-400';
    if (state.ruleSort && state.ruleSort.field === f && state.ruleSort.dir) {
      if (state.ruleSort.dir === 'desc') {
        iconName = 'arrow-down';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      } else if (state.ruleSort.dir === 'asc') {
        iconName = 'arrow-up';
        iconClass = 'w-3.5 h-3.5 text-brand-600 font-bold';
      }
    }
    const i = document.createElement('i');
    i.id = iconId;
    i.setAttribute('data-lucide', iconName);
    i.className = iconClass;
    el.replaceWith(i);
  });

  refreshIcons();
}

function renderRulesTable() {
  const tbody = document.getElementById('rules-tbody');
  if (!tbody) return;

  const totalCount = (state.rules || []).length;
  let rules = filterRulesArray(state.rules);

  const countBadge = document.getElementById('rules-count-badge');
  if (countBadge) {
    countBadge.textContent = `${rules.length} von ${totalCount} Regeln`;
  }

  // Sort
  if (state.ruleSort && state.ruleSort.field && state.ruleSort.dir) {
    const f = state.ruleSort.field;
    const dir = state.ruleSort.dir === 'desc' ? -1 : 1;
    rules.sort((a, b) => {
      if (f === 'status') {
        const sa = a.is_active !== 0 ? 1 : 0;
        const sb = b.is_active !== 0 ? 1 : 0;
        return (sa - sb) * dir;
      }
      if (f === 'name') {
        return (a.name || '').localeCompare(b.name || '', 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      if (f === 'field') {
        return (a.match_field || '').localeCompare(b.match_field || '', 'de', { numeric: true }) * dir;
      }
      if (f === 'pattern') {
        const pa = a.match_pattern || a.payee_pattern || '';
        const pb = b.match_pattern || b.payee_pattern || '';
        return pa.localeCompare(pb, 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      if (f === 'amount') {
        const getAmt = r => (r.target_amount !== null && r.target_amount !== undefined ? Number(r.target_amount) : (r.min_amount !== null && r.min_amount !== undefined ? Number(r.min_amount) : (r.max_amount !== null && r.max_amount !== undefined ? Number(r.max_amount) : 0)));
        return (getAmt(a) - getAmt(b)) * dir;
      }
      if (f === 'category') {
        return (a.category_name || '').localeCompare(b.category_name || '', 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      if (f === 'labels') {
        const getLabelsStr = r => (r.labels || []).map(id => state.labels.find(l => l.id === id)?.name || '').sort().join(', ');
        return getLabelsStr(a).localeCompare(getLabelsStr(b), 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      return 0;
    });
  }

  if (rules.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-6 text-slate-400">Keine passenden Kategorie-Regeln gefunden.</td></tr>`;
    updateRuleSortHeaderIcons();
    return;
  }

  const fieldLabels = { payee: 'Empfänger', purpose: 'Verwendungszweck', both: 'Empfänger & Zweck', either: 'Oder' };

  tbody.innerHTML = rules.map(r => {
    const assignedLabels = state.labels.filter(l => r.labels.includes(l.id));
    const isActive = r.is_active !== 0;

    let amtStr = '';
    if (r.target_amount !== null && r.target_amount !== undefined) {
      const mode = r.amount_mode && r.amount_mode !== 'exact' ? `+/-${r.amount_mode}%` : 'exakt';
      amtStr += `Betrag: ${formatCurrency(r.target_amount)} (${mode})<br>`;
    }
    if (r.min_amount) amtStr += `Min: ${formatCurrency(r.min_amount)}<br>`;
    if (r.max_amount) amtStr += `Max: ${formatCurrency(r.max_amount)}<br>`;
    if (r.day_of_month) {
      amtStr += `Tag: ${r.day_of_month} (+/-${r.day_tolerance || 0} Tage)`;
    }

    let patternDisplay = '—';
    if (r.match_field === 'both') {
      patternDisplay = `Empf: "${escapeHtml(r.payee_pattern || '')}"<br>Zweck: "${escapeHtml(r.purpose_pattern || '')}"`;
    } else {
      patternDisplay = escapeHtml(r.match_pattern || '—');
    }

    let catDisplay = '—';
    if (r.category_name) {
      catDisplay = `<span class="badge" style="background-color: ${r.category_color}20; color: ${r.category_color}">${escapeHtml(r.category_name)}</span>`;
    }
    if (r.is_transfer) {
      const targetAcc = r.transfer_account_name ? escapeHtml(r.transfer_account_name) : 'Gegenkonto';
      const cpText = r.create_counterpart ? ' (+ Gegenbuchung)' : '';
      const transferBadge = `<span class="badge bg-indigo-50 text-indigo-700 border border-indigo-200 mt-1 inline-flex items-center gap-1" title="Umbuchung auf ${targetAcc}${cpText}">
        <i data-lucide="arrow-right-left" class="w-3 h-3 text-indigo-500"></i>
        <span>➔ ${targetAcc}${cpText}</span>
      </span>`;
      catDisplay = catDisplay !== '—' ? `${catDisplay}<br>${transferBadge}` : transferBadge;
    }

    return `
      <tr class="hover:bg-slate-50 transition-opacity ${isActive ? '' : 'opacity-60 bg-slate-50/40'}">
        <td class="py-2.5 px-3 whitespace-nowrap">
          <button type="button" onclick="toggleRuleActive(${r.id}, event)" title="${isActive ? 'Klicken zum Deaktivieren' : 'Klicken zum Aktivieren'}" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold cursor-pointer transition-all ${isActive ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}">
            <span class="w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-500' : 'bg-slate-400'}"></span>
            <span>${isActive ? 'Aktiv' : 'Inaktiv'}</span>
          </button>
        </td>
        <td class="py-2.5 px-3 font-semibold text-slate-800">${escapeHtml(r.name)}</td>
        <td class="py-2.5 px-3 text-slate-500 font-mono text-xs">${fieldLabels[r.match_field] || r.match_field}</td>
        <td class="py-2.5 px-3 font-mono text-xs text-brand-600 bg-brand-50/50 rounded">${patternDisplay}</td>
        <td class="py-2.5 px-3 text-xs text-slate-600 leading-tight">${amtStr || '—'}</td>
        <td class="py-2.5 px-3">
          ${catDisplay}
        </td>
        <td class="py-2.5 px-3 flex flex-wrap gap-1">
          ${assignedLabels.map(l => `<span class="badge" style="background-color: ${l.color}20; color: ${l.color}">${escapeHtml(l.name)}</span>`).join('') || '—'}
        </td>
        <td class="py-2.5 px-3 text-right">
          <button onclick="openRuleTesterModal('cat_${r.id}', null)" title="Mit Regel-Tester prüfen" class="p-1 text-slate-400 hover:text-indigo-600"><i data-lucide="flask-conical" class="w-4 h-4"></i></button>
          <button onclick="editRule(${r.id})" title="Regel bearbeiten" class="p-1 text-slate-400 hover:text-brand-600"><i data-lucide="edit-3" class="w-4 h-4"></i></button>
          <button onclick="deleteRule(${r.id})" title="Regel löschen" class="p-1 text-slate-400 hover:text-rose-600"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
        </td>
      </tr>
    `;
  }).join('');
  updateRuleSortHeaderIcons();
  refreshIcons();
}

function renderRecurringRulesTable() {
  const tbody = document.getElementById('recurring-rules-tbody');
  if (!tbody) return;

  const totalCount = (state.recurringRules || []).length;
  let recRules = filterRulesArray(state.recurringRules);

  const countBadge = document.getElementById('rules-count-badge');
  if (countBadge) {
    countBadge.textContent = `${recRules.length} von ${totalCount} Regeln`;
  }

  // Sort
  if (state.ruleSort && state.ruleSort.field && state.ruleSort.dir) {
    const f = state.ruleSort.field;
    const dir = state.ruleSort.dir === 'desc' ? -1 : 1;
    recRules.sort((a, b) => {
      if (f === 'name') {
        return (a.name || '').localeCompare(b.name || '', 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      if (f === 'interval') {
        const ia = a.recurrence_interval || a.interval || '';
        const ib = b.recurrence_interval || b.interval || '';
        return ia.localeCompare(ib, 'de', { numeric: true }) * dir;
      }
      if (f === 'pattern') {
        const pa = a.match_pattern || a.payee_pattern || '';
        const pb = b.match_pattern || b.payee_pattern || '';
        return pa.localeCompare(pb, 'de', { numeric: true, sensitivity: 'base' }) * dir;
      }
      if (f === 'amount') {
        const aa = (a.target_amount !== null && a.target_amount !== undefined) ? Number(a.target_amount) : 0;
        const ba = (b.target_amount !== null && b.target_amount !== undefined) ? Number(b.target_amount) : 0;
        return (aa - ba) * dir;
      }
      if (f === 'day') {
        const da = a.day_of_month || 0;
        const db = b.day_of_month || 0;
        return (da - db) * dir;
      }
      return 0;
    });
  }

  if (recRules.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center py-6 text-slate-400">Keine passenden Prognose-Regeln gefunden.</td></tr>`;
    updateRuleSortHeaderIcons();
    return;
  }

  const intervalLabels = {
    weekly: 'Wöchentlich (Woche)',
    monthly: 'Monatlich (Monat)',
    quarterly: 'Vierteljährlich (Quartal)',
    yearly: 'Jährlich (Jahr)'
  };

  tbody.innerHTML = recRules.map(r => {
    let amtStr = '—';
    if (r.target_amount !== null && r.target_amount !== undefined) {
      const mode = r.amount_mode && r.amount_mode !== 'exact' ? ` (+/-${r.amount_mode}%)` : '';
      amtStr = `${formatCurrency(r.target_amount)}${mode}`;
    }

    let patternDisplay = '—';
    if (r.match_field === 'both') {
      const p = r.payee_pattern || (r.match_pattern && r.match_pattern.includes(' / ') ? r.match_pattern.split(' / ')[0] : r.match_pattern) || '';
      const u = r.purpose_pattern || (r.match_pattern && r.match_pattern.includes(' / ') ? r.match_pattern.split(' / ').slice(1).join(' / ') : '') || '';
      patternDisplay = `Empf: "${escapeHtml(p)}"<br>Zweck: "${escapeHtml(u)}"`;
    } else {
      patternDisplay = escapeHtml(r.match_pattern || '—');
    }

    return `
      <tr class="hover:bg-slate-50">
        <td class="py-2.5 px-3 font-semibold text-slate-800">${escapeHtml(r.name)}</td>
        <td class="py-2.5 px-3 font-semibold text-indigo-600 text-xs">${intervalLabels[r.recurrence_interval || r.interval] || r.recurrence_interval || r.interval}</td>
        <td class="py-2.5 px-3 font-mono text-xs text-brand-600 bg-brand-50/50 rounded">${patternDisplay}</td>
        <td class="py-2.5 px-3 font-semibold text-slate-800">${amtStr}</td>
        <td class="py-2.5 px-3 text-xs text-slate-600">${r.day_of_month ? `Tag ${r.day_of_month} (+/-${r.day_tolerance || 3} Tage)` : 'Jeder Tag'}</td>
        <td class="py-2.5 px-3 text-right">
          <button onclick="openRuleTesterModal('rec_${r.id}', null)" title="Mit Regel-Tester prüfen" class="p-1 text-slate-400 hover:text-indigo-600"><i data-lucide="flask-conical" class="w-4 h-4"></i></button>
          <button onclick="editRecurringRule(${r.id})" title="Regel bearbeiten" class="p-1 text-slate-400 hover:text-brand-600"><i data-lucide="edit-3" class="w-4 h-4"></i></button>
          <button onclick="deleteRecurringRule(${r.id})" title="Regel löschen" class="p-1 text-slate-400 hover:text-rose-600"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
        </td>
      </tr>
    `;
  }).join('');
  updateRuleSortHeaderIcons();
}

function populateRuleAccountSelect(selectId, selectedId = null) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  sel.innerHTML = '<option value="">Gegenkonto auswählen...</option>' +
    (state.accounts || []).map(a => `<option value="${a.id}" ${selectedId && String(selectedId) === String(a.id) ? 'selected' : ''}>${escapeHtml(a.name)} (${formatCurrency(a.balance || 0)})</option>`).join('');
}

function toggleRuleTransferFields() {
  const isTransfer = document.getElementById('rule-input-transfer').checked;
  const sec = document.getElementById('rule-transfer-section');
  if (sec) {
    sec.classList.toggle('hidden', !isTransfer);
    const sel = document.getElementById('rule-input-transfer-account');
    if (sel) sel.required = isTransfer;
  }
}

async function toggleRuleActive(id, e) {
  if (e) e.stopPropagation();
  const rule = (state.rules || []).find(r => r.id === id);
  if (!rule) return;
  const newActive = rule.is_active !== 0 ? 0 : 1;
  try {
    await fetch(`/api/rules/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: newActive })
    });
    rule.is_active = newActive;
    renderRulesTable();
  } catch (err) {
    alert('Fehler beim Ändern des Regelstatus: ' + err.message);
  }
}

function openCreateRuleModal() {
  document.getElementById('form-rule').reset();
  document.getElementById('rule-edit-id').value = '';
  document.getElementById('rule-input-active').checked = true;
  document.getElementById('rule-input-field').value = 'either';
  document.getElementById('rule-input-type').value = 'contains';
  document.getElementById('rule-input-amount-mode').value = 'exact';
  document.getElementById('rule-input-pattern').value = '';
  document.getElementById('rule-input-payee-pattern').value = '';
  document.getElementById('rule-input-purpose-pattern').value = '';
  document.getElementById('rule-input-transfer').checked = false;
  populateRuleAccountSelect('rule-input-transfer-account');
  document.getElementById('rule-input-create-counterpart').checked = false;
  toggleRuleTransferFields();
  onRuleFieldChanged('rule');
  setCategoryPickerValue('rule', '');
  document.getElementById('modal-rule-title').textContent = 'Neue Erkennungsregel';
  renderRuleModalLabels([]);
  openModal('modal-rule');
}

function editRule(id) {
  const r = state.rules.find(x => x.id === id);
  if (!r) return;

  document.getElementById('rule-edit-id').value = r.id;
  document.getElementById('rule-input-active').checked = r.is_active !== 0;
  document.getElementById('rule-input-name').value = r.name;
  const fieldVal = r.match_field || 'either';
  document.getElementById('rule-input-field').value = fieldVal;
  document.getElementById('rule-input-type').value = r.match_type || 'contains';
  document.getElementById('rule-input-pattern').value = r.match_pattern || '';
  let payeePat = r.payee_pattern || '';
  let purposePat = r.purpose_pattern || '';
  if (fieldVal === 'both' && !payeePat && !purposePat && r.match_pattern && r.match_pattern.includes(' / ')) {
    const parts = r.match_pattern.split(' / ');
    payeePat = parts[0] || '';
    purposePat = parts.slice(1).join(' / ') || '';
  } else if (!payeePat && !purposePat) {
    if (fieldVal === 'payee') payeePat = r.match_pattern || '';
    else if (fieldVal === 'purpose') purposePat = r.match_pattern || '';
  }
  document.getElementById('rule-input-payee-pattern').value = payeePat;
  document.getElementById('rule-input-purpose-pattern').value = purposePat;
  onRuleFieldChanged('rule');

  document.getElementById('rule-input-category').value = r.category_id || '';
  setCategoryPickerValue('rule', r.category_id || '');
  document.getElementById('rule-input-transfer').checked = Boolean(r.is_transfer);
  populateRuleAccountSelect('rule-input-transfer-account', r.transfer_account_id);
  document.getElementById('rule-input-create-counterpart').checked = Boolean(r.create_counterpart);
  toggleRuleTransferFields();

  document.getElementById('rule-input-target-amount').value = (r.target_amount !== null && r.target_amount !== undefined) ? r.target_amount : '';
  document.getElementById('rule-input-amount-mode').value = r.amount_mode || 'exact';
  document.getElementById('rule-input-min-amount').value = r.min_amount || '';
  document.getElementById('rule-input-max-amount').value = r.max_amount || '';
  document.getElementById('rule-input-day').value = r.day_of_month || '';
  document.getElementById('rule-input-day-tolerance').value = r.day_tolerance || 0;
  
  renderRuleModalLabels(r.labels || []);
  document.getElementById('modal-rule-title').textContent = 'Kategorie-Regel bearbeiten';
  openModal('modal-rule');
}

async function saveRule(e) {
  e.preventDefault();
  const editId = document.getElementById('rule-edit-id').value;
  const selectedLabels = Array.from(document.querySelectorAll('input[name="rule_labels"]:checked'))
    .map(cb => parseInt(cb.value));

  const fieldVal = document.getElementById('rule-input-field').value;
  const singlePattern = document.getElementById('rule-input-pattern').value.trim();
  const payeePattern = document.getElementById('rule-input-payee-pattern').value.trim();
  const purposePattern = document.getElementById('rule-input-purpose-pattern').value.trim();

  const isTransfer = document.getElementById('rule-input-transfer').checked;
  const transferAccountVal = document.getElementById('rule-input-transfer-account').value;
  if (isTransfer && !transferAccountVal) {
    alert('Bitte wählen Sie ein Gegenkonto für die Umbuchung aus.');
    return;
  }

  const payload = {
    name: document.getElementById('rule-input-name').value.trim(),
    is_active: document.getElementById('rule-input-active').checked ? 1 : 0,
    match_field: fieldVal,
    match_type: document.getElementById('rule-input-type').value,
    match_pattern: (fieldVal === 'both') ? `${payeePattern} / ${purposePattern}` : singlePattern,
    payee_pattern: (fieldVal === 'both') ? payeePattern : (fieldVal === 'payee' ? singlePattern : ''),
    purpose_pattern: (fieldVal === 'both') ? purposePattern : (fieldVal === 'purpose' ? singlePattern : ''),
    category_id: document.getElementById('rule-input-category').value ? parseInt(document.getElementById('rule-input-category').value) : null,
    is_transfer: isTransfer ? 1 : 0,
    transfer_account_id: isTransfer ? parseInt(transferAccountVal) : null,
    create_counterpart: isTransfer && document.getElementById('rule-input-create-counterpart').checked ? 1 : 0,
    target_amount: document.getElementById('rule-input-target-amount').value ? parseFloat(document.getElementById('rule-input-target-amount').value) : null,
    amount_mode: document.getElementById('rule-input-amount-mode').value,
    min_amount: document.getElementById('rule-input-min-amount').value ? parseFloat(document.getElementById('rule-input-min-amount').value) : null,
    max_amount: document.getElementById('rule-input-max-amount').value ? parseFloat(document.getElementById('rule-input-max-amount').value) : null,
    day_of_month: document.getElementById('rule-input-day').value ? parseInt(document.getElementById('rule-input-day').value) : null,
    day_tolerance: parseInt(document.getElementById('rule-input-day-tolerance').value || 0),
    labels: selectedLabels
  };

  try {
    if (editId) {
      const res = await fetch(`/api/rules/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Serverfehler');
      }
    } else {
      const res = await fetch('/api/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Serverfehler');
      }
    }

    closeModal('modal-rule');
    loadRules();
  } catch (err) {
    alert('Fehler beim Speichern der Regel: ' + err.message);
  }
}

async function deleteRule(id) {
  if (!confirm('Regel löschen?')) return;
  await fetch(`/api/rules/${id}`, { method: 'DELETE' });
  loadRules();
}

function openCreateRecurringRuleModal() {
  document.getElementById('form-recurring-rule').reset();
  document.getElementById('rec-rule-edit-id').value = '';
  document.getElementById('rec-rule-input-interval').value = 'monthly';
  document.getElementById('rec-rule-input-field').value = 'either';
  document.getElementById('rec-rule-input-pattern').value = '';
  document.getElementById('rec-rule-input-payee-pattern').value = '';
  document.getElementById('rec-rule-input-purpose-pattern').value = '';
  onRuleFieldChanged('rec');
  document.getElementById('modal-rec-rule-title').textContent = 'Neue regelmäßige Buchungsregel';
  openModal('modal-recurring-rule');
}

function editRecurringRule(id) {
  const r = state.recurringRules.find(x => x.id === id);
  if (!r) return;

  document.getElementById('rec-rule-edit-id').value = r.id;
  document.getElementById('rec-rule-input-name').value = r.name;
  document.getElementById('rec-rule-input-interval').value = r.recurrence_interval || 'monthly';
  const fieldVal = r.match_field || 'either';
  document.getElementById('rec-rule-input-field').value = fieldVal;
  document.getElementById('rec-rule-input-pattern').value = r.match_pattern || '';

  let payeePat = r.payee_pattern || '';
  let purposePat = r.purpose_pattern || '';
  if (fieldVal === 'both' && !payeePat && !purposePat && r.match_pattern && r.match_pattern.includes(' / ')) {
    const parts = r.match_pattern.split(' / ');
    payeePat = parts[0] || '';
    purposePat = parts.slice(1).join(' / ') || '';
  } else if (!payeePat && !purposePat) {
    if (fieldVal === 'payee') payeePat = r.match_pattern || '';
    else if (fieldVal === 'purpose') purposePat = r.match_pattern || '';
  }
  document.getElementById('rec-rule-input-payee-pattern').value = payeePat;
  document.getElementById('rec-rule-input-purpose-pattern').value = purposePat;
  onRuleFieldChanged('rec');

  document.getElementById('rec-rule-input-target-amount').value = (r.target_amount !== null && r.target_amount !== undefined) ? r.target_amount : '';
  document.getElementById('rec-rule-input-amount-mode').value = r.amount_mode || '10';
  document.getElementById('rec-rule-input-day').value = r.day_of_month || '';
  document.getElementById('rec-rule-input-day-tolerance').value = r.day_tolerance || 3;

  document.getElementById('modal-rec-rule-title').textContent = 'Regelmäßige Regel bearbeiten';
  openModal('modal-recurring-rule');
}

async function saveRecurringRule(e) {
  e.preventDefault();
  const editId = document.getElementById('rec-rule-edit-id').value;

  const fieldVal = document.getElementById('rec-rule-input-field').value;
  const singlePattern = document.getElementById('rec-rule-input-pattern').value.trim();
  const payeePattern = document.getElementById('rec-rule-input-payee-pattern').value.trim();
  const purposePattern = document.getElementById('rec-rule-input-purpose-pattern').value.trim();

  const payload = {
    name: document.getElementById('rec-rule-input-name').value.trim(),
    match_field: fieldVal,
    match_type: 'contains',
    match_pattern: (fieldVal === 'both') ? `${payeePattern} / ${purposePattern}` : singlePattern,
    payee_pattern: (fieldVal === 'both') ? payeePattern : (fieldVal === 'payee' ? singlePattern : ''),
    purpose_pattern: (fieldVal === 'both') ? purposePattern : (fieldVal === 'purpose' ? singlePattern : ''),
    category_id: null,
    target_amount: document.getElementById('rec-rule-input-target-amount').value ? parseFloat(document.getElementById('rec-rule-input-target-amount').value) : null,
    amount_mode: document.getElementById('rec-rule-input-amount-mode').value,
    day_of_month: document.getElementById('rec-rule-input-day').value ? parseInt(document.getElementById('rec-rule-input-day').value) : null,
    day_tolerance: parseInt(document.getElementById('rec-rule-input-day-tolerance').value || 3),
    recurrence_interval: document.getElementById('rec-rule-input-interval').value
  };

  try {
    if (editId) {
      await fetch(`/api/recurring-rules/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch('/api/recurring-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    closeModal('modal-recurring-rule');
    await loadMetadata();
    loadRecurringRules();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Speichern: ' + err.message);
  }
}

async function deleteRecurringRule(id) {
  if (!confirm('Prognose-Regel löschen?')) return;
  await fetch(`/api/recurring-rules/${id}`, { method: 'DELETE' });
  await loadMetadata();
  loadRecurringRules();
  if (state.currentView === 'dashboard') loadDashboard();
}

async function applyRulesToAll() {
  if (!confirm(
    "Regeln anwenden:\n\n" +
    "Möchten Sie die aktiven Kategorie-Regeln auf alle noch unkategorisierten Buchungen anwenden?\n\n" +
    "(Buchungen mit bereits zugewiesener Kategorie bleiben unverändert)"
  )) {
    return;
  }

  const res = await fetch('/api/rules/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ only_uncategorized: true })
  }).then(r => r.json());

  if (res.updated > 0) {
    alert(`${res.updated} Buchung(en) wurden neu kategorisiert / angepasst.`);
  } else {
    alert("Keine Buchungen verändert – alle passenden Buchungen besitzen bereits eine Kategorie oder entsprechen nicht den Regeln.");
  }

  loadTransactions(state.filters.page);
  loadDashboard();
}

async function applyRecurringRulesToAll() {
  const res = await fetch('/api/recurring-rules/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }).then(r => r.json());

  if (res.updated > 0) {
    alert(`${res.updated} Buchung(en) wurden als regelmäßig markiert.`);
  } else {
    alert("Keine Buchungen verändert – alle passenden Buchungen entsprechen bereits den Regeln.");
  }

  loadTransactions(state.filters.page);
  loadDashboard();
}

// ============================================================================
// PAYEE CONTROLLERS & RENDERING
// ============================================================================
function renderPayeesTable() {
  const tbody = document.getElementById('payees-tbody');
  if (!tbody) return;

  const totalCount = (state.payees || []).length;
  let payees = filterRulesArray(state.payees);

  const countBadge = document.getElementById('rules-count-badge');
  if (countBadge) {
    countBadge.textContent = `${payees.length} von ${totalCount} Empfängern`;
  }

  if (payees.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="text-center py-8 text-slate-400">
          <i data-lucide="store" class="w-8 h-8 mx-auto mb-2 text-slate-300"></i>
          Keine Zahlungsempfänger gefunden
        </td>
      </tr>
    `;
    refreshIcons();
    return;
  }

  tbody.innerHTML = payees.map(p => {
    let catBadge = '<span class="text-slate-400 text-xs">—</span>';
    const catName = p.category_name || p.default_category_name;
    const catColor = p.category_color || p.default_category_color;
    if (catName) {
      catBadge = `
        <span class="badge" style="background-color: ${catColor || '#e2e8f0'}25; color: ${catColor || '#475569'}">
          ${escapeHtml(catName)}
        </span>
      `;
    }

    const orderUrlDisplay = p.order_url_template ? `<code class="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded text-[11px] truncate max-w-xs block font-mono" title="${escapeHtml(p.order_url_template)}">${escapeHtml(p.order_url_template)}</code>` : '<span class="text-slate-400 text-xs">—</span>';
    const orderRegexDisplay = p.order_id_regex ? `<code class="bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded text-[11px] truncate max-w-xs block font-mono" title="${escapeHtml(p.order_id_regex)}">${escapeHtml(p.order_id_regex)}</code>` : '<span class="text-slate-400 text-xs">—</span>';

    return `
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="py-2.5 px-3 font-semibold text-slate-900 whitespace-nowrap">
          <div class="flex items-center gap-1.5">
            <i data-lucide="store" class="w-4 h-4 text-slate-400"></i>
            <span>${escapeHtml(p.name)}</span>
          </div>
        </td>
        <td class="py-2.5 px-3 font-mono text-xs text-slate-700 whitespace-nowrap">
          <span class="bg-slate-100 text-slate-800 px-2 py-0.5 rounded font-mono">${escapeHtml(p.pattern)}</span>
        </td>
        <td class="py-2.5 px-3 whitespace-nowrap">
          ${catBadge}
        </td>
        <td class="py-2.5 px-3">
          ${orderUrlDisplay}
        </td>
        <td class="py-2.5 px-3 whitespace-nowrap">
          ${orderRegexDisplay}
        </td>
        <td class="py-2.5 px-3 text-right whitespace-nowrap">
          <button onclick="editPayee(${p.id})" title="Bearbeiten" class="p-1 text-slate-400 hover:text-brand-600 transition-colors"><i data-lucide="edit-3" class="w-4 h-4"></i></button>
          <button onclick="deletePayee(${p.id})" title="Löschen" class="p-1 text-slate-400 hover:text-rose-600 transition-colors"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
        </td>
      </tr>
    `;
  }).join('');

  refreshIcons();
}

function openCreatePayeeModal() {
  document.getElementById('modal-payee-title').textContent = 'Zahlungsempfänger anlegen';
  document.getElementById('form-payee').reset();
  document.getElementById('payee-edit-id').value = '';
  document.getElementById('payee-input-category').value = '';
  setCategoryPickerValue('payee', '');
  openModal('modal-payee');
}

function editPayee(id) {
  const p = (state.payees || []).find(x => x.id === id);
  if (!p) return;

  document.getElementById('modal-payee-title').textContent = 'Zahlungsempfänger bearbeiten';
  document.getElementById('payee-edit-id').value = p.id;
  document.getElementById('payee-input-name').value = p.name || '';
  document.getElementById('payee-input-pattern').value = p.pattern || '';
  document.getElementById('payee-input-category').value = p.default_category_id || '';
  setCategoryPickerValue('payee', p.default_category_id || '');
  document.getElementById('payee-input-order-url-template').value = p.order_url_template || '';
  document.getElementById('payee-input-order-id-regex').value = p.order_id_regex || '';

  openModal('modal-payee');
}

async function savePayee(e) {
  e.preventDefault();
  const editId = document.getElementById('payee-edit-id').value;
  const catVal = document.getElementById('payee-input-category').value;

  const payload = {
    name: document.getElementById('payee-input-name').value.trim(),
    pattern: document.getElementById('payee-input-pattern').value.trim(),
    default_category_id: catVal ? parseInt(catVal, 10) : null,
    order_url_template: document.getElementById('payee-input-order-url-template').value.trim() || '',
    order_id_regex: document.getElementById('payee-input-order-id-regex').value.trim() || ''
  };

  try {
    let res;
    if (editId) {
      res = await fetch(`/api/payees/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      res = await fetch('/api/payees', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }

    closeModal('modal-payee');
    await loadMetadata();
    loadPayees();
  } catch (err) {
    alert('Fehler beim Speichern des Zahlungsempfängers: ' + err.message);
  }
}

async function deletePayee(id) {
  if (!confirm('Zahlungsempfänger wirklich löschen?')) return;
  try {
    const res = await fetch(`/api/payees/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    await loadMetadata();
    loadPayees();
  } catch (err) {
    alert('Fehler beim Löschen des Zahlungsempfängers: ' + err.message);
  }
}

async function applyPayeesRetroactively() {
  if (!confirm('Möchten Sie die Zahlungsempfänger rückwirkend auf alle Buchungen anwenden?')) return;
  try {
    const res = await fetch('/api/payees/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    }).then(r => r.json());

    if (res.updated > 0) {
      alert(`${res.updated} Buchung(en) wurden mit Zahlungsempfängern verknüpft.`);
    } else {
      alert('Keine weiteren Buchungen verknüpft.');
    }

    loadTransactions(state.filters.page);
  } catch (err) {
    alert('Fehler beim Anwenden der Zahlungsempfänger: ' + err.message);
  }
}

async function openRuleTesterModal(preselectRuleId = null, preselectTxId = null) {
  try {
    const [catRules, recRules, txRes] = await Promise.all([
      fetch('/api/rules').then(r => r.json()).catch(() => []),
      fetch('/api/recurring-rules').then(r => r.json()).catch(() => []),
      fetch('/api/transactions?limit=200').then(r => r.json()).catch(() => ({ transactions: [] }))
    ]);

    state.rules = catRules;
    state.recurringRules = recRules;
    state.testerTransactions = txRes.transactions || [];

    if (preselectTxId) {
      const exists = state.testerTransactions.some(t => String(t.id) === String(preselectTxId));
      if (!exists) {
        const singleTx = await getTransactionById(preselectTxId);
        if (singleTx) {
          state.testerTransactions.unshift(singleTx);
        }
      }
    }

    const ruleSelect = document.getElementById('tester-select-rule');
    let ruleOptionsHtml = `<option value="all">⚡ Alle Regeln automatisch durchprüfen</option>`;
    
    if (catRules.length > 0) {
      ruleOptionsHtml += `<optgroup label="Kategorie- & Label-Regeln">`;
      catRules.forEach(r => {
        ruleOptionsHtml += `<option value="cat_${r.id}">[Kategorie] ${escapeHtml(r.name)} (${escapeHtml(r.category_name || 'Ohne Kat')})</option>`;
      });
      ruleOptionsHtml += `</optgroup>`;
    }

    if (recRules.length > 0) {
      ruleOptionsHtml += `<optgroup label="Regelmäßige Buchungsregeln">`;
      recRules.forEach(r => {
        ruleOptionsHtml += `<option value="rec_${r.id}">[Regelmäßig] ${escapeHtml(r.name)}</option>`;
      });
      ruleOptionsHtml += `</optgroup>`;
    }

    ruleSelect.innerHTML = ruleOptionsHtml;

    const txSelect = document.getElementById('tester-select-tx');
    let txOptionsHtml = `<option value="">Manuelle Eingabe / Keine DB-Buchung gewählt</option>`;
    state.testerTransactions.forEach(t => {
      const dateStr = formatDate(t.date);
      const amtStr = formatCurrency(t.amount);
      const payeeStr = t.payee ? escapeHtml(t.payee) : 'Unbekannt';
      const purposeStr = t.purpose ? ` — ${escapeHtml(t.purpose)}` : '';
      txOptionsHtml += `<option value="${t.id}">${dateStr} | ${amtStr} | ${payeeStr}${purposeStr}</option>`;
    });
    txSelect.innerHTML = txOptionsHtml;

    if (preselectRuleId) {
      const sId = String(preselectRuleId);
      if (sId.startsWith('cat_') || sId.startsWith('rec_') || sId === 'all') {
        ruleSelect.value = sId;
      } else {
        ruleSelect.value = `cat_${sId}`;
      }
    } else {
      ruleSelect.value = "all";
    }

    if (preselectTxId) {
      txSelect.value = String(preselectTxId);
      onTesterTxSelected();
    } else {
      if (state.testerTransactions.length > 0 && !document.getElementById('tester-input-payee').value) {
        txSelect.value = String(state.testerTransactions[0].id);
        onTesterTxSelected();
      } else {
        runLiveRuleTest();
      }
    }

    openModal('modal-rule-tester');
  } catch (err) {
    console.error('Fehler beim Öffnen des Rule Testers:', err);
  }
}

function onTesterTxSelected() {
  const txId = document.getElementById('tester-select-tx').value;
  const txDetailsDiv = document.getElementById('tester-tx-details');
  const txDetailsContent = document.getElementById('tester-tx-details-content');

  if (!txId) {
    if (txDetailsDiv) txDetailsDiv.classList.add('hidden');
    runLiveRuleTest();
    return;
  }

  const tx = (state.testerTransactions || []).find(t => String(t.id) === String(txId));
  if (tx) {
    document.getElementById('tester-input-payee').value = tx.payee || '';
    document.getElementById('tester-input-purpose').value = tx.purpose || '';
    document.getElementById('tester-input-amount').value = tx.amount !== undefined ? tx.amount : '';
    document.getElementById('tester-input-date').value = tx.date || '';

    if (txDetailsDiv && txDetailsContent) {
      txDetailsDiv.classList.remove('hidden');
      txDetailsContent.innerHTML = `
        <div><strong>Datum:</strong> ${formatDate(tx.date)}</div>
        <div><strong>Betrag:</strong> ${formatCurrency(tx.amount)}</div>
        <div><strong>Empfänger:</strong> ${escapeHtml(tx.payee || '—')}</div>
        <div><strong>Zweck:</strong> ${escapeHtml(tx.purpose || '—')}</div>
        <div><strong>Konto:</strong> ${escapeHtml(tx.account_name || '—')}</div>
        <div><strong>Aktuelle Kat:</strong> ${tx.category_name ? escapeHtml(tx.category_name) : 'Keine'}</div>
      `;
    }
  }

  runLiveRuleTest();
}

async function runLiveRuleTest() {
  const selectedRule = document.getElementById('tester-select-rule').value;
  const payee = document.getElementById('tester-input-payee').value;
  const purpose = document.getElementById('tester-input-purpose').value;
  const amtVal = document.getElementById('tester-input-amount').value;
  const amount = amtVal !== '' ? parseFloat(amtVal) : 0.0;
  const date = document.getElementById('tester-input-date').value;

  const resultsContainer = document.getElementById('tester-results-container');
  const statusBanner = document.getElementById('tester-status-banner');
  const checksList = document.getElementById('tester-checks-list');

  if (!resultsContainer || !statusBanner || !checksList) return;

  resultsContainer.classList.remove('hidden');

  try {
    const res = await fetch('/api/rules/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rule: selectedRule || 'all',
        transaction: { payee, purpose, amount, date }
      })
    }).then(r => r.json());

    if (res.mode === 'all') {
      if (res.matched) {
        const catMatch = res.matched_category_rule;
        const recMatch = res.matched_recurring_rule;
        
        let matchInfo = '';
        if (catMatch) matchInfo += `Kategorie-Regel: <strong>${escapeHtml(catMatch.rule_name)}</strong>`;
        if (recMatch) matchInfo += `${matchInfo ? ' | ' : ''}Regelmäßige Regel: <strong>${escapeHtml(recMatch.rule_name)}</strong>`;

        statusBanner.className = "p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 flex items-center justify-between shadow-xs";
        statusBanner.innerHTML = `
          <div>
            <div class="font-bold text-sm flex items-center gap-2">
              <i data-lucide="check-circle-2" class="w-5 h-5 text-emerald-600"></i>
              <span>✅ REGEL GREIFT! Mindestens eine Regel erkennt diese Buchung.</span>
            </div>
            <p class="text-xs text-emerald-800 mt-1">${matchInfo}</p>
          </div>
        `;
      } else {
        statusBanner.className = "p-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 flex items-center justify-between shadow-xs";
        statusBanner.innerHTML = `
          <div>
            <div class="font-bold text-sm flex items-center gap-2">
              <i data-lucide="x-circle" class="w-5 h-5 text-amber-600"></i>
              <span>❌ KEINE REGEL GREIFT für diese Buchung!</span>
            </div>
            <p class="text-xs text-amber-800 mt-1">Keine der vorhandenen Regeln erfüllt alle Kriterien für diesen Empfänger/Verwendungszweck/Betrag.</p>
          </div>
        `;
      }

      let listHtml = '';
      if (res.category_rules_results && res.category_rules_results.length > 0) {
        listHtml += `<div class="font-bold text-xs text-slate-700 mt-2 mb-1">Kategorie-Regeln:</div>`;
        res.category_rules_results.forEach(r => {
          const isMatch = r.matched;
          listHtml += `
            <div class="p-3 rounded-xl border ${isMatch ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200 bg-slate-50'} space-y-1">
              <div class="flex items-center justify-between">
                <span class="font-bold text-slate-900">${escapeHtml(r.rule_name)}</span>
                <span class="badge ${isMatch ? 'bg-emerald-100 text-emerald-800 font-bold' : 'bg-slate-200 text-slate-600'}">${isMatch ? '✔ ERKANNT' : '✖ NICHT ERKANNT'}</span>
              </div>
              <p class="text-xs ${isMatch ? 'text-emerald-800 font-medium' : 'text-slate-600'}">${escapeHtml(r.summary)}</p>
            </div>
          `;
        });
      }

      if (res.recurring_rules_results && res.recurring_rules_results.length > 0) {
        listHtml += `<div class="font-bold text-xs text-slate-700 mt-3 mb-1">Regelmäßige Buchungsregeln:</div>`;
        res.recurring_rules_results.forEach(r => {
          const isMatch = r.matched;
          listHtml += `
            <div class="p-3 rounded-xl border ${isMatch ? 'border-indigo-200 bg-indigo-50/50' : 'border-slate-200 bg-slate-50'} space-y-1">
              <div class="flex items-center justify-between">
                <span class="font-bold text-slate-900">${escapeHtml(r.rule_name)}</span>
                <span class="badge ${isMatch ? 'bg-indigo-100 text-indigo-800 font-bold' : 'bg-slate-200 text-slate-600'}">${isMatch ? '✔ ERKANNT' : '✖ NICHT ERKANNT'}</span>
              </div>
              <p class="text-xs ${isMatch ? 'text-indigo-800 font-medium' : 'text-slate-600'}">${escapeHtml(r.summary)}</p>
            </div>
          `;
        });
      }

      if (!listHtml) listHtml = `<div class="text-slate-400 text-xs italic">Keine Regeln zum Prüfen vorhanden.</div>`;
      checksList.innerHTML = listHtml;

    } else {
      const isMatch = res.matched;
      if (isMatch) {
        statusBanner.className = "p-4 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 flex items-center justify-between shadow-xs";
        statusBanner.innerHTML = `
          <div>
            <div class="font-bold text-sm flex items-center gap-2">
              <i data-lucide="check-circle-2" class="w-5 h-5 text-emerald-600"></i>
              <span>✅ DIE REGEL GREIFT! (Match)</span>
            </div>
            <p class="text-xs text-emerald-800 mt-1">${escapeHtml(res.summary)}</p>
          </div>
        `;
      } else {
        statusBanner.className = "p-4 rounded-xl border border-rose-200 bg-rose-50 text-rose-900 flex items-center justify-between shadow-xs";
        statusBanner.innerHTML = `
          <div>
            <div class="font-bold text-sm flex items-center gap-2">
              <i data-lucide="alert-circle" class="w-5 h-5 text-rose-600"></i>
              <span>❌ DIE REGEL GREIFT NICHT! (Kein Match)</span>
            </div>
            <p class="text-xs text-rose-800 font-medium mt-1">${escapeHtml(res.summary)}</p>
          </div>
        `;
      }

      if (res.checks && res.checks.length > 0) {
        checksList.innerHTML = res.checks.map(c => `
          <div class="p-3 rounded-xl border ${c.passed ? 'border-emerald-200 bg-emerald-50/30' : 'border-rose-200 bg-rose-50/50'} flex items-start justify-between gap-3">
            <div class="space-y-0.5">
              <div class="font-bold text-xs ${c.passed ? 'text-emerald-950' : 'text-rose-950'} flex items-center gap-1.5">
                <span>${c.passed ? '✔' : '✖'}</span>
                <span>${escapeHtml(c.criterion)}</span>
              </div>
              <div class="text-xs text-slate-700">${escapeHtml(c.detail)}</div>
            </div>
            <span class="badge ${c.passed ? 'bg-emerald-100 text-emerald-800 font-bold' : 'bg-rose-100 text-rose-800 font-bold'}">
              ${c.passed ? 'ERFÜLLT' : 'FEHLGESCHLAGEN'}
            </span>
          </div>
        `).join('');
      } else {
        checksList.innerHTML = `<div class="text-slate-400 text-xs italic">Keine detaillierten Kriterien angegeben.</div>`;
      }
    }

    refreshIcons();
  } catch (err) {
    statusBanner.className = "p-4 rounded-xl border border-rose-200 bg-rose-50 text-rose-900";
    statusBanner.innerHTML = `<div class="font-bold text-xs text-rose-700">Fehler beim Ausführen der Regelprüfung: ${escapeHtml(err.message)}</div>`;
  }
}

function renderRuleModalLabels(selected = []) {
  const container = document.getElementById('rule-input-labels-container');
  container.innerHTML = state.labels.map(l => `
    <label class="cursor-pointer">
      <input type="checkbox" name="rule_labels" value="${l.id}" ${selected.includes(l.id) ? 'checked' : ''} class="hidden peer">
      <span class="badge peer-checked:ring-2 peer-checked:ring-offset-1 select-none" style="background-color: ${l.color}20; color: ${l.color}; --tw-ring-color: ${l.color}">
        ${escapeHtml(l.name)}
      </span>
    </label>
  `).join('');
}

function onRuleFieldChanged(prefix) {
  let field = '';
  if (prefix === 'rule') field = document.getElementById('rule-input-field').value;
  else if (prefix === 'rec') field = document.getElementById('rec-rule-input-field').value;
  else if (prefix === 'auto-cat') field = document.getElementById('auto-cat-field').value;
  else if (prefix === 'auto-rec') field = document.getElementById('auto-rec-field').value;

  const isBoth = (field === 'both');
  const containerPrefix = (prefix === 'rec') ? 'rec-rule' : prefix;
  const singleContainer = document.getElementById(`${containerPrefix}-single-pattern-container`);
  const dualContainer = document.getElementById(`${containerPrefix}-dual-pattern-container`);

  if (singleContainer && dualContainer) {
    singleContainer.classList.toggle('hidden', isBoth);
    dualContainer.classList.toggle('hidden', !isBoth);
  }
}

// ============================================================================
// AUTOMATIC RULE GENERATION FROM SELECTION
// ============================================================================
function findCommonTextPattern(txs) {
  const payees = txs.map(t => (t.payee || '').trim()).filter(Boolean);
  const purposes = txs.map(t => (t.purpose || '').trim()).filter(Boolean);

  function extractCommonString(strArr) {
    if (!strArr || strArr.length === 0) return '';
    if (strArr.length === 1) return strArr[0];

    // Return verbatim if all strings are identical (case-insensitive)
    const firstLower = strArr[0].toLowerCase();
    if (strArr.every(s => s.toLowerCase() === firstLower)) {
      return strArr[0];
    }

    // Split solely on whitespace without stripping punctuation
    const tokenLists = strArr.map(s => s.split(/\s+/).filter(w => w.length >= 2));
    if (tokenLists.length === 0 || tokenLists[0].length === 0) return '';

    const common = [];
    for (const token of tokenLists[0]) {
      const lower = token.toLowerCase();
      if (tokenLists.every(list => list.some(w => w.toLowerCase() === lower))) {
        if (!common.some(c => c.toLowerCase() === lower)) {
          common.push(token);
        }
      }
    }
    return common.join(' ');
  }

  const commonPayee = extractCommonString(payees);
  const commonPurpose = extractCommonString(purposes);

  const hasPayee = commonPayee && commonPayee.length >= 2;
  const hasPurpose = commonPurpose && commonPurpose.length >= 2;

  if (hasPayee && hasPurpose) {
    return {
      field: 'both',
      payeePattern: commonPayee,
      purposePattern: commonPurpose,
      pattern: `${commonPayee} / ${commonPurpose}`
    };
  } else if (hasPayee) {
    return {
      field: 'payee',
      payeePattern: commonPayee,
      purposePattern: commonPurpose || (purposes[0] || ''),
      pattern: commonPayee
    };
  } else if (hasPurpose) {
    return {
      field: 'purpose',
      payeePattern: commonPayee || (payees[0] || ''),
      purposePattern: commonPurpose,
      pattern: commonPurpose
    };
  } else {
    return {
      field: 'either',
      payeePattern: payees[0] || '',
      purposePattern: purposes[0] || '',
      pattern: payees[0] || purposes[0] || ''
    };
  }
}

function analyzeAmounts(txs) {
  const amounts = txs.map(t => parseFloat(t.amount) || 0);
  if (amounts.length === 0) return { targetAmount: null, amountMode: 'exact' };

  const minAmt = Math.min(...amounts);
  const maxAmt = Math.max(...amounts);
  const avgAmt = roundTwo(amounts.reduce((a, b) => a + b, 0) / amounts.length);

  if (Math.abs(maxAmt - minAmt) < 0.01) {
    return { targetAmount: avgAmt, amountMode: 'exact' };
  }

  const absAvg = Math.abs(avgAmt);
  if (absAvg > 0) {
    const maxDiffPct = (Math.max(Math.abs(maxAmt - avgAmt), Math.abs(minAmt - avgAmt)) / absAvg) * 100;
    if (maxDiffPct <= 5) return { targetAmount: avgAmt, amountMode: '5' };
    if (maxDiffPct <= 10) return { targetAmount: avgAmt, amountMode: '10' };
    if (maxDiffPct <= 15) return { targetAmount: avgAmt, amountMode: '15' };
    if (maxDiffPct <= 20) return { targetAmount: avgAmt, amountMode: '20' };
  }

  return { targetAmount: avgAmt, amountMode: 'exact' };
}

function analyzeRecurrence(txs) {
  if (!txs || txs.length < 2) {
    const dateObj = (txs && txs[0] && txs[0].date) ? new Date(txs[0].date) : new Date();
    return {
      isCandidate: false,
      interval: 'monthly',
      dayOfMonth: dateObj.getDate() || 1,
      dayTolerance: 3,
      avgGap: 30
    };
  }

  const dates = txs
    .map(t => t.date ? new Date(t.date) : null)
    .filter(Boolean)
    .sort((a, b) => a - b);

  if (dates.length < 2) {
    return { isCandidate: false, interval: 'monthly', dayOfMonth: 1, dayTolerance: 3, avgGap: 30 };
  }

  const gaps = [];
  for (let i = 0; i < dates.length - 1; i++) {
    const diffDays = Math.round(Math.abs(dates[i+1] - dates[i]) / (1000 * 60 * 60 * 24));
    gaps.push(diffDays);
  }

  const avgGap = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length);
  let interval = 'monthly';
  if (avgGap >= 5 && avgGap <= 12) interval = 'weekly';
  else if (avgGap >= 20 && avgGap <= 45) interval = 'monthly';
  else if (avgGap >= 70 && avgGap <= 110) interval = 'quarterly';
  else if (avgGap >= 300 && avgGap <= 400) interval = 'yearly';

  const days = dates.map(d => d.getDate());
  const avgDay = Math.round(days.reduce((a, b) => a + b, 0) / days.length);
  const maxDev = Math.max(...days.map(d => Math.abs(d - avgDay)));
  const dayTolerance = Math.max(2, Math.min(10, Math.ceil(maxDev) + 1));

  return {
    isCandidate: true,
    interval,
    dayOfMonth: avgDay,
    dayTolerance,
    avgGap
  };
}

function analyzeCategoryAndLabels(txs) {
  const catCounts = {};
  txs.forEach(t => {
    if (t.category_id) catCounts[t.category_id] = (catCounts[t.category_id] || 0) + 1;
  });

  let bestCatId = null;
  let maxCat = 0;
  for (const [cid, cnt] of Object.entries(catCounts)) {
    if (cnt > maxCat) {
      maxCat = cnt;
      bestCatId = parseInt(cid);
    }
  }

  const labelCounts = {};
  txs.forEach(t => {
    if (t.labels && Array.isArray(t.labels)) {
      t.labels.forEach(l => {
        const lid = typeof l === 'object' ? l.id : l;
        labelCounts[lid] = (labelCounts[lid] || 0) + 1;
      });
    }
  });

  const commonLabelIds = Object.keys(labelCounts)
    .filter(lid => labelCounts[lid] >= Math.ceil(txs.length / 2))
    .map(lid => parseInt(lid));

  return { categoryId: bestCatId, labelIds: commonLabelIds };
}

function renderAutoRuleLabels(selected = []) {
  const container = document.getElementById('auto-cat-labels-container');
  if (!container) return;
  container.innerHTML = state.labels.map(l => `
    <label class="cursor-pointer">
      <input type="checkbox" name="auto_cat_labels" value="${l.id}" ${selected.includes(l.id) ? 'checked' : ''} class="hidden peer">
      <span class="badge peer-checked:ring-2 peer-checked:ring-offset-1 select-none" style="background-color: ${l.color}20; color: ${l.color}; --tw-ring-color: ${l.color}">
        ${escapeHtml(l.name)}
      </span>
    </label>
  `).join('');
}

function generateRuleFromSelection() {
  if (!state.selectedTxIds || state.selectedTxIds.size === 0) {
    alert('Bitte wähle Buchungen in der Transaktionsliste aus.');
    return;
  }

  const selectedTxs = (state.currentTransactions || [])
    .filter(t => state.selectedTxIds.has(t.id));

  if (selectedTxs.length === 0) {
    alert('Keine gültigen Buchungen für die Regelgenerierung gefunden.');
    return;
  }

  const textRes = findCommonTextPattern(selectedTxs);
  const amountRes = analyzeAmounts(selectedTxs);
  const recRes = analyzeRecurrence(selectedTxs);
  const catLabelRes = analyzeCategoryAndLabels(selectedTxs);

  const pattern = textRes.pattern || (selectedTxs[0].payee || selectedTxs[0].purpose || '');
  const ruleBaseName = pattern ? `Regel: ${pattern}` : 'Automatisch generierte Regel';
  const recBaseName = pattern ? `Regelmäßig: ${pattern}` : 'Wiederkehrende Regel';

  setCategoryPickerValue('auto-cat', catLabelRes.categoryId || '');

  document.getElementById('auto-cat-name').value = ruleBaseName;
  document.getElementById('auto-cat-field').value = textRes.field || 'either';
  document.getElementById('auto-cat-type').value = 'contains';
  document.getElementById('auto-cat-pattern').value = textRes.pattern || '';
  document.getElementById('auto-cat-payee-pattern').value = textRes.payeePattern || '';
  document.getElementById('auto-cat-purpose-pattern').value = textRes.purposePattern || '';
  onRuleFieldChanged('auto-cat');

  document.getElementById('auto-cat-target-amount').value = amountRes.targetAmount !== null ? amountRes.targetAmount : '';
  document.getElementById('auto-cat-amount-mode').value = amountRes.amountMode;
  const isAllTransfer = selectedTxs.every(t => t.is_transfer);
  document.getElementById('auto-cat-transfer').checked = isAllTransfer;
  const commonTransferAcc = selectedTxs.find(t => t.transfer_account_id)?.transfer_account_id || null;
  populateRuleAccountSelect('auto-cat-transfer-account', commonTransferAcc);
  document.getElementById('auto-cat-create-counterpart').checked = false;
  toggleAutoRuleTransferFields();
  renderAutoRuleLabels(catLabelRes.labelIds);

  document.getElementById('auto-rec-name').value = recBaseName;
  document.getElementById('auto-rec-interval').value = recRes.interval;
  document.getElementById('auto-rec-field').value = textRes.field || 'either';
  document.getElementById('auto-rec-pattern').value = textRes.pattern || '';
  document.getElementById('auto-rec-payee-pattern').value = textRes.payeePattern || '';
  document.getElementById('auto-rec-purpose-pattern').value = textRes.purposePattern || '';
  onRuleFieldChanged('auto-rec');

  document.getElementById('auto-rec-target-amount').value = amountRes.targetAmount !== null ? amountRes.targetAmount : '';
  document.getElementById('auto-rec-amount-mode').value = amountRes.amountMode;
  document.getElementById('auto-rec-day').value = recRes.dayOfMonth;
  document.getElementById('auto-rec-day-tolerance').value = recRes.dayTolerance;

  const summaryContainer = document.getElementById('auto-rule-summary-chips');
  const catObj = state.categories.find(c => String(c.id) === String(catLabelRes.categoryId));
  const intervalNames = { weekly: 'Wöchentlich', monthly: 'Monatlich', quarterly: 'Vierteljährlich', yearly: 'Jährlich' };
  const fieldDesc = { both: 'Empfänger & Zweck', payee: 'Empfänger', purpose: 'Verwendungszweck', either: 'Oder' };

  summaryContainer.innerHTML = `
    <span class="badge bg-amber-100 text-amber-900 font-semibold">🔍 Muster (${fieldDesc[textRes.field]}): "${escapeHtml(pattern || 'Keines')}"</span>
    <span class="badge bg-indigo-100 text-indigo-900 font-semibold">📊 ${selectedTxs.length} Buchungen</span>
    ${catObj ? `<span class="badge bg-emerald-100 text-emerald-900 font-semibold">📂 Kat: ${escapeHtml(catObj.name)}</span>` : ''}
    ${amountRes.targetAmount !== null ? `<span class="badge bg-cyan-100 text-cyan-900 font-semibold">💰 ~${formatCurrency(amountRes.targetAmount)} (${amountRes.amountMode === 'exact' ? 'Exakt' : `± ${amountRes.amountMode}%`})</span>` : ''}
    <span class="badge bg-purple-100 text-purple-900 font-semibold">📅 Intervall: ${intervalNames[recRes.interval]} (Tag ~${recRes.dayOfMonth})</span>
  `;

  document.getElementById('auto-rule-subtitle').textContent = `Regelvorschlag aus ${selectedTxs.length} ausgewählten Buchungen`;
  
  document.getElementById('auto-enable-cat-rule').checked = true;
  document.getElementById('auto-enable-rec-rule').checked = true;
  toggleAutoRuleSection('cat');
  toggleAutoRuleSection('rec');

  openModal('modal-auto-rule');
}

function toggleAutoRuleSection(type) {
  if (type === 'cat') {
    const enabled = document.getElementById('auto-enable-cat-rule').checked;
    document.getElementById('auto-cat-rule-fields').classList.toggle('hidden', !enabled);
  } else if (type === 'rec') {
    const enabled = document.getElementById('auto-enable-rec-rule').checked;
    document.getElementById('auto-rec-rule-fields').classList.toggle('hidden', !enabled);
  }
}

function toggleAutoRuleTransferFields() {
  const isTransfer = document.getElementById('auto-cat-transfer').checked;
  const sec = document.getElementById('auto-cat-transfer-section');
  if (sec) {
    sec.classList.toggle('hidden', !isTransfer);
  }
}

async function saveAutoGeneratedRules(e) {
  e.preventDefault();

  const enableCat = document.getElementById('auto-enable-cat-rule').checked;
  const enableRec = document.getElementById('auto-enable-rec-rule').checked;

  if (!enableCat && !enableRec) {
    alert('Bitte wähle mindestens eine Regelart zum Erstellen aus.');
    return;
  }

  const btn = document.getElementById('btn-submit-auto-rule');
  if (btn) btn.disabled = true;

  try {
    let createdCount = 0;

    if (enableCat) {
      const selectedLabels = Array.from(document.querySelectorAll('input[name="auto_cat_labels"]:checked'))
        .map(cb => parseInt(cb.value));

      const catField = document.getElementById('auto-cat-field').value;
      const catSingle = document.getElementById('auto-cat-pattern').value.trim();
      const catPayee = document.getElementById('auto-cat-payee-pattern').value.trim();
      const catPurpose = document.getElementById('auto-cat-purpose-pattern').value.trim();

      const isTransfer = document.getElementById('auto-cat-transfer').checked;
      const transferAccVal = document.getElementById('auto-cat-transfer-account').value;
      if (isTransfer && !transferAccVal) {
        alert('Bitte wählen Sie ein Gegenkonto für die Umbuchung aus.');
        if (btn) btn.disabled = false;
        return;
      }

      const catPayload = {
        name: document.getElementById('auto-cat-name').value.trim(),
        is_active: 1,
        match_field: catField,
        match_type: document.getElementById('auto-cat-type').value,
        match_pattern: (catField === 'both') ? `${catPayee} / ${catPurpose}` : catSingle,
        payee_pattern: (catField === 'both') ? catPayee : (catField === 'payee' ? catSingle : ''),
        purpose_pattern: (catField === 'both') ? catPurpose : (catField === 'purpose' ? catSingle : ''),
        category_id: document.getElementById('auto-cat-category').value ? parseInt(document.getElementById('auto-cat-category').value) : null,
        is_transfer: isTransfer ? 1 : 0,
        transfer_account_id: isTransfer ? parseInt(transferAccVal) : null,
        create_counterpart: isTransfer && document.getElementById('auto-cat-create-counterpart').checked ? 1 : 0,
        target_amount: document.getElementById('auto-cat-target-amount').value ? parseFloat(document.getElementById('auto-cat-target-amount').value) : null,
        amount_mode: document.getElementById('auto-cat-amount-mode').value,
        priority: 10,
        labels: selectedLabels
      };

      const res = await fetch('/api/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(catPayload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Fehler beim Erstellen der Kategorie-Regel');
      }
      createdCount++;
    }

    if (enableRec) {
      const recField = document.getElementById('auto-rec-field').value;
      const recSingle = document.getElementById('auto-rec-pattern').value.trim();
      const recPayee = document.getElementById('auto-rec-payee-pattern').value.trim();
      const recPurpose = document.getElementById('auto-rec-purpose-pattern').value.trim();

      const recPayload = {
        name: document.getElementById('auto-rec-name').value.trim(),
        match_field: recField,
        match_type: 'contains',
        match_pattern: (recField === 'both') ? `${recPayee} / ${recPurpose}` : recSingle,
        payee_pattern: (recField === 'both') ? recPayee : (recField === 'payee' ? recSingle : ''),
        purpose_pattern: (recField === 'both') ? recPurpose : (recField === 'purpose' ? recSingle : ''),
        target_amount: document.getElementById('auto-rec-target-amount').value ? parseFloat(document.getElementById('auto-rec-target-amount').value) : null,
        amount_mode: document.getElementById('auto-rec-amount-mode').value,
        day_of_month: document.getElementById('auto-rec-day').value ? parseInt(document.getElementById('auto-rec-day').value) : null,
        day_tolerance: parseInt(document.getElementById('auto-rec-day-tolerance').value || 3),
        recurrence_interval: document.getElementById('auto-rec-interval').value
      };

      await fetch('/api/recurring-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(recPayload)
      });
      createdCount++;
    }

    if (enableCat) {
      await fetch('/api/rules/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ only_uncategorized: true })
      });
    }

    if (enableRec) {
      await fetch('/api/recurring-rules/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
    }

    closeModal('modal-auto-rule');
    clearTxSelection();
    await loadMetadata();
    await loadTransactions(state.filters.page);
    if (state.currentView === 'rules') loadRules();
    if (state.currentView === 'dashboard') loadDashboard();

    alert(`${createdCount} automatisch abgeleitete Regel(n) erfolgreich erstellt und auf Buchungen angewendet!`);

  } catch (err) {
    alert('Fehler beim Speichern der Regeln: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ============================================================================
// ACCOUNTS & LABELS VIEW
// ============================================================================
function loadAccountsList() {
  const typeLabels = {
    checking: 'Girokonto',
    savings: 'Tagesgeld / Sparen',
    credit: 'Kreditkarte',
    loan: 'Kredit / Darlehen',
    paypal: 'PayPal',
    cash: 'Bargeld'
  };

  const accList = document.getElementById('accounts-manager-list');
  if (!accList) return;
  accList.innerHTML = (state.accounts || []).map(a => {
    const isIncluded = a.include_in_net_worth !== false && a.include_in_net_worth !== 0;
    const netWorthBadge = isIncluded
      ? `<span class="badge bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px]">Im Gesamtvermögen</span>`
      : `<span class="badge bg-amber-50 text-amber-800 border border-amber-300 text-[10px]">Separat (z. B. Kredit)</span>`;

    const hasFinTS = Boolean(a.fints_blz && a.fints_user_id);

    return `
      <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 hover:bg-slate-100/60 transition-colors">
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-xl flex items-center justify-center text-white shadow-sm flex-shrink-0" style="background-color: ${a.color}">
            <i data-lucide="${a.icon || 'landmark'}" class="w-5 h-5"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <span class="font-bold text-slate-800 text-sm md:text-base">${escapeHtml(a.name)}</span>
              <span class="text-xs text-slate-500 font-medium">(${typeLabels[a.account_type] || a.account_type})</span>
            </div>
            <div class="flex flex-wrap items-center gap-2 mt-0.5 text-xs">
              <span class="text-slate-400">Anfangssaldo: <b>${formatCurrency(a.initial_balance)}</b></span>
              <span>-</span>
              ${netWorthBadge}
            </div>
          </div>
        </div>

        <div class="flex items-center justify-between w-full sm:w-auto sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200">
          <div class="text-right sm:min-w-[130px]">
            <div class="text-[11px] text-slate-400">Aktueller Stand</div>
            <div class="font-bold text-base ${a.current_balance >= 0 ? 'text-slate-900' : 'text-rose-600'}">
              ${formatCurrency(a.current_balance)}
            </div>
          </div>
          <div class="flex items-center justify-end w-24">
            ${hasFinTS ? `
            <button onclick="openFinTSSyncModal(${a.id})" title="Direkt online synchronisieren" class="p-1.5 text-blue-600 hover:bg-blue-100 rounded-lg transition-colors">
              <i data-lucide="refresh-cw" class="w-4 h-4"></i>
            </button>
            ` : ''}
            <button onclick="editAccount(${a.id})" title="Konto bearbeiten" class="p-1.5 text-slate-500 hover:text-brand-600 hover:bg-slate-200 rounded-lg transition-colors">
              <i data-lucide="edit-3" class="w-4 h-4"></i>
            </button>
            <button onclick="deleteAccount(${a.id})" title="Konto löschen" class="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors">
              <i data-lucide="trash-2" class="w-4 h-4"></i>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function loadLabelsList() {
  const lblList = document.getElementById('labels-manager-list');
  if (!lblList) return;
  lblList.innerHTML = (state.labels || []).map(l => `
    <div class="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200">
      <div class="flex items-center gap-2">
        <span class="badge" style="background-color: ${l.color}20; color: ${l.color}">
          ${escapeHtml(l.name)}
        </span>
      </div>
      <div class="flex items-center gap-1">
        <button onclick="editLabel(${l.id})" title="Label bearbeiten" class="p-1 text-slate-400 hover:text-brand-600 transition-colors">
          <i data-lucide="edit-3" class="w-4 h-4"></i>
        </button>
        <button onclick="deleteLabel(${l.id})" title="Label löschen" class="p-1 text-slate-400 hover:text-rose-600 transition-colors">
          <i data-lucide="trash-2" class="w-4 h-4"></i>
        </button>
      </div>
    </div>
  `).join('');

  refreshIcons();
}

function loadAccountsAndLabels() {
  loadAccountsList();
  loadLabelsList();
}

function openCreateAccountModal() {
  document.getElementById('form-account').reset();
  document.getElementById('acc-edit-id').value = '';
  document.getElementById('acc-input-balance').value = '0.00';
  document.getElementById('acc-input-color').value = '#3b82f6';
  document.getElementById('acc-input-icon').value = 'landmark';
  document.getElementById('acc-input-net-worth').checked = true;
  document.getElementById('acc-input-fints-blz').value = '';
  document.getElementById('acc-input-fints-server').value = '';
  document.getElementById('acc-input-fints-user').value = '';
  document.getElementById('acc-input-fints-iban').value = '';
  document.getElementById('acc-input-fints-pin').value = '';
  document.getElementById('fints-discover-msg').textContent = '';
  document.getElementById('modal-account-title').textContent = 'Neues Konto anlegen';

  if (typeof setAssistantMode === 'function') setAssistantMode('current');
  const assistantSec = document.getElementById('acc-assistant-section');
  if (assistantSec) assistantSec.classList.add('hidden');
  const resEl = document.getElementById('acc-assistant-result');
  if (resEl) {
    resEl.innerHTML = '';
    resEl.classList.add('hidden');
  }

  openModal('modal-account');
}

function editAccount(id) {
  const acc = state.accounts.find(a => a.id === id);
  if (!acc) return;

  document.getElementById('acc-edit-id').value = acc.id;
  document.getElementById('acc-input-name').value = acc.name;
  document.getElementById('acc-input-type').value = acc.account_type || 'checking';
  document.getElementById('acc-input-balance').value = acc.initial_balance;
  document.getElementById('acc-input-color').value = acc.color || '#3b82f6';
  document.getElementById('acc-input-icon').value = acc.icon || 'landmark';
  document.getElementById('acc-input-net-worth').checked = acc.include_in_net_worth !== false && acc.include_in_net_worth !== 0;

  // FinTS fields
  document.getElementById('acc-input-fints-blz').value = acc.fints_blz || '';
  document.getElementById('acc-input-fints-server').value = acc.fints_server || '';
  document.getElementById('acc-input-fints-user').value = acc.fints_user_id || '';
  document.getElementById('acc-input-fints-iban').value = acc.fints_iban || '';
  document.getElementById('acc-input-fints-pin').value = '';
  const discMsg = document.getElementById('fints-discover-msg');
  if (discMsg) discMsg.textContent = '';

  if (typeof setAssistantMode === 'function') setAssistantMode('current');
  const assistantSec = document.getElementById('acc-assistant-section');
  if (assistantSec) assistantSec.classList.remove('hidden');
  const dInput = document.getElementById('acc-assistant-date');
  if (dInput) {
    const today = new Date().toISOString().slice(0, 10);
    dInput.value = today;
  }
  const bInput = document.getElementById('acc-assistant-balance');
  if (bInput) bInput.value = '';
  const resEl = document.getElementById('acc-assistant-result');
  if (resEl) {
    resEl.innerHTML = '';
    resEl.classList.add('hidden');
  }

  document.getElementById('modal-account-title').textContent = 'Konto bearbeiten';
  openModal('modal-account');
}

function openCreateLabelModal() {
  document.getElementById('form-label').reset();
  document.getElementById('label-edit-id').value = '';
  document.getElementById('label-input-color').value = '#8b5cf6';
  document.getElementById('modal-label-title').textContent = 'Neues Label anlegen';
  openModal('modal-label');
}

function editLabel(id) {
  const lbl = state.labels.find(l => l.id === id);
  if (!lbl) return;

  document.getElementById('label-edit-id').value = lbl.id;
  document.getElementById('label-input-name').value = lbl.name;
  document.getElementById('label-input-color').value = lbl.color || '#8b5cf6';

  document.getElementById('modal-label-title').textContent = 'Label bearbeiten';
  openModal('modal-label');
}

// ============================================================================
// CATEGORIES & SUBCATEGORIES VIEW
// ============================================================================
function loadCategoriesManager() {
  const container = document.getElementById('categories-manager-tree');
  if (!container) return;

  const searchInput = document.getElementById('categories-manager-search');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const parents = state.categories.filter(c => !c.parent_id);
  const childrenMap = {};
  state.categories.filter(c => c.parent_id).forEach(c => {
    if (!childrenMap[c.parent_id]) childrenMap[c.parent_id] = [];
    childrenMap[c.parent_id].push(c);
  });

  if (parents.length === 0) {
    container.innerHTML = '<div class="text-center py-8 text-slate-400">Keine Kategorien vorhanden.</div>';
    return;
  }

  const filteredParents = parents.filter(p => {
    const subs = childrenMap[p.id] || [];
    const parentMatches = matchesCategorySearch(p, null, query);
    const hasMatchingSubs = subs.some(s => matchesCategorySearch(s, p, query));
    return parentMatches || hasMatchingSubs;
  });

  if (filteredParents.length === 0) {
    container.innerHTML = '<div class="text-center py-8 text-slate-400">Keine passenden Kategorien gefunden.</div>';
    return;
  }

  container.innerHTML = filteredParents.map(p => {
    const allSubs = childrenMap[p.id] || [];
    const subs = query
      ? allSubs.filter(s => matchesCategorySearch(s, p, query) || matchesCategorySearch(p, null, query))
      : allSubs;
    const isExpense = p.type === 'expense';
    const typeBadge = isExpense 
      ? '<span class="badge bg-rose-50 text-rose-600 border border-rose-200">Ausgabe</span>' 
      : '<span class="badge bg-emerald-50 text-emerald-600 border border-emerald-200">Einnahme</span>';

    return `
      <div class="bg-white rounded-xl border border-slate-200 card-shadow overflow-hidden">
        <div class="p-3.5 md:p-4 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-xl flex items-center justify-center text-white shadow-sm flex-shrink-0" style="background-color: ${p.color}">
              <i data-lucide="${p.icon || 'tag'}" class="w-5 h-5"></i>
            </div>
            <div>
              <div class="flex items-center gap-2">
                <span class="font-bold text-slate-900 text-sm md:text-base">${escapeHtml(p.name)}</span>
                ${typeBadge}
                ${p.is_transfer ? '<span class="badge bg-slate-200 text-slate-700">Umbuchung</span>' : ''}
              </div>
              <div class="text-[11px] text-slate-400">
                ${subs.length} Unterkategorie(n) - ${p.transaction_count || 0} direkte Buchungen
              </div>
            </div>
          </div>

          <div class="flex items-center gap-1.5">
            <button onclick="openCreateCategoryModal(${p.id})" class="flex items-center gap-1 bg-teal-50 hover:bg-teal-100 text-teal-700 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-teal-200 transition-colors">
              <i data-lucide="plus" class="w-3.5 h-3.5"></i>
              <span>+ Unterkategorie</span>
            </button>
            <button onclick="editCategory(${p.id})" title="Kategorie bearbeiten" class="p-1.5 text-slate-500 hover:text-brand-600 hover:bg-slate-200 rounded-lg transition-colors">
              <i data-lucide="edit-3" class="w-4 h-4"></i>
            </button>
            <button onclick="deleteCategory(${p.id})" title="Kategorie löschen" class="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors">
              <i data-lucide="trash-2" class="w-4 h-4"></i>
            </button>
          </div>
        </div>

        <div class="p-3 md:p-4 divide-y divide-slate-100 space-y-1">
          ${subs.length === 0 ? `
            <div class="text-xs text-slate-400 py-2 flex items-center justify-between">
              <span>Keine Unterkategorien angelegt.</span>
              <button onclick="openCreateCategoryModal(${p.id})" class="text-teal-600 hover:underline font-medium">+ Erste Unterkategorie anlegen</button>
            </div>
          ` : subs.map(s => `
            <div class="flex items-center justify-between py-2 px-2 rounded-lg hover:bg-slate-50 transition-colors">
              <div class="flex items-center gap-2.5">
                <span class="text-slate-300 font-mono text-sm">-</span>
                <div class="w-6 h-6 rounded-md flex items-center justify-center text-xs text-white" style="background-color: ${s.color || p.color}">
                  <i data-lucide="${s.icon || 'tag'}" class="w-3.5 h-3.5"></i>
                </div>
                <div>
                  <span class="font-medium text-slate-800 text-xs md:text-sm">${escapeHtml(s.name)}</span>
                  <span class="text-[11px] text-slate-400 ml-2">(${s.transaction_count || 0} Buchungen)</span>
                </div>
              </div>
              <div class="flex items-center gap-1">
                <button onclick="editCategory(${s.id})" title="Unterkategorie bearbeiten" class="p-1 text-slate-400 hover:text-brand-600 transition-colors">
                  <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
                </button>
                <button onclick="deleteCategory(${s.id})" title="Unterkategorie löschen" class="p-1 text-slate-400 hover:text-rose-600 transition-colors">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function openCreateCategoryModal(parentId = null) {
  document.getElementById('form-category').reset();
  document.getElementById('category-edit-id').value = '';

  const parentSelect = document.getElementById('cat-input-parent');
  const availableParents = state.categories.filter(c => !c.parent_id);
  parentSelect.innerHTML = '<option value="">Keine (Eigenständige Hauptkategorie)</option>' + 
    availableParents.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');

  if (parentId) {
    parentSelect.value = parentId;
    const parent = state.categories.find(c => c.id === parentId);
    if (parent) {
      document.getElementById('cat-input-type').value = parent.type;
      document.getElementById('cat-input-color').value = parent.color;
    }
    document.getElementById('modal-category-title').textContent = 'Unterkategorie anlegen';
  } else {
    parentSelect.value = '';
    document.getElementById('modal-category-title').textContent = 'Hauptkategorie anlegen';
  }

  openModal('modal-category');
}

function editCategory(id) {
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;

  document.getElementById('category-edit-id').value = cat.id;
  document.getElementById('cat-input-name').value = cat.name;
  document.getElementById('cat-input-type').value = cat.type;
  document.getElementById('cat-input-color').value = cat.color || '#10b981';
  document.getElementById('cat-input-icon').value = cat.icon || 'tag';
  document.getElementById('cat-input-transfer').checked = Boolean(cat.is_transfer);

  const parentSelect = document.getElementById('cat-input-parent');
  const availableParents = state.categories.filter(c => !c.parent_id && c.id !== cat.id);
  parentSelect.innerHTML = '<option value="">Keine (Eigenständige Hauptkategorie)</option>' + 
    availableParents.map(p => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');

  parentSelect.value = cat.parent_id || '';

  document.getElementById('modal-category-title').textContent = cat.parent_id ? 'Unterkategorie bearbeiten' : 'Hauptkategorie bearbeiten';
  openModal('modal-category');
}

async function saveCategory(e) {
  e.preventDefault();
  const editId = document.getElementById('category-edit-id').value;
  const parentVal = document.getElementById('cat-input-parent').value;

  const payload = {
    name: document.getElementById('cat-input-name').value.trim(),
    parent_id: parentVal ? parseInt(parentVal) : null,
    type: document.getElementById('cat-input-type').value,
    color: document.getElementById('cat-input-color').value,
    icon: document.getElementById('cat-input-icon').value,
    is_transfer: document.getElementById('cat-input-transfer').checked ? 1 : 0
  };

  try {
    if (editId) {
      await fetch(`/api/categories/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch('/api/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    closeModal('modal-category');
    await loadMetadata();
    loadCategoriesManager();
    if (state.currentView === 'transactions') loadTransactions(state.filters.page);
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Speichern der Kategorie: ' + err.message);
  }
}

async function deleteCategory(id) {
  const cat = state.categories.find(c => c.id === id);
  const name = cat ? cat.name : 'Kategorie';
  const subCount = state.categories.filter(c => c.parent_id === id).length;

  let msg = `Kategorie "${name}" wirklich löschen?`;
  if (subCount > 0) {
    msg = `Achtung: Die Hauptkategorie "${name}" besitzt ${subCount} Unterkategorie(n).\n\nBeim Löschen werden auch alle Unterkategorien gelöscht! Zugeordnete Buchungen werden auf "Ohne Kategorie" gesetzt.\n\nWirklich fortfahren?`;
  }

  if (!confirm(msg)) return;

  try {
    await fetch(`/api/categories/${id}`, { method: 'DELETE' });
    await loadMetadata();
    loadCategoriesManager();
    if (state.currentView === 'transactions') loadTransactions(state.filters.page);
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Löschen: ' + err.message);
  }
}

let currentAssistantMode = 'current';

function setAssistantMode(mode) {
  currentAssistantMode = mode === 'date' ? 'date' : 'current';
  const btnCurrent = document.getElementById('acc-assistant-mode-current');
  const btnDate = document.getElementById('acc-assistant-mode-date');
  const dateContainer = document.getElementById('acc-assistant-date-container');
  const balanceLabel = document.getElementById('acc-assistant-balance-label');
  const hintEl = document.getElementById('acc-assistant-mode-hint');

  if (currentAssistantMode === 'date') {
    if (btnCurrent) {
      btnCurrent.className = 'flex-1 py-1 px-2 font-medium rounded-md text-center transition-all text-indigo-700 hover:text-indigo-900';
    }
    if (btnDate) {
      btnDate.className = 'flex-1 py-1 px-2 font-semibold rounded-md text-center transition-all bg-white text-indigo-900 shadow-sm';
    }
    if (dateContainer) dateContainer.classList.remove('hidden');
    if (balanceLabel) balanceLabel.textContent = 'Endsaldo am Stichtag (€) *';
    if (hintEl) {
      hintEl.textContent = 'Berücksichtigt alle Buchungen bis einschließlich Stichtag zur Ermittlung des Anfangssaldos.';
    }
  } else {
    if (btnCurrent) {
      btnCurrent.className = 'flex-1 py-1 px-2 font-semibold rounded-md text-center transition-all bg-white text-indigo-900 shadow-sm';
    }
    if (btnDate) {
      btnDate.className = 'flex-1 py-1 px-2 font-medium rounded-md text-center transition-all text-indigo-700 hover:text-indigo-900';
    }
    if (dateContainer) dateContainer.classList.add('hidden');
    if (balanceLabel) balanceLabel.textContent = 'Aktueller Kontostand (€) *';
    if (hintEl) {
      hintEl.textContent = 'Vergleicht mit allen gebuchten Umsätzen, damit dein Kontostand im Finanzmanager sofort exakt diesen Betrag anzeigt.';
    }
  }
}
window.setAssistantMode = setAssistantMode;

async function calculateAccountInitialBalance() {
  const editId = document.getElementById('acc-edit-id')?.value;
  if (!editId) {
    alert('Bitte wählen Sie ein bestehendes Konto aus, um den Anfangssaldo anhand von Buchungen zu berechnen.');
    return;
  }
  const mode = currentAssistantMode || 'current';
  const dateVal = document.getElementById('acc-assistant-date')?.value;
  const balanceVal = document.getElementById('acc-assistant-balance')?.value;

  if (balanceVal === '' || isNaN(parseFloat(balanceVal))) {
    alert('Bitte geben Sie einen gültigen Kontostand ein.');
    return;
  }

  if (mode === 'date' && !dateVal) {
    alert('Bitte geben Sie ein gültiges Stichtagsdatum an.');
    return;
  }

  const resultEl = document.getElementById('acc-assistant-result');
  try {
    let url = `/api/accounts/${editId}/calculate-initial-balance?target_balance=${encodeURIComponent(balanceVal)}&mode=${mode}`;
    if (mode === 'date' && dateVal) {
      url += `&target_date=${encodeURIComponent(dateVal)}`;
    }
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Berechnung fehlgeschlagen');
    }

    const initialBal = Number(data.calculated_initial_balance).toFixed(2);
    document.getElementById('acc-input-balance').value = initialBal;

    if (resultEl) {
      let detailsHtml = '';
      if (data.mode === 'date') {
        const futureNotice = data.future_tx_count > 0
          ? `<div class="mt-1 pt-1 border-t border-indigo-100 flex items-center justify-between text-[11px] text-slate-600">
               <span>Heutiger Kontostand danach:</span>
               <span class="font-bold text-slate-800">${formatCurrency(data.resulting_current_balance)}</span>
             </div>
             <span class="text-slate-500 block text-[10px]">(${data.future_tx_count} spätere Buchungen mit Summe ${formatCurrency(data.future_tx_sum)})</span>`
          : `<div class="mt-1 text-[11px] text-emerald-700 font-medium">Entspricht auch dem heutigen Kontostand im Finanzmanager.</div>`;

        detailsHtml = `
          <div class="flex items-center justify-between">
            <span class="text-slate-600 font-medium">Errechneter Anfangssaldo:</span>
            <span class="text-indigo-800 font-bold text-sm">${formatCurrency(data.calculated_initial_balance)}</span>
          </div>
          <span class="text-slate-500 block text-[10px]">Stichtag ${formatDate(data.target_date)}: Saldo ${formatCurrency(data.target_balance)} (${data.tx_count} Buchungen, Summe: ${formatCurrency(data.tx_sum)})</span>
          ${futureNotice}
        `;
      } else {
        detailsHtml = `
          <div class="flex items-center justify-between">
            <span class="text-slate-600 font-medium">Errechneter Anfangssaldo:</span>
            <span class="text-indigo-800 font-bold text-sm">${formatCurrency(data.calculated_initial_balance)}</span>
          </div>
          <div class="text-[11px] text-emerald-700 font-medium flex items-center gap-1 mt-0.5">
            <i data-lucide="check-circle" class="w-3.5 h-3.5 inline shrink-0"></i>
            <span>Aktueller Kontostand im Finanzmanager: <strong>${formatCurrency(data.resulting_current_balance)}</strong></span>
          </div>
          <span class="text-slate-500 block text-[10px]">(${data.total_tx_count} Buchungen berücksichtigt, Summe: ${formatCurrency(data.total_tx_sum)})</span>
        `;
      }

      resultEl.innerHTML = detailsHtml;
      resultEl.classList.remove('hidden');
      if (typeof lucide !== 'undefined' && lucide.createIcons) {
        lucide.createIcons({ root: resultEl });
      }
    }
  } catch (err) {
    alert('Fehler bei der Saldoberechnung: ' + err.message);
  }
}
window.calculateAccountInitialBalance = calculateAccountInitialBalance;

async function saveAccount(e) {
  e.preventDefault();
  const editId = document.getElementById('acc-edit-id').value;
  const payload = {
    name: document.getElementById('acc-input-name').value.trim(),
    account_type: document.getElementById('acc-input-type').value,
    initial_balance: parseFloat(document.getElementById('acc-input-balance').value || 0),
    color: document.getElementById('acc-input-color').value,
    icon: document.getElementById('acc-input-icon').value,
    include_in_net_worth: document.getElementById('acc-input-net-worth').checked,
    fints_blz: document.getElementById('acc-input-fints-blz')?.value.trim() || '',
    fints_server: document.getElementById('acc-input-fints-server')?.value.trim() || '',
    fints_user_id: document.getElementById('acc-input-fints-user')?.value.trim() || '',
    fints_iban: document.getElementById('acc-input-fints-iban')?.value.trim() || ''
  };

  const assistBal = document.getElementById('acc-assistant-balance')?.value;
  if (assistBal !== '' && !isNaN(parseFloat(assistBal))) {
    payload.target_balance = parseFloat(assistBal);
    payload.target_mode = currentAssistantMode || 'current';
    const assistDate = document.getElementById('acc-assistant-date')?.value;
    if (payload.target_mode === 'date' && assistDate) {
      payload.target_date = assistDate;
    }
  }

  try {
    if (editId) {
      await fetch(`/api/accounts/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    closeModal('modal-account');
    await loadMetadata();
    loadAccountsAndLabels();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    alert('Fehler beim Speichern des Kontos: ' + err.message);
  }
}

async function deleteAccount(id) {
  if (!confirm('Konto und alle zugehörigen Buchungen wirklich löschen?')) return;
  await fetch(`/api/accounts/${id}`, { method: 'DELETE' });
  await loadMetadata();
  loadAccountsAndLabels();
}

async function saveLabel(e) {
  e.preventDefault();
  const editId = document.getElementById('label-edit-id').value;
  const payload = {
    name: document.getElementById('label-input-name').value.trim(),
    color: document.getElementById('label-input-color').value,
    is_person: 0
  };

  try {
    if (editId) {
      await fetch(`/api/labels/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      await fetch('/api/labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    closeModal('modal-label');
    await loadMetadata();
    loadAccountsAndLabels();
  } catch (err) {
    alert('Fehler beim Speichern des Labels: ' + err.message);
  }
}

async function deleteLabel(id) {
  if (!confirm('Label löschen?')) return;
  await fetch(`/api/labels/${id}`, { method: 'DELETE' });
  await loadMetadata();
  loadAccountsAndLabels();
}

// ============================================================================
// SETTINGS & DEMO DATA
// ============================================================================
// ============================================================================
// SETTINGS & LOG VIEWER
// ============================================================================
let logAutoRefreshInterval = null;
let logFilterDebounceTimer = null;
let currentLogsList = [];

function loadSettingsView() {
  refreshIcons();
}

function loadLogsView() {
  loadLogs(true);
  refreshIcons();
}

function debounceLogsFilter() {
  const searchInput = document.getElementById('log-filter-search');
  const clearBtn = document.getElementById('btn-clear-log-search');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', !searchInput || !searchInput.value);
  }
  clearTimeout(logFilterDebounceTimer);
  logFilterDebounceTimer = setTimeout(() => {
    loadLogs(true);
  }, 250);
}

function clearLogSearch() {
  const searchInput = document.getElementById('log-filter-search');
  if (searchInput) {
    searchInput.value = '';
    const clearBtn = document.getElementById('btn-clear-log-search');
    if (clearBtn) clearBtn.classList.add('hidden');
    loadLogs(true);
  }
}

async function loadLogs(resetScroll = false) {
  const searchInput = document.getElementById('log-filter-search');
  const levelSelect = document.getElementById('log-filter-level');
  const limitSelect = document.getElementById('log-filter-limit');
  const terminal = document.getElementById('log-terminal-output');
  const statusEl = document.getElementById('log-terminal-status');
  const updatedEl = document.getElementById('log-terminal-last-updated');

  if (!terminal) return;

  const search = searchInput ? searchInput.value.trim() : '';
  const level = levelSelect ? levelSelect.value : 'ALL';
  const limit = limitSelect ? limitSelect.value : '100';

  const params = new URLSearchParams();
  if (limit) params.set('limit', limit);
  if (level && level !== 'ALL') params.set('level', level);
  if (search) params.set('search', search);

  try {
    const res = await fetch(`/api/logs?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    currentLogsList = data.logs || [];

    // Update badges
    const counts = data.level_counts || {};
    const totalCount = data.total_buffer || 0;
    const badgeTotal = document.getElementById('log-badge-total');
    if (badgeTotal) badgeTotal.textContent = `Gesamt: ${totalCount}`;

    const badgeInfo = document.getElementById('log-badge-info');
    if (badgeInfo) badgeInfo.textContent = `INFO: ${counts.INFO || 0}`;

    const badgeWarn = document.getElementById('log-badge-warning');
    if (badgeWarn) badgeWarn.textContent = `WARN: ${counts.WARNING || 0}`;

    const badgeErr = document.getElementById('log-badge-error');
    if (badgeErr) badgeErr.textContent = `ERROR: ${(counts.ERROR || 0) + (counts.CRITICAL || 0)}`;

    const badgeDebug = document.getElementById('log-badge-debug');
    if (badgeDebug) badgeDebug.textContent = `DEBUG: ${counts.DEBUG || 0}`;

    // Render log lines
    if (!currentLogsList.length) {
      terminal.innerHTML = '<div class="text-slate-500 italic py-8 text-center select-none">Keine Log-Einträge gefunden, die den Filtern entsprechen.</div>';
    } else {
      const html = currentLogsList.map((entry) => {
        let levelColor = 'text-slate-400 bg-slate-800/80 border-slate-700';
        let rowClass = 'hover:bg-slate-900/60';
        if (entry.level === 'INFO') {
          levelColor = 'text-cyan-400 bg-cyan-950/60 border-cyan-800/60';
        } else if (entry.level === 'WARNING') {
          levelColor = 'text-amber-400 bg-amber-950/60 border-amber-800/60';
          rowClass = 'hover:bg-amber-950/20 bg-amber-950/10';
        } else if (entry.level === 'ERROR' || entry.level === 'CRITICAL') {
          levelColor = 'text-rose-400 bg-rose-950/60 border-rose-800/60';
          rowClass = 'hover:bg-rose-950/30 bg-rose-950/20';
        }

        const safeMsg = escapeHtml(entry.message || '');
        const detailsHtml = entry.details ? `
          <div class="mt-1 pl-6">
            <details class="text-[11px] text-slate-400">
              <summary class="cursor-pointer text-rose-400/90 hover:text-rose-300 select-none font-semibold">Details & Stacktrace anzeigen</summary>
              <pre class="mt-1.5 p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-rose-300/90 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed">${escapeHtml(entry.details)}</pre>
            </details>
          </div>
        ` : '';

        return `
          <div class="py-1 px-1.5 rounded transition-colors ${rowClass}">
            <div class="flex items-start gap-2 flex-wrap sm:flex-nowrap">
              <span class="text-slate-500 text-[11px] select-none shrink-0 font-mono">${entry.timestamp}</span>
              <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold border ${levelColor} select-none shrink-0 tracking-wide font-mono">${entry.level}</span>
              <span class="text-purple-400 text-[11px] font-semibold select-none shrink-0 font-mono">[${escapeHtml(entry.logger)}]</span>
              <span class="text-slate-200 flex-1 break-words font-mono">${safeMsg}</span>
            </div>
            ${detailsHtml}
          </div>
        `;
      }).join('');
      terminal.innerHTML = html;
    }

    if (statusEl) {
      statusEl.textContent = `${currentLogsList.length} von ${data.total_matching !== undefined ? data.total_matching : currentLogsList.length} Einträgen angezeigt (${totalCount} im Puffer)`;
    }
    if (updatedEl) {
      const now = new Date();
      updatedEl.textContent = `Aktualisiert um ${now.toLocaleTimeString()}`;
    }

    // Auto-scroll
    const autoScrollChk = document.getElementById('log-autoscroll-chk');
    if (autoScrollChk && autoScrollChk.checked) {
      terminal.scrollTop = terminal.scrollHeight;
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Fehler beim Abrufen der Logs: ${err.message}`;
  }
}

function scrollLogsToBottom() {
  const terminal = document.getElementById('log-terminal-output');
  if (terminal) {
    terminal.scrollTop = terminal.scrollHeight;
  }
}

function toggleLogAutoRefresh() {
  if (logAutoRefreshInterval) {
    stopLogAutoRefresh();
  } else {
    startLogAutoRefresh();
  }
}

function startLogAutoRefresh() {
  if (logAutoRefreshInterval) clearInterval(logAutoRefreshInterval);
  logAutoRefreshInterval = setInterval(() => {
    loadLogs(false);
  }, 2500);

  const ping = document.getElementById('log-autorefresh-ping');
  const dot = document.getElementById('log-autorefresh-dot');
  const label = document.getElementById('log-autorefresh-label');
  const btn = document.getElementById('btn-toggle-log-autorefresh');

  if (ping) ping.classList.remove('hidden');
  if (dot) {
    dot.classList.remove('bg-slate-400');
    dot.classList.add('bg-emerald-500');
  }
  if (label) label.textContent = 'Live-Ticker: Ein (2.5s)';
  if (btn) {
    btn.classList.add('bg-emerald-50', 'border-emerald-200', 'text-emerald-800');
    btn.classList.remove('bg-slate-50', 'border-slate-200', 'text-slate-700');
  }
}

function stopLogAutoRefresh() {
  if (logAutoRefreshInterval) {
    clearInterval(logAutoRefreshInterval);
    logAutoRefreshInterval = null;
  }

  const ping = document.getElementById('log-autorefresh-ping');
  const dot = document.getElementById('log-autorefresh-dot');
  const label = document.getElementById('log-autorefresh-label');
  const btn = document.getElementById('btn-toggle-log-autorefresh');

  if (ping) ping.classList.add('hidden');
  if (dot) {
    dot.classList.add('bg-slate-400');
    dot.classList.remove('bg-emerald-500');
  }
  if (label) label.textContent = 'Live-Ticker: Aus';
  if (btn) {
    btn.classList.remove('bg-emerald-50', 'border-emerald-200', 'text-emerald-800');
    btn.classList.add('bg-slate-50', 'border-slate-200', 'text-slate-700');
  }
}

async function copyLogsToClipboard() {
  if (!currentLogsList || !currentLogsList.length) {
    alert('Keine Logs zum Kopieren vorhanden.');
    return;
  }

  const textLines = currentLogsList.map(entry => {
    let line = `[${entry.timestamp}] [${entry.level}] [${entry.logger}] ${entry.message}`;
    if (entry.details) {
      line += `\n${entry.details}`;
    }
    return line;
  }).join('\n');

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(textLines);
    } else {
      const ta = document.createElement('textarea');
      ta.value = textLines;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }

    const btnText = document.getElementById('btn-copy-logs-text');
    if (btnText) {
      const origText = btnText.textContent;
      btnText.textContent = 'Kopiert!';
      setTimeout(() => {
        btnText.textContent = origText;
      }, 1500);
    }
  } catch (err) {
    alert('Fehler beim Kopieren in die Zwischenablage: ' + err.message);
  }
}

function downloadLogsFile() {
  const searchInput = document.getElementById('log-filter-search');
  const levelSelect = document.getElementById('log-filter-level');
  const search = searchInput ? searchInput.value.trim() : '';
  const level = levelSelect ? levelSelect.value : 'ALL';

  const params = new URLSearchParams();
  if (level && level !== 'ALL') params.set('level', level);
  if (search) params.set('search', search);

  const url = `/api/logs/download${params.toString() ? '?' + params.toString() : ''}`;
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

async function confirmClearLogs() {
  if (!confirm('Möchtest du die bisherigen System-Logs wirklich leeren?')) {
    return;
  }
  try {
    const res = await fetch('/api/logs', { method: 'DELETE' }).then(r => r.json());
    if (res.success) {
      await loadLogs(true);
    } else {
      alert(res.message || 'Fehler beim Leeren der Logs');
    }
  } catch (err) {
    alert('Fehler beim Leeren der Logs: ' + err.message);
  }
}

async function generateDemoData() {
  if (!confirm('Realistische Test-Buchungen der letzten 3 Monate generieren?')) return;
  const res = await fetch('/api/demo-data', { method: 'POST' }).then(r => r.json());
  alert(res.message);
  await loadMetadata();
  switchView('dashboard');
}

// ============================================================================
// MODAL CONTROLS & ESCAPE
// ============================================================================
function openModal(id) {
  closeQuickPopovers();
  const el = document.getElementById(id);
  if (el) {
    el.classList.remove('hidden');
    el.classList.add('flex');
    refreshIcons();
    if (id === 'modal-rule' && !document.getElementById('rule-edit-id').value) renderRuleModalLabels([]);
    if (id === 'modal-transaction' && !currentEditingTx) {
      document.getElementById('modal-tx-title').textContent = 'Neue Buchung erfassen';
      document.getElementById('form-transaction').reset();
      document.getElementById('tx-edit-id').value = '';
      setCategoryPickerValue('tx', '');
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      document.getElementById('tx-input-date').value = todayStr;
      document.getElementById('tx-input-amount').value = '';
      document.getElementById('btn-create-rule-from-tx').classList.add('hidden');
      document.getElementById('tx-input-transfer').checked = false;
      document.getElementById('tx-input-create-counterpart').checked = true;
      document.getElementById('label-create-counterpart')?.classList.remove('hidden');
      document.getElementById('tx-input-is-recurring').checked = false;
      document.getElementById('tx-input-recurrence-interval').value = 'monthly';
      toggleTransferFields();
      toggleRecurrenceFields();
      renderModalLabelsContainer([]);
      populateAmortizationInstallmentSelect(null);
      const notesInput = document.getElementById('tx-input-notes');
      if (notesInput) notesInput.value = '';
      updateTxNotesCount();
      const payeeBox = document.getElementById('tx-payee-info-box');
      if (payeeBox) payeeBox.classList.add('hidden');
      const payeeNameEl = document.getElementById('tx-payee-info-name');
      if (payeeNameEl) payeeNameEl.textContent = '';
      const payeeLinkWrapper = document.getElementById('tx-payee-order-link-wrapper');
      if (payeeLinkWrapper) payeeLinkWrapper.innerHTML = '';
    }
    if (id === 'modal-label' && !document.getElementById('label-edit-id').value) {
      document.getElementById('modal-label-title').textContent = 'Label anlegen';
    }
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.add('hidden');
    el.classList.remove('flex');
  }
  if (id === 'modal-transaction') currentEditingTx = null;
}

// ============================================================================
// HILFE-KATALOG & HILFE-MODAL
// ============================================================================
const HELP_CATALOG = {
  // --- GLOBALE FILTERLEISTE ---
  'global-filter': {
    title: 'Globale Filterleiste',
    category: 'Navigation & Filter',
    icon: 'sliders-horizontal',
    content: `
      <p class="mb-3">Die globale Filterleiste steuert den Datenkontext für die meisten Ansichten in VauKash (z. B. Dashboard, Statistiken und Buchungslisten).</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Funktionen im Überblick:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Konto-Auswahl:</strong> Filtert alle Daten auf ein bestimmtes Bankkonto oder zeigt alle Konten konsolidiert.</li>
        <li><strong>Zeitraum-Schnellwahl:</strong> Schneller Wechsel zwischen <em>Dieser Monat</em>, <em>Letzter Monat</em>, <em>Letzte 3 Monate</em>, <em>Dieses Jahr</em> oder <em>Gesamter Zeitraum</em>.</li>
        <li><strong>Monats-Stepper (&lt; / &gt;):</strong> Blättert schrittweise Monat für Monat vor- oder zurück.</li>
        <li><strong>Benutzerdefinierter Zeitraum:</strong> Erlaubt die Eingabe von genauem Von-/Bis-Datum.</li>
      </ul>
      <p class="text-xs text-indigo-600 bg-indigo-50 p-2.5 rounded-lg border border-indigo-100">
        <strong>Tipp:</strong> Einige Spezialansichten wie die Monats-Budgets oder Tilgungspläne besitzen eigene Monatswechsler, um Buchungen unabhängig vom globalen Filter zu planen.
      </p>
    `
  },

  // --- 14 VIEWS ---
  'view-dashboard': {
    title: 'Dashboard (Cockpit)',
    category: 'Übersicht',
    icon: 'layout-dashboard',
    content: `
      <p class="mb-3">Das Dashboard ist deine zentrale Finanzübersicht. Es kombiniert Salden, monatliche Cashflows, Ausgabenverteilungen und Buchungstrends auf einen Blick.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Wichtigste Elemente:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Kennzahlen:</strong> Gesamtvermögen, Einnahmen, Ausgaben und Sparrate für den gewählten Filterzeitraum.</li>
        <li><strong>Liquiditäts- & Prognosekalender:</strong> Vorausschauender Kontostand bis zum Monatsende unter Berücksichtigung regelmäßiger Dauerbuchungen.</li>
        <li><strong>Monatstrend & Monatsverlauf:</strong> Direkter Vergleich zwischen Einnahmen und Ausgaben sowie kumulierter Monatsverlauf.</li>
        <li><strong>Ausgaben nach Kategorien & Labels:</strong> Visuelle Aufteilung deiner Ausgaben.</li>
      </ul>
      <p class="text-xs text-slate-500 bg-slate-50 p-2.5 rounded-lg border border-slate-200">
        <strong>Layout anpassen:</strong> Klicke in der Seitenleiste neben „Dashboard“ auf das Schieberegler-Icon (<i data-lucide="sliders" class="w-3.5 h-3.5 inline"></i>), um Widgets per Drag & Drop neu anzuordnen oder deren Spaltenbreite einzustellen.
      </p>
    `
  },

  'view-transactions': {
    title: 'Buchungen & Journal',
    category: 'Journal',
    icon: 'receipt',
    content: `
      <p class="mb-3">Hier verwaltest du alle erfassten Kontobewegungen. Du kannst Umsätze durchsuchen, filtern, kategorisieren und bearbeiten.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Such- & Filterfunktionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Volltextsuche:</strong> Findet Empfänger, Verwendungszweck oder Notizen in Echtzeit.</li>
        <li><strong>Betragssuche mit Toleranz:</strong> Suche nach genauen Beträgen oder mit ±5%, ±10% oder ±15% Toleranzbereich.</li>
        <li><strong>Kategorien & Labels:</strong> Filterung nach einer oder mehreren Kategorien und Schlagwörtern.</li>
        <li><strong>Statusfilter:</strong> Filterung nach Einnahmen, Ausgaben, Umbuchungen oder unkategorisierten Buchungen.</li>
      </ul>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Stapelverarbeitung (Bulk Actions):</h4>
      <p class="mb-2">Markiere mehrere Buchungen über die Checkboxen, um Kategorien, Labels oder Konten für viele Buchungen gleichzeitig zu ändern oder zu löschen.</p>
      <p class="text-xs text-indigo-600 bg-indigo-50 p-2.5 rounded-lg border border-indigo-100">
        <strong>Favoriten:</strong> Speichere komplexe Suchkombinationen mit dem Stern-Icon (<i data-lucide="star" class="w-3 h-3 inline"></i>), um sie jederzeit mit einem Klick aufzurufen.
      </p>
    `
  },

  'view-budgets': {
    title: 'Monatliche Budgets',
    category: 'Planung',
    icon: 'piggy-bank',
    content: `
      <p class="mb-3">Mit dem Budgetplaner setzt du dir monatliche Ausgabenlimits für Haupt- oder Unterkategorien, um deine Sparziele einzuhalten.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Funktionen & Features:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Monatsnavigation:</strong> Plane Budgets monatsspezifisch. Budgets gelten fortlaufend, können aber für einzelne Monate angepasst werden.</li>
        <li><strong>Fortschrittsbalken:</strong> Farbliche Warnstufen (Grün, Gelb, Rot) zeigen sofort, wie viel Budget bereits verbraucht ist.</li>
        <li><strong>Automatische Vorschläge:</strong> Lass dir anhand historischer Ausgaben der Vormonate intelligente Budgetvorschläge generieren.</li>
        <li><strong>Haupt- & Unterkategorien:</strong> Budgets können granular auf Unterkategorien oder übergeordnet auf Hauptkategorien gesetzt werden.</li>
      </ul>
    `
  },

  'view-unterhalt': {
    title: 'Berichte & Auswertungen',
    category: 'Spezialauswertungen',
    icon: 'file-text',
    content: `
      <p class="mb-3">Eine flexible Berichts- und Auswertungsansicht zur lückenlosen Dokumentation und Aufstellung von Ausgaben nach Labels und Kategorien (z. B. Unterhalt, Reisekosten oder Sonderprojekte).</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Arbeitsweise:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li>Wähle den Auswertungsmonat sowie die gewünschten Labels und/oder Kategorien aus.</li>
        <li><strong>Presets:</strong> Speichere deine bevorzugten Label- und Kategoriekombinationen als Preset ab, um sie jederzeit mit einem Klick abzurufen.</li>
        <li>Die Tabelle schlüsselt alle Aufwendungen nach Kategorien und Einzelbuchungen übersichtlich auf.</li>
        <li><strong>Exporte:</strong> Erstelle mit einem Klick einen sauberen PDF-Monatsbericht oder lade alle Buchungen als CSV-Datei herunter.</li>
      </ul>
    `
  },

  'view-amortization': {
    title: 'Tilgungspläne & Ratenkäufe',
    category: 'Kredite & Verbindlichkeiten',
    icon: 'calculator',
    content: `
      <p class="mb-3">Verwalte Kredite, Immobilienfinanzierungen, Leasingverträge und Ratenkäufe mit exakter Zins- und Tilgungsberechnung.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Funktionen im Detail:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Annuität oder Ratenkauf:</strong> Unterstützt zinsfreie Ratenkäufe sowie Kredite mit Sollzins, Sondertilgungen und Zinsbindung.</li>
        <li><strong>Automatischer Tilgungsplan:</strong> Berechnet für jede Monatsrate die genaue Aufteilung aus Zinsanteil, Tilgungsanteil und Restschuld.</li>
        <li><strong>Verknüpfung mit Buchungen:</strong> Echte Abbuchungen auf deinen Konten können direkt mit einer Rate des Tilgungsplans verknüpft werden.</li>
        <li><strong>KPIs:</strong> Zeigt die verbleibende Gesamtschuld und die monatliche Gesamtbelastung über alle Kredite.</li>
      </ul>
    `
  },

  'view-import': {
    title: 'CSV-Import & FinTS-Onlineabruf',
    category: 'Dateneingang',
    icon: 'file-up',
    content: `
      <p class="mb-3">Importiere Buchungsdaten entweder vollautomatisch über FinTS/HBCI direkt von deiner Bank oder manuell über CSV-/Excel-Kontoauszüge.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Zwei Wege der Synchronisation:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>FinTS 3.0 Online-Sync:</strong> Verbinde deine Bank (z. B. Sparkasse, DKB, ING) und rufe Umsätze verschlüsselt mit TAN-Freigabe ab.</li>
        <li><strong>CSV-Import-Wizard:</strong> Lade Kontoauszugs-CSVs hoch. Der intelligente Spalten-Mapper erkennt Bankformate automatisch.</li>
      </ul>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Schutz vor Duplikaten:</h4>
      <p>Bereits vorhandene Buchungen werden über einen Hash-Abgleich automatisch erkannt und ignoriert, sodass keine doppelten Buchungen entstehen.</p>
    `
  },

  'view-stats': {
    title: 'Auswertung & Statistiken',
    category: 'Analysen',
    icon: 'trending-up',
    content: `
      <p class="mb-3">Umfassende visuelle Finanzanalysen für tiefe Einblicke in Ausgabengewohnheiten und historische Trends.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Enthaltene Berichte:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Kategorie-Cashflow-Analyse:</strong> Monatliche Ausgaben- und Einnahmentrends nach Kategorien mit interaktiven Liniendiagrammen.</li>
        <li><strong>Sparquoten-Analyse:</strong> Prozentualer Sparanteil über Zeiträume hinweg.</li>
        <li><strong>Jahresvergleich:</strong> Vergleiche die finanzielle Entwicklung einzelner Jahre oder Quartale direkt nebeneinander.</li>
        <li><strong>Label-Auswertungen:</strong> Spezifische Aggregationen über Projekte, Urlaube oder Lebensbereiche.</li>
      </ul>
    `
  },

  'view-rules': {
    title: 'Regeln & Automatisierung',
    category: 'Automatisierung',
    icon: 'wand-2',
    content: `
      <p class="mb-3">Automatisiere wiederkehrende Aufgaben: Automatische Zuweisung von Kategorien und Labels sowie Verwaltung wiederkehrender Daueraufträge und Lastschriften.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Die 3 Regel-Bereiche:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Kategorie- & Label-Regeln:</strong> Wenn Verwendungszweck oder Empfänger bestimmte Schlüsselwörter enthalten, werden Kategorie und Labels automatisch gesetzt.</li>
        <li><strong>Regelmäßige Buchungen (Prognose):</strong> Erfasse feste monatliche Einnahmen/Ausgaben (z. B. Gehalt, Miete, Strom), damit die Liquiditätsprognose zukünftige Kontostände berechnen kann.</li>
        <li><strong>Zahlungsempfänger:</strong> Standardisiere abweichende Schreibweisen von Händlern und hinterlege Standard-Kategorien.</li>
      </ul>
      <p class="text-xs text-indigo-600 bg-indigo-50 p-2.5 rounded-lg border border-indigo-100">
        <strong>Regel-Tester:</strong> Mit dem Button „Regel-Tester“ kannst du neue Regeln vor dem Speichern gefahrlos an deinen echten Buchungen testen.
      </p>
    `
  },

  'view-data-quality': {
    title: 'Datenqualität & Bereinigung',
    category: 'Qualität & Wartung',
    icon: 'shield-check',
    content: `
      <p class="mb-3">Diese Ansicht analysiert deinen gesamten Datenbestand auf Konsistenz, Lücken und mögliche Duplikate.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Hauptfunktionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Qualitäts-Score:</strong> Ein Gesamtwert von 0–100%, basierend auf Kategorisierungsquote, Duplikaten und Datenvollständigkeit.</li>
        <li><strong>Duplikate aufspüren:</strong> Identifiziert versehentlich mehrfach importierte oder doppelt erfasste Buchungen mit Bereinigungsfunktion.</li>
        <li><strong>Smarte Kategorie-Vorschläge:</strong> Findet unkategorisierte Buchungen und schlägt passende Kategorien anhand ähnlicher historischer Buchungen vor.</li>
      </ul>
    `
  },

  'view-categories': {
    title: 'Kategorien & Unterkategorien',
    category: 'Stammdaten',
    icon: 'tags',
    content: `
      <p class="mb-3">Strukturiere deine Einnahmen und Ausgaben in einer hierarchischen Baumstruktur mit Farben und Symbolen.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Tipps zur Kategorisierung:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Hauptkategorien:</strong> Grobe Lebensbereiche (z. B. <em>Wohnen</em>, <em>Lebensmittel</em>, <em>Mobilität</em>, <em>Freizeit</em>).</li>
        <li><strong>Unterkategorien:</strong> Detaillierte Unterteilung (z. B. unter <em>Mobilität</em>: <em>Tanken</em>, <em>Versicherung</em>, <em>ÖPNV</em>).</li>
        <li><strong>Symbole & Farben:</strong> Helfen im Dashboard und in Diagrammen bei der schnellen optischen Orientierung.</li>
        <li><strong>Löschschutz:</strong> Beim Löschen einer Kategorie kannst du bestehende Buchungen auf eine andere Kategorie umbuchen.</li>
      </ul>
    `
  },

  'view-accounts': {
    title: 'Bankkonten & Depots',
    category: 'Stammdaten',
    icon: 'landmark',
    content: `
      <p class="mb-3">Verwalte alle deine Konten, Kreditkarten, Bargeldkassen, Sparkonten und Kredite an einem Ort.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Kontotypen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Girokonto / Tagesgeld:</strong> Klassische Zahlungskonten, die in die Liquiditätsberechnung einfließen.</li>
        <li><strong>Kreditkarte & Bargeld:</strong> Für Barausgaben oder revolvierende Kreditkartenabrechnungen.</li>
        <li><strong>Kreditkonto (Verbindlichkeit):</strong> Konten mit negativem Saldo für Darlehen und Baufinanzierungen.</li>
        <li><strong>FinTS-Anbindung:</strong> Hinterlege Bankleitzahl (BLZ), IBAN und Onlinebanking-Nutzerkennung für den direkten Datenabruf.</li>
      </ul>
    `
  },

  'view-labels': {
    title: 'Labels & Schlagwörter',
    category: 'Stammdaten',
    icon: 'tag',
    content: `
      <p class="mb-3">Labels sind flexible Schlagwörter, die unabhängig von Kategorien an jede Buchung vergeben werden können (mehrere Labels pro Buchung möglich).</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Häufige Anwendungsfälle:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Projekte & Urlaube:</strong> z. B. <code>#Sommerurlaub2026</code> oder <code>#Renovierung-Kueche</code>.</li>
        <li><strong>Steuerlich relevant:</strong> z. B. <code>#Handwerker</code>, <code>#Spende</code>, <code>#Homeoffice</code>.</li>
        <li><strong>Personen:</strong> z. B. <code>#Kind-1</code>, <code>#Unterhalt</code> für getrennte Abrechnungen.</li>
      </ul>
    `
  },

  'view-settings': {
    title: 'Einstellungen & Datensicherung',
    category: 'System',
    icon: 'database',
    content: `
      <p class="mb-3">Verwalte die Sicherheit deiner Daten und Systemeinstellungen.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Datensicherung:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>1-Klick-Backup (.db):</strong> Lädt die vollständige SQLite-Datenbank inklusive aller Umsätze, Konten und Regeln auf deinen Rechner herunter.</li>
        <li><strong>Wiederherstellung:</strong> Ermöglicht das Hochladen einer vorhandenen Sicherungsdatei zum Wiederherstellen eines früheren Stands.</li>
        <li><strong>Testdaten:</strong> Lädt auf Wunsch Beispieldaten zum gefahrlosen Ausprobieren der Funktionen.</li>
      </ul>
    `
  },

  'view-logs': {
    title: 'System- & Operations-Logs',
    category: 'System',
    icon: 'terminal',
    content: `
      <p class="mb-3">Hier werden technische Serveraktivitäten, Hintergrund-Jobs, CSV-Imports und FinTS-Kommunikation in Echtzeit protokolliert.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Nützliche Funktionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Live-Ticker:</strong> Schaltet das automatische Nachladen im Sekundentakt ein oder aus.</li>
        <li><strong>Filter nach Level:</strong> Filtere gezielt nach Fehlern (<code>ERROR</code>), Warnungen (<code>WARN</code>) oder Standard-Informationen (<code>INFO</code>).</li>
        <li><strong>Export & Zwischenablage:</strong> Kopiere Meldungen für Fehleranalysen oder lade das Protokoll als Textdatei herunter.</li>
      </ul>
    `
  },

  // --- 8 DASHBOARD WIDGETS ---
  'widget-kpis': {
    title: 'Widget: Kennzahlen-Übersicht',
    category: 'Dashboard-Widget',
    icon: 'wallet',
    content: `
      <p class="mb-3">Zeigt die vier wichtigsten Finanzindikatoren auf Basis des aktiven Filters:</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Gesamtvermögen:</strong> Summe aller liquiden Kontosalden abzüglich offener Verbindlichkeiten.</li>
        <li><strong>Einnahmen:</strong> Gesamte positive Zahlungseingänge im gewählten Zeitraum.</li>
        <li><strong>Ausgaben:</strong> Summe aller Ausgaben (ohne neutrale Umbuchungen zwischen eigenen Konten).</li>
        <li><strong>Sparrate:</strong> Überschuss (Einnahmen minus Ausgaben) und prozentuale Sparquote.</li>
      </ul>
    `
  },

  'widget-forecast': {
    title: 'Widget: Liquiditätsprognose & Kalender',
    category: 'Dashboard-Widget',
    icon: 'sparkles',
    content: `
      <p class="mb-3">Kombiniert den aktuellen Kontostand mit geplanten regelmäßigen Buchungen bis zum Ende des aktuellen Monats.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Details:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Monatsend-Prognose:</strong> Zeigt an, wie viel Geld voraussichtlich am Monatsletzten noch zur Verfügung steht.</li>
        <li><strong>Tageskalender:</strong> Klicke auf einzelne Tage im Kalender, um anstehende Zahlungen und Einzeltages-Bilanzen einzusehen.</li>
      </ul>
    `
  },

  'widget-monthly-trend': {
    title: 'Widget: Monatstrend (Einnahmen vs. Ausgaben)',
    category: 'Dashboard-Widget',
    icon: 'bar-chart-3',
    content: `
      <p class="mb-3">Vergleicht Einnahmen und Ausgaben der letzten Monate in einem Balkendiagramm.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li>Grüne Balken stehen für Einnahmen, rote Balken für Ausgaben.</li>
        <li>Die Trendlinie visualisiert den jeweiligen Monatsüberschuss bzw. das Defizit.</li>
      </ul>
    `
  },

  'widget-category-donut': {
    title: 'Widget: Ausgaben nach Kategorien',
    category: 'Dashboard-Widget',
    icon: 'pie-chart',
    content: `
      <p class="mb-3">Zeigt die prozentuale und absolute Aufteilung deiner Ausgaben nach Kategorien im gewählten Zeitraum.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li>Bewege die Maus über ein Ringsegment, um die genauen Beträge anzuzeigen.</li>
        <li>Klicke auf einen Legendeneintrag, um einzelne Kategorien im Diagramm ein- oder auszublenden.</li>
      </ul>
    `
  },

  'widget-month-course': {
    title: 'Widget: Kumulierter Monatsverlauf',
    category: 'Dashboard-Widget',
    icon: 'trending-up',
    content: `
      <p class="mb-3">Visualisiert den täglichen kumulierten Ausgaben- und Einnahmenverlauf des aktuellen Monats im Vergleich zum Vormonat.</p>
      <p class="text-slate-600">So erkennst du frühzeitig, ob du in diesem Monat überdurchschnittlich schnell Ausgaben tätigst.</p>
    `
  },

  'widget-net-worth-trend': {
    title: 'Widget: Vermögensentwicklung',
    category: 'Dashboard-Widget',
    icon: 'line-chart',
    content: `
      <p class="mb-3">Zeigt die historische Entwicklung deines Gesamtvermögens über die vergangenen Monate.</p>
      <p class="text-slate-600">Rechnet alle Vermögenskonten zusammen und zieht Kreditsalden automatisch ab.</p>
    `
  },

  'widget-label-bar': {
    title: 'Widget: Ausgaben nach Labels',
    category: 'Dashboard-Widget',
    icon: 'tag',
    content: `
      <p class="mb-3">Stellt die Ausgaben nach vergebenen Schlagwörtern (Labels) in einem horizontalen Balkendiagramm dar.</p>
      <p class="text-slate-600">Ideal zur Nachverfolgung projektbezogener oder variabler Sonderausgaben (z. B. Urlaub, Hobby, Geschenke).</p>
    `
  },

  'widget-recent-transactions': {
    title: 'Widget: Letzte Buchungen',
    category: 'Dashboard-Widget',
    icon: 'clock',
    content: `
      <p class="mb-3">Listet die aktuellsten Kontobuchungen in chronologischer Reihenfolge auf.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li>Klicke auf eine Buchung, um die Details zu öffnen oder die Kategorie anzupassen.</li>
        <li>Über den Link „Alle anzeigen“ gelangst du direkt in das Buchungsjournal.</li>
      </ul>
    `
  },

  // --- MODALS ---
  'modal-transaction': {
    title: 'Buchung erfassen & bearbeiten',
    category: 'Dialogfenster',
    icon: 'receipt',
    content: `
      <p class="mb-3">In diesem Dialog erfasst du eine neue manuelle Buchung oder bearbeitest einen bestehenden Umsatz.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Felder & Optionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Datum, Konto & Betrag:</strong> Pflichtangaben für den Kontoumsatz.</li>
        <li><strong>Empfänger & Verwendungszweck:</strong> Wer war der Vertragspartner und wofür floss das Geld?</li>
        <li><strong>Kategorie & Labels:</strong> Ordne den Umsatz einer Kategorie und optionalen Schlagwörtern zu.</li>
        <li><strong>Umbuchung (Gegenbuchung):</strong> Bei Transfers zwischen zwei eigenen Konten kann automatisch die spiegelbildliche Gegenbuchung erstellt werden.</li>
        <li><strong>Regel erstellen:</strong> Klicke auf „Regel aus Buchung erstellen“, um zukünftige ähnliche Buchungen automatisch zu kategorisieren.</li>
      </ul>
    `
  },

  'modal-bulk-edit': {
    title: 'Mehrere Buchungen bearbeiten (Stapelverarbeitung)',
    category: 'Dialogfenster',
    icon: 'layers',
    content: `
      <p class="mb-3">Ermöglicht das gleichzeitige Zuweisen von Kategorien, Konten oder Labels für alle aktuell markierten Buchungen.</p>
      <p class="text-slate-600">Felder, die du leer lässt, bleiben bei den markierten Buchungen unverändert erhalten.</p>
    `
  },

  'modal-split-transaction': {
    title: 'Buchung aufteilen (Splittung)',
    category: 'Dialogfenster',
    icon: 'git-fork',
    content: `
      <p class="mb-3">Teile eine Sammelbuchung (z. B. einen Gesamteinkauf im Supermarkt oder ein Warenhaus) in mehrere separate Teilbeträge mit unterschiedlichen Kategorien und Labels auf.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Funktionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Teilbeträge:</strong> Vergib für jeden Teil einen individuellen Betrag, eine eigene Kategorie und Schlagwörter.</li>
        <li><strong>Restbetrag zuweisen:</strong> Ermittelt automatisch die verbleibende Differenz zur Gesamtsumme und fügt einen passenden Schlussteil ein.</li>
        <li><strong>Prüfung:</strong> Die Summe aller Teilbeträge muss exakt dem Betrag der ursprünglichen Gesamtbuchung entsprechen.</li>
      </ul>
    `
  },

  'modal-rule': {
    title: 'Automatische Erkennungsregel',
    category: 'Dialogfenster',
    icon: 'wand-2',
    content: `
      <p class="mb-3">Definiere Bedingungen, nach denen importierte Buchungen automatisch mit einer Kategorie und Labels versehen werden.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Bedingungen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Suchtext:</strong> Sucht im Empfängernamen oder Verwendungszweck (z. B. <em>REWE</em> oder <em>Netflix</em>).</li>
        <li><strong>Konto-Einschränkung:</strong> Regel optional nur auf bestimmte Bankkonten anwenden.</li>
        <li><strong>Betragsfilter:</strong> Regel nur bei bestimmten Beträgen oder Vorzeichen (Einnahme/Ausgabe) ausführen.</li>
      </ul>
    `
  },

  'modal-recurring-rule': {
    title: 'Regelmäßige Buchung (Prognose)',
    category: 'Dialogfenster',
    icon: 'calendar-clock',
    content: `
      <p class="mb-3">Erfasse feste wiederkehrende Verträge (Miete, Gehalt, Streaming-Abos, Versicherungen) zur genauen Liquiditätsprognose.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Intervall:</strong> Wöchentlich, monatlich, quartalsweise oder jährlich.</li>
        <li><strong>Ausführungstag:</strong> Tag des Monats, an dem die Zahlung fällig ist.</li>
        <li><strong>Prognose:</strong> Diese Werte erscheinen im Prognosekalender auf dem Dashboard, bis die echte Bankbuchung eingeht.</li>
      </ul>
    `
  },

  'modal-payee': {
    title: 'Zahlungsempfänger anlegen & pflegen',
    category: 'Dialogfenster',
    icon: 'building-2',
    content: `
      <p class="mb-3">Standardisiere Namen von Händlern und Vertragspartnern (z. B. Vereinheitlichung von <em>PAYPAL *SPOTIFY</em> zu <em>Spotify</em>).</p>
      <p class="text-slate-600">Hier kannst du auch eine Standard-Kategorie und Direktlinks zu Bestellübersichten hinterlegen.</p>
    `
  },

  'modal-auto-rule': {
    title: 'Automatische Regelgenerierung',
    category: 'Dialogfenster',
    icon: 'sparkles',
    content: `
      <p class="mb-3">Analysiert die ausgewählten Buchungen und generiert automatisch eine passende Kategorisierungsregel mit optimalen Erkennungsmustern.</p>
      <h4 class="font-bold text-slate-800 text-xs mb-1.5 uppercase tracking-wide">Funktionen:</h4>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Gemeinsamkeiten:</strong> Erkennt übereinstimmende Begriffe im Empfängernamen oder Verwendungszweck der gewählten Buchungen.</li>
        <li><strong>Vorschau:</strong> Zeigt sofort an, welche anderen Buchungen in deiner Datenbank von dieser Regel ebenfalls erfasst würden.</li>
        <li><strong>Feinjustierung:</strong> Du kannst die Bedingungen und Aktionen vor dem Speichern beliebig anpassen.</li>
      </ul>
    `
  },

  'modal-rule-tester': {
    title: 'Regel-Tester',
    category: 'Dialogfenster',
    icon: 'flask-conical',
    content: `
      <p class="mb-3">Prüfe vor dem Aktivieren oder Ändern einer Regel, auf wie viele und welche deiner bestehenden Buchungen die Kriterien zutreffen.</p>
      <p class="text-slate-600">So verhinderst du versehentlich zu weit gefasste Regeln (z. B. ein zu allgemeines Suchwort).</p>
    `
  },

  'modal-category': {
    title: 'Kategorie bearbeiten',
    category: 'Dialogfenster',
    icon: 'tag',
    content: `
      <p class="mb-3">Erstelle oder ändere Kategorien und Unterkategorien.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Übergeordnete Kategorie:</strong> Wähle „Keine (Hauptkategorie)“ oder eine bestehende Kategorie als Eltern-Element.</li>
        <li><strong>Typ:</strong> Ausgabe, Einnahme oder neutraler Transfer.</li>
        <li><strong>Farbe & Icon:</strong> Wähle ein prägnantes Lucide-Icon für schnelle visuelle Wiedererkennung.</li>
      </ul>
    `
  },

  'modal-budget': {
    title: 'Budget festlegen',
    category: 'Dialogfenster',
    icon: 'piggy-bank',
    content: `
      <p class="mb-3">Setze ein monatliches Maximal-Ausgabenlimit für eine gewählte Kategorie.</p>
      <p class="text-slate-600">Das Budget gilt ab dem gewählten Monat für die Zukunft oder kann individuell pro Monat angepasst werden.</p>
    `
  },

  'modal-budget-suggestion': {
    title: 'Smarte Budget-Vorschläge',
    category: 'Dialogfenster',
    icon: 'sparkles',
    content: `
      <p class="mb-3">Berechnet auf Basis der Durchschnittsausgaben der letzten 3 bis 6 Monate realistische Budgetgrenzen mit einem wählbaren Sicherheitsaufschlag.</p>
    `
  },

  'modal-account': {
    title: 'Konto anlegen & bearbeiten',
    category: 'Dialogfenster',
    icon: 'landmark',
    content: `
      <p class="mb-3">Konfiguriere Stammdaten eines Bankkontos, einer Kreditkarte oder eines Depots.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Name & IBAN:</strong> Eindeutige Bezeichnung des Kontos.</li>
        <li><strong>Anfangssaldo:</strong> Startguthaben zum Zeitpunkt des ersten erfassten Kontoumsatzes.</li>
        <li><strong>FinTS-Zugangsdaten:</strong> Optional BLZ, FinTS-Server-URL und Login für die Online-Synchronisation.</li>
      </ul>
    `
  },

  'modal-label': {
    title: 'Label verwalten',
    category: 'Dialogfenster',
    icon: 'tag',
    content: `
      <p class="mb-3">Erstelle ein neues Schlagwort mit Name und Farbcode für flexible Buchungszuordnungen.</p>
    `
  },

  'modal-save-filter': {
    title: 'Suche als Favorit speichern',
    category: 'Dialogfenster',
    icon: 'bookmark-plus',
    content: `
      <p class="mb-3">Speichere deine aktuell aktive Kombination aus Suchbegriff, Betrag, Kategorien und Konten unter einem eigenen Namen ab.</p>
      <p class="text-slate-600">Du kannst deine gespeicherten Suchen danach über das Stern-Icon jederzeit sofort aufrufen.</p>
    `
  },

  'modal-amortization-form': {
    title: 'Tilgungsplan erstellen & bearbeiten',
    category: 'Dialogfenster',
    icon: 'calculator',
    content: `
      <p class="mb-3">Erfasse die Konditionen eines neuen Kredits, einer Baufinanzierung oder eines Ratenkaufs.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Kreditsumme:</strong> Ursprünglicher Auszahlungsbetrag bzw. Kaufpreis.</li>
        <li><strong>Sollzins & Rate:</strong> Zinssatz in % und monatliche Wunschrate (oder Laufzeit in Monaten).</li>
        <li><strong>Startdatum:</strong> Monat der ersten fälligen Tilgungsrate.</li>
      </ul>
    `
  },

  'modal-amortization-link-tx': {
    title: 'Buchung mit Tilgungsrate verknüpfen',
    category: 'Dialogfenster',
    icon: 'link',
    content: `
      <p class="mb-3">Verknüpfe eine tatsächliche Kontobuchung (z. B. eine Monatsrate für einen Kredit oder Ratenkauf) mit einer geplanten Rate im Tilgungsplan.</p>
      <p class="text-slate-600">Sobald eine Buchung zugeordnet ist, gilt die entsprechende Monatsrate als beglichen und der Tilgungsverlauf wird aktualisiert.</p>
    `
  },

  'modal-tx-link-amortization': {
    title: 'Buchung mit Tilgungsplan verknüpfen',
    category: 'Dialogfenster',
    icon: 'calculator',
    content: `
      <p class="mb-3">Ordne eine im Journal markierte Abbuchung einem bestehenden Kredit- oder Ratenkaufplan und der passenden Fälligkeitsrate zu.</p>
      <p class="text-slate-600">Erlaubt die Auswahl aus allen aktiven Tilgungsplänen und deren noch offenen Raten.</p>
    `
  },

  'modal-fints-sync': {
    title: 'FinTS Online-Synchronisation',
    category: 'Dialogfenster',
    icon: 'refresh-cw',
    content: `
      <p class="mb-3">Startet den verschlüsselten Online-Abruf von Umsätzen direkt von den Bankservern (HBCI/FinTS 3.0).</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li>Wähle das abzurufende Bankkonto aus.</li>
        <li>Gib deine Online-PIN ein (wird für den Abruf verwendet und nicht auf dem Server gespeichert).</li>
        <li>Bestätige die pushTAN auf deinem Smartphone, falls die Bank eine Freigabe anfordert.</li>
      </ul>
    `
  },

  'modal-amortization-detail': {
    title: 'Tilgungsplan-Details',
    category: 'Dialogfenster',
    icon: 'file-text',
    content: `
      <p class="mb-3">Detailansicht und Tilgungsfortschritt eines Kredits oder einer Finanzierung.</p>
      <ul class="list-disc pl-4 space-y-1.5 mb-3 text-slate-600">
        <li><strong>Tilgungsverlauf:</strong> Übersicht der fälligen Raten, Zins- und Tilgungsanteile.</li>
        <li><strong>Verknüpfte Buchungen:</strong> Reale Bankbuchungen, die als Ratenzahlung zugeordnet wurden.</li>
        <li><strong>Sondertilgungen:</strong> Erfassung außerplanmäßiger Tilgungen.</li>
      </ul>
    `
  },

  'modal-day-details': {
    title: 'Tagesübersicht (Umsätze)',
    category: 'Dialogfenster',
    icon: 'calendar',
    content: `
      <p class="mb-3">Zeigt alle Einnahmen und Ausgaben an einem bestimmten Tag im Detail an.</p>
      <p class="text-slate-600">Öffnet sich bei Klick auf einen Datenpunkt im Monatsverlaufs-Diagramm.</p>
    `
  },

  'modal-tx-drilldown': {
    title: 'Buchungsdetails (Drilldown)',
    category: 'Dialogfenster',
    icon: 'receipt',
    content: `
      <p class="mb-3">Zeigt alle zugehörigen Buchungen für eine ausgewählte Kategorie, ein Label oder einen Monat an.</p>
      <p class="text-slate-600">Öffnet sich bei Klick auf Datenelemente im Dashboard, in den Statistiken oder im Kategorie-Cashflow.</p>
    `
  }
};

function openHelp(helpKey) {
  closeQuickPopovers();
  const item = HELP_CATALOG[helpKey] || {
    title: 'Hilfe & Information',
    category: 'Dokumentation',
    icon: 'help-circle',
    content: '<p>Zu diesem Element steht derzeit keine spezifische Hilfebeschreibung zur Verfügung.</p>'
  };

  const modal = document.getElementById('modal-help');
  const titleEl = document.getElementById('modal-help-title');
  const catEl = document.getElementById('modal-help-category');
  const iconEl = document.getElementById('modal-help-icon');
  const bodyEl = document.getElementById('modal-help-body');

  if (titleEl) titleEl.textContent = item.title;
  if (catEl) catEl.textContent = item.category || 'Hilfe';
  if (bodyEl) bodyEl.innerHTML = item.content;

  if (iconEl) {
    iconEl.setAttribute('data-lucide', item.icon || 'help-circle');
  }

  if (modal) {
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  refreshIcons();
}

function closeHelpModal() {
  const modal = document.getElementById('modal-help');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeQuickPopovers();
    closeHelpModal();
    ['modal-transaction', 'modal-rule', 'modal-recurring-rule', 'modal-payee', 'modal-auto-rule', 'modal-bulk-edit', 'modal-category', 'modal-account', 'modal-label', 'modal-save-filter', 'modal-budget', 'modal-budget-suggestion', 'modal-split-transaction', 'modal-amortization-form', 'modal-amortization-detail', 'modal-amortization-link-tx', 'modal-amortization-export', 'modal-fints-sync', 'modal-day-details', 'modal-tx-drilldown'].forEach(closeModal);
  }
});


function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ============================================================================
// Tilgungspläne (Amortization Plans)
// ============================================================================
state.amortizationPlans = [];
state.currentAmortizationPlan = null;

async function loadAmortizationPlans() {
  try {
    const plans = await fetch('/api/amortization-plans').then(r => r.json());
    state.amortizationPlans = plans || [];

    let openTotal = 0;
    let activeCount = 0;
    let completedCount = 0;
    let monthlyRateTotal = 0;

    // Get currently selected month YYYY-MM
    const d = state.globalMonthDate || new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const selectedYM = `${y}-${m}`;

    state.amortizationPlans.forEach(p => {
      openTotal += (p.open_amount || 0);
      if (p.is_completed) {
        completedCount++;
      } else {
        activeCount++;
        // Calculate rate for selected month: check installments in selected month
        if (p.installments && p.installments.length > 0) {
          const monthInsts = p.installments.filter(i => i.due_date && i.due_date.startsWith(selectedYM));
          const monthSum = monthInsts.reduce((acc, i) => acc + (parseFloat(i.amount) || 0), 0);
          monthlyRateTotal += monthSum;
        } else if (p.num_installments > 0) {
          const startDateYM = p.start_date ? p.start_date.slice(0, 7) : '';
          const endDateYM = p.end_date ? p.end_date.slice(0, 7) : '';
          if ((!startDateYM || startDateYM <= selectedYM) && (!endDateYM || endDateYM >= selectedYM)) {
            const avgRate = p.total_cost / p.num_installments;
            monthlyRateTotal += avgRate;
          }
        }
      }
    });

    const openTotalEl = document.getElementById('amort-kpi-open-total');
    if (openTotalEl) openTotalEl.textContent = formatCurrency(openTotal);

    const activeCountEl = document.getElementById('amort-kpi-active-count');
    if (activeCountEl) activeCountEl.textContent = activeCount;

    const completedCountEl = document.getElementById('amort-kpi-completed-count');
    if (completedCountEl) completedCountEl.textContent = completedCount;

    const monthlyRateEl = document.getElementById('amort-kpi-monthly-rate');
    if (monthlyRateEl) monthlyRateEl.textContent = `${formatCurrency(monthlyRateTotal)} / Mo`;

    const germanMonths = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
    const rateSubEl = document.getElementById('amort-kpi-monthly-rate-sub');
    if (rateSubEl) rateSubEl.textContent = `Geplante Belastung im ${germanMonths[d.getMonth()]} ${d.getFullYear()}`;

    filterAmortizationPlansList();
  } catch (err) {
    console.error('Fehler beim Laden der Tilgungspläne:', err);
  }
}

function filterAmortizationPlansList() {
  const searchInput = document.getElementById('amortization-search-input');
  const query = searchInput ? searchInput.value.toLowerCase().trim() : '';

  const statusSel = document.getElementById('amortization-status-filter');
  const statusVal = statusSel ? statusSel.value : 'all';

  let filtered = (state.amortizationPlans || []).filter(plan => {
    if (statusVal === 'active' && plan.is_completed) return false;
    if (statusVal === 'completed' && !plan.is_completed) return false;

    if (query) {
      const matchName = (plan.name || '').toLowerCase().includes(query);
      const matchCat = (plan.category_name || '').toLowerCase().includes(query);
      const matchAcc = (plan.account_name || '').toLowerCase().includes(query);
      const matchNotes = (plan.notes || '').toLowerCase().includes(query);
      const matchAmt = String(plan.total_amount || '').includes(query) || String(plan.open_amount || '').includes(query);
      return matchName || matchCat || matchAcc || matchNotes || matchAmt;
    }

    return true;
  });

  const countBadge = document.getElementById('amortization-count-badge');
  if (countBadge) {
    if ((state.amortizationPlans || []).length === filtered.length) {
      countBadge.textContent = `${filtered.length} Pläne gesamt`;
    } else {
      countBadge.textContent = `${filtered.length} von ${state.amortizationPlans.length} Plänen`;
    }
  }

  renderAmortizationPlansGrid(filtered);
}

function resetAmortizationFilters() {
  const sInput = document.getElementById('amortization-search-input');
  if (sInput) sInput.value = '';
  const stSel = document.getElementById('amortization-status-filter');
  if (stSel) stSel.value = 'all';
  filterAmortizationPlansList();
}

function renderAmortizationPlansGrid(plans = null) {
  const container = document.getElementById('amortization-plans-container');
  if (!container) return;

  const planList = plans !== null ? plans : (state.amortizationPlans || []);

  if (!state.amortizationPlans || state.amortizationPlans.length === 0) {
    container.innerHTML = `
      <div class="bg-white p-8 md:p-12 rounded-2xl border border-slate-200 card-shadow text-center space-y-4">
        <div class="w-14 h-14 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
          <i data-lucide="calculator" class="w-7 h-7"></i>
        </div>
        <div>
          <h3 class="text-base font-bold text-slate-900">Noch keine Tilgungspläne angelegt</h3>
          <p class="text-xs md:text-sm text-slate-500 max-w-md mx-auto mt-1">
            Erstelle einen Tilgungsplan für einen Ratenkauf (z. B. Spülmaschine, Möbel) oder Kredit, um den Tilgungsverlauf und die Restschuld im Blick zu behalten.
          </p>
        </div>
        <button onclick="openAmortizationFormModal()" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-xs md:text-sm inline-flex items-center gap-2 shadow-sm transition-colors">
          <i data-lucide="plus" class="w-4 h-4"></i>
          <span>Ersten Tilgungsplan anlegen</span>
        </button>
      </div>
    `;
    refreshIcons();
    return;
  }

  if (planList.length === 0) {
    container.innerHTML = `
      <div class="bg-white p-8 rounded-2xl border border-slate-200 card-shadow text-center text-slate-400 space-y-2">
        <i data-lucide="search-x" class="w-8 h-8 mx-auto text-slate-300"></i>
        <div class="text-sm font-semibold text-slate-700">Keine passenden Tilgungspläne gefunden</div>
        <div class="text-xs text-slate-500">Passe deine Suche oder deinen Statusfilter an.</div>
      </div>
    `;
    refreshIcons();
    return;
  }

  container.innerHTML = planList.map(plan => {
    const isDone = plan.is_completed;
    const badgeClass = isDone ? 'bg-emerald-100 text-emerald-800 border-emerald-200' : 'bg-blue-100 text-blue-800 border-blue-200';
    const badgeText = isDone ? 'Abgeschlossen' : 'Aktiv';
    const progressPct = plan.progress_percentage || 0;

    const catBg = plan.category_color ? `${plan.category_color}20` : '#f1f5f9';
    const catFg = plan.category_color ? plan.category_color : '#475569';

    const catBadge = plan.category_name ? `
      <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium" style="background-color: ${catBg}; color: ${catFg}">
        <i data-lucide="${plan.category_icon || 'tag'}" class="w-3 h-3"></i>
        <span>${escapeHtml(plan.category_name)}</span>
      </span>
    ` : '';

    const accBadge = plan.account_name ? `
      <span class="badge bg-slate-100 text-slate-700 border border-slate-200 text-[10px]">
        ${escapeHtml(plan.account_name)}
      </span>
    ` : '';

    const nextDue = plan.next_due_date ? formatDateDE(plan.next_due_date) : (isDone ? 'Vollständig getilgt' : '-');
    const endDate = plan.end_date ? formatDateDE(plan.end_date) : '-';
    const avgRate = plan.num_installments > 0 ? (plan.total_cost / plan.num_installments) : 0;

    // Determine next pending installment amount or fallback to avgRate
    const nextPendingInst = (plan.installments || []).find(i => i.status === 'pending');
    const nextRateAmount = nextPendingInst ? parseFloat(nextPendingInst.amount) : avgRate;
    const isYearlyInterest = plan.interest_type === 'yearly';
    const basePrincipal = nextPendingInst ? parseFloat(nextPendingInst.principal_amount) : 0;

    return `
      <div onclick="openAmortizationDetailModal(${plan.id})" class="bg-white p-5 rounded-2xl border border-slate-200 card-shadow space-y-4 hover:border-blue-400 hover:shadow-md cursor-pointer transition-all">
        <!-- Card Header -->
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="font-bold text-base md:text-lg text-slate-900 hover:text-blue-600 transition-colors truncate">${escapeHtml(plan.name)}</h3>
              <span class="badge ${badgeClass} text-[11px] border">${badgeText}</span>
            </div>
            <div class="mt-1.5 flex items-center gap-2 flex-wrap text-xs text-slate-500">
              ${catBadge}
              ${accBadge}
              ${plan.interest_rate > 0 ? `<span class="badge bg-amber-50 text-amber-700 border border-amber-200 text-[10px]">${plan.interest_rate} % p.a. ${plan.interest_type === 'yearly' ? 'Jahreszins (zum Jahresende)' : 'Zins (monatlich)'}</span>` : '<span class="badge bg-slate-100 text-slate-600 border border-slate-200 text-[10px]">0% Finanzierung</span>'}
            </div>
          </div>

          <!-- Edit & Delete Action Icons -->
          <div class="flex items-center gap-1 flex-shrink-0" onclick="event.stopPropagation()">
            <button onclick="editAmortizationPlan(${plan.id}); event.stopPropagation();" title="Plan bearbeiten" class="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-colors">
              <i data-lucide="edit-3" class="w-4 h-4"></i>
            </button>
            <button onclick="deleteAmortizationPlan(${plan.id}); event.stopPropagation();" title="Plan löschen" class="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors">
              <i data-lucide="trash-2" class="w-4 h-4"></i>
            </button>
            <button onclick="openAmortizationDetailModal(${plan.id}); event.stopPropagation();" title="Tilgungsverlauf anzeigen" class="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-colors">
              <i data-lucide="chevron-right" class="w-5 h-5"></i>
            </button>
          </div>
        </div>

        <!-- Progress Bar & Restbetrag -->
        <div class="space-y-2 bg-slate-50/80 p-3.5 rounded-xl border border-slate-200/80">
          <div class="flex items-center justify-between text-xs">
            <span class="text-slate-500 font-medium">Offener Restbetrag</span>
            <span class="font-bold text-rose-600 text-sm md:text-base">${formatCurrency(plan.open_amount)}</span>
          </div>
          <div class="w-full bg-slate-200 h-2.5 rounded-full overflow-hidden">
            <div class="bg-blue-600 h-full transition-all duration-500" style="width: ${progressPct}%"></div>
          </div>
          <div class="flex items-center justify-between text-[11px] text-slate-500">
            <span>Getilgt: <b>${formatCurrency(plan.paid_principal ?? plan.paid_amount)}</b> von ${formatCurrency(plan.total_amount)}</span>
            <span>Fortschritt: <b>${progressPct}%</b></span>
          </div>
        </div>

        <!-- Metrics Bar -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
          <div class="bg-slate-50/50 p-2.5 rounded-xl border border-slate-100">
            <div class="text-[11px] text-slate-400">Raten getilgt</div>
            <div class="font-bold text-slate-800">${plan.paid_installments || (plan.total_installments - plan.remaining_installments)} von ${plan.total_installments}</div>
          </div>
          <div class="bg-slate-50/50 p-2.5 rounded-xl border border-slate-100">
            <div class="text-[11px] text-slate-400">Nächste Rate</div>
            <div class="font-bold text-slate-800">${isDone ? '-' : formatCurrency(nextRateAmount)}</div>
            ${!isDone && isYearlyInterest && nextPendingInst && nextPendingInst.interest_amount > 0 ? `<div class="text-[10px] text-amber-600 font-medium">inkl. Jahreszins (${formatCurrency(nextPendingInst.interest_amount)})</div>` : ''}
            ${!isDone && isYearlyInterest && (!nextPendingInst || nextPendingInst.interest_amount === 0) ? `<div class="text-[10px] text-slate-400">Basistilgung</div>` : ''}
          </div>
          <div class="bg-slate-50/50 p-2.5 rounded-xl border border-slate-100">
            <div class="text-[11px] text-slate-400">Nächste Fälligkeit</div>
            <div class="font-bold text-slate-800">${nextDue}</div>
          </div>
          <div class="bg-slate-50/50 p-2.5 rounded-xl border border-slate-100">
            <div class="text-[11px] text-slate-400">Tilgungsende</div>
            <div class="font-bold text-slate-800">${endDate}</div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function toggleAmortCalcMode() {
  const mode = document.querySelector('input[name="amort-calc-mode"]:checked')?.value || 'installments';
  const instField = document.getElementById('amort-field-installments');
  const rateField = document.getElementById('amort-field-monthly-rate');
  const instInput = document.getElementById('amort-form-num-installments');
  const rateInput = document.getElementById('amort-form-monthly-rate');

  if (mode === 'rate') {
    instField?.classList.add('hidden');
    rateField?.classList.remove('hidden');
    if (instInput) instInput.removeAttribute('required');
    if (rateInput) rateInput.setAttribute('required', 'required');
  } else {
    rateField?.classList.add('hidden');
    instField?.classList.remove('hidden');
    if (rateInput) rateInput.removeAttribute('required');
    if (instInput) instInput.setAttribute('required', 'required');
  }
  updateAmortizationFormPreview();
}

function updateAmortizationFormPreview() {
  const previewText = document.getElementById('amort-calc-preview-text');
  if (!previewText) return;

  const totalAmount = parseFloat(document.getElementById('amort-form-total-amount')?.value || 0);
  const interestRate = parseFloat(document.getElementById('amort-form-interest-rate')?.value || 0);
  const interestType = document.getElementById('amort-form-interest-type')?.value || 'monthly';
  const mode = document.querySelector('input[name="amort-calc-mode"]:checked')?.value || 'installments';

  if (totalAmount <= 0) {
    previewText.textContent = 'Gib eine Gesamtsumme ein, um die Vorschau anzuzeigen.';
    return;
  }

  if (mode === 'rate') {
    const rate = parseFloat(document.getElementById('amort-form-monthly-rate')?.value || 0);
    if (rate <= 0) {
      previewText.textContent = 'Gib eine Monatsrate ein, um die Laufzeit zu berechnen.';
      return;
    }
    if (interestRate > 0 && interestType === 'monthly') {
      const pRate = (interestRate / 100.0) / 12.0;
      const firstInt = totalAmount * pRate;
      if (rate <= firstInt) {
        previewText.textContent = `⚠️ Monatsrate (min. ${(firstInt + 0.01).toFixed(2)} €) deckt nicht die monatlichen Zinsen.`;
        return;
      }
    }
    let months = Math.ceil(totalAmount / rate);
    if (interestRate > 0 && interestType === 'monthly') {
      let bal = totalAmount;
      let m = 0;
      const pRate = (interestRate / 100.0) / 12.0;
      while (bal > 0.01 && m < 1200) {
        m++;
        const curInt = bal * pRate;
        const pPay = rate - curInt;
        if (pPay <= 0) break;
        bal -= pPay;
      }
      months = m;
    }
    const years = (months / 12).toFixed(1);
    if (interestRate > 0 && interestType === 'yearly') {
      previewText.textContent = `💡 Errechnete Laufzeit: ca. ${months} Monate (${years} Jahre) bei ${formatCurrency(rate)} Tilgung / Monat (${interestRate}% p.a. Jahreszins zum Jahresende).`;
    } else {
      const zinsInfo = interestRate > 0 ? ` (${interestRate}% p.a. Zins monatlich)` : ' (0% Finanzierung)';
      previewText.textContent = `💡 Errechnete Laufzeit: ca. ${months} Monate (${years} Jahre) bei ${formatCurrency(rate)} / Monat${zinsInfo}.`;
    }
  } else {
    const numInst = parseInt(document.getElementById('amort-form-num-installments')?.value || 12);
    if (numInst <= 0) {
      previewText.textContent = 'Gib eine gültige Anzahl an Raten ein.';
      return;
    }
    let approxRate = totalAmount / numInst;
    if (interestRate > 0 && interestType === 'monthly') {
      const pRate = (interestRate / 100.0) / 12.0;
      const factor = Math.pow(1 + pRate, numInst);
      approxRate = totalAmount * (pRate * factor) / (factor - 1);
    }
    if (interestRate > 0 && interestType === 'yearly') {
      previewText.textContent = `💡 Errechnete Rate: ca. ${formatCurrency(approxRate)} Tilgung / Monat über ${numInst} Monate (${interestRate}% p.a. Jahreszins zum Jahresende).`;
    } else {
      const zinsInfo = interestRate > 0 ? ` mit ${interestRate}% p.a. Zins monatlich` : ' (0% Finanzierung)';
      previewText.textContent = `💡 Errechnete Rate: ca. ${formatCurrency(approxRate)} / Monat über ${numInst} Monate${zinsInfo}.`;
    }
  }
}

function openAmortizationFormModal(planId = null) {
  const form = document.getElementById('form-amortization-plan');
  if (form) form.reset();

  document.getElementById('amort-form-id').value = planId || '';

  const catSelect = document.getElementById('amort-form-category-id');
  if (catSelect) {
    catSelect.innerHTML = '<option value="">Keine Standard-Kategorie</option>' +
      state.categories.map(c => `<option value="${c.id}">${escapeHtml(c.parent_name ? c.parent_name + ' › ' + c.name : c.name)}</option>`).join('');
  }

  const accSelect = document.getElementById('amort-form-account-id');
  if (accSelect) {
    accSelect.innerHTML = '<option value="">Kein Standard-Konto</option>' +
      state.accounts.map(a => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('');
  }

  const titleEl = document.getElementById('modal-amort-form-title');

  if (planId) {
    const plan = state.amortizationPlans.find(p => p.id === planId);
    if (plan) {
      if (titleEl) titleEl.textContent = 'Tilgungsplan bearbeiten';
      document.getElementById('amort-form-name').value = plan.name || '';
      document.getElementById('amort-form-total-amount').value = plan.total_amount || '';
      document.getElementById('amort-form-interest-rate').value = plan.interest_rate || 0.0;
      document.getElementById('amort-form-interest-type').value = plan.interest_type || 'monthly';
      document.getElementById('amort-form-num-installments').value = plan.num_installments || 12;

      let regularRate = '';
      if (plan.interest_type === 'yearly') {
        if (plan.installments && plan.installments.length > 0 && plan.installments[0].principal_amount) {
          regularRate = Number(plan.installments[0].principal_amount).toFixed(2);
        } else if (plan.num_installments > 0) {
          regularRate = (plan.total_amount / plan.num_installments).toFixed(2);
        }
      } else {
        regularRate = plan.num_installments > 0 ? (plan.total_cost / plan.num_installments).toFixed(2) : '';
      }
      document.getElementById('amort-form-monthly-rate').value = regularRate;

      document.getElementById('amort-form-start-date').value = plan.start_date ? plan.start_date.slice(0, 10) : '';
      document.getElementById('amort-form-frequency').value = plan.frequency || 'monthly';
      if (catSelect) catSelect.value = plan.category_id || '';
      if (accSelect) accSelect.value = plan.account_id || '';
      document.getElementById('amort-form-notes').value = plan.notes || '';

      if (plan.interest_type === 'yearly') {
        const rateRadio = document.querySelector('input[name="amort-calc-mode"][value="rate"]');
        if (rateRadio) rateRadio.checked = true;
      } else {
        const instRadio = document.querySelector('input[name="amort-calc-mode"][value="installments"]');
        if (instRadio) instRadio.checked = true;
      }
      toggleAmortCalcMode();
    }
  } else {
    if (titleEl) titleEl.textContent = 'Neuen Tilgungsplan anlegen';
    document.getElementById('amort-form-interest-type').value = 'monthly';
    document.getElementById('amort-form-start-date').value = new Date().toISOString().slice(0, 10);
    const instRadio = document.querySelector('input[name="amort-calc-mode"][value="installments"]');
    if (instRadio) instRadio.checked = true;
    toggleAmortCalcMode();
  }

  openModal('modal-amortization-form');
}

function editAmortizationPlan(planId) {
  openAmortizationFormModal(planId);
}

async function saveAmortizationPlan(event) {
  event.preventDefault();
  const planId = document.getElementById('amort-form-id').value;
  const mode = document.querySelector('input[name="amort-calc-mode"]:checked')?.value || 'installments';

  const payload = {
    name: document.getElementById('amort-form-name').value.trim(),
    total_amount: parseFloat(document.getElementById('amort-form-total-amount').value),
    interest_rate: parseFloat(document.getElementById('amort-form-interest-rate').value || 0),
    interest_type: document.getElementById('amort-form-interest-type').value || 'monthly',
    start_date: document.getElementById('amort-form-start-date').value,
    frequency: document.getElementById('amort-form-frequency').value,
    category_id: document.getElementById('amort-form-category-id').value || null,
    account_id: document.getElementById('amort-form-account-id').value || null,
    notes: document.getElementById('amort-form-notes').value.trim()
  };

  if (mode === 'rate') {
    payload.monthly_rate = parseFloat(document.getElementById('amort-form-monthly-rate').value);
  } else {
    payload.num_installments = parseInt(document.getElementById('amort-form-num-installments').value);
  }

  try {
    let res;
    if (planId) {
      res = await fetch(`/api/amortization-plans/${planId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, regenerate: true })
      });
    } else {
      res = await fetch('/api/amortization-plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || 'Fehler beim Speichern');
      return;
    }

    closeModal('modal-amortization-form');
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler beim Speichern des Tilgungsplans:', err);
    alert('Fehler beim Speichern');
  }
}

async function deleteAmortizationPlan(planId) {
  if (!confirm('Möchtest du diesen Tilgungsplan inklusive aller Raten wirklich löschen?')) return;

  try {
    const res = await fetch(`/api/amortization-plans/${planId}`, { method: 'DELETE' });
    if (!res.ok) {
      alert('Fehler beim Löschen');
      return;
    }

    closeModal('modal-amortization-detail');
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler beim Löschen:', err);
    alert('Fehler beim Löschen');
  }
}

async function openAmortizationDetailModal(planId) {
  try {
    const plan = await fetch(`/api/amortization-plans/${planId}`).then(r => r.json());
    state.currentAmortizationPlan = plan;

    document.getElementById('amort-detail-name').textContent = plan.name;
    document.getElementById('amort-detail-sub').textContent = `${plan.num_installments} Raten (${plan.frequency === 'monthly' ? 'monatlich' : plan.frequency}) ${plan.interest_rate > 0 ? '• ' + plan.interest_rate + '% p.a. Zins' : '• 0% Finanzierung'}`;

    const statusBadge = document.getElementById('amort-detail-status-badge');
    if (statusBadge) {
      statusBadge.className = plan.is_completed ? 'badge bg-emerald-100 text-emerald-800' : 'badge bg-blue-100 text-blue-800';
      statusBadge.textContent = plan.is_completed ? 'Abgeschlossen' : 'Aktiv';
    }

    document.getElementById('amort-detail-total-cost').textContent = formatCurrency(plan.total_cost);
    document.getElementById('amort-detail-total-interest-sub').textContent = `davon ${formatCurrency(plan.total_interest)} Zinsen`;

    document.getElementById('amort-detail-paid-amt').textContent = formatCurrency(plan.paid_principal ?? plan.paid_amount);
    document.getElementById('amort-detail-paid-inst-sub').textContent = `${plan.paid_installments} von ${plan.total_installments} Raten bezahlt`;

    document.getElementById('amort-detail-open-amt').textContent = formatCurrency(plan.open_amount);
    document.getElementById('amort-detail-remaining-inst-sub').textContent = `${plan.remaining_installments} Raten verbleibend`;

    const pct = plan.progress_percentage || 0;
    document.getElementById('amort-detail-progress-pct').textContent = `${pct} %`;
    const progressBar = document.getElementById('amort-detail-progress-bar');
    if (progressBar) progressBar.style.width = `${pct}%`;

    const btnExport = document.getElementById('amort-detail-btn-export');
    if (btnExport) btnExport.onclick = () => openAmortizationExportModal(plan.id);

    const btnRecalc = document.getElementById('amort-detail-btn-recalc');
    if (btnRecalc) btnRecalc.onclick = () => recalculateAmortizationPlan(plan.id);

    const btnEdit = document.getElementById('amort-detail-btn-edit');
    if (btnEdit) btnEdit.onclick = () => { closeModal('modal-amortization-detail'); editAmortizationPlan(plan.id); };

    const btnDelete = document.getElementById('amort-detail-btn-delete');
    if (btnDelete) btnDelete.onclick = () => deleteAmortizationPlan(plan.id);

    renderAmortizationInstallmentsTable(plan);

    openModal('modal-amortization-detail');
  } catch (err) {
    console.error('Fehler beim Laden der Plan-Details:', err);
  }
}

function renderAmortizationInstallmentsTable(plan) {
  const tbody = document.getElementById('amort-detail-tbody');
  if (!tbody) return;

  if (!plan.installments || plan.installments.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center py-6 text-slate-400">Keine Raten vorhanden.</td></tr>';
    return;
  }

  tbody.innerHTML = plan.installments.map(inst => {
    const isPaid = inst.status === 'paid';
    const statusBadge = isPaid
      ? `<span class="badge bg-emerald-100 text-emerald-800 text-[10px]">Bezahlt</span>`
      : `<span class="badge bg-amber-100 text-amber-800 text-[10px]">Offen</span>`;

    let actionContent = '';
    if (isPaid) {
      if (inst.transaction_id) {
        actionContent = `
          <div class="flex items-center justify-end gap-1.5 text-xs text-emerald-700 font-medium">
            <i data-lucide="check-circle" class="w-3.5 h-3.5 text-emerald-600"></i>
            <span>Buchung #${inst.transaction_id}</span>
            <button onclick="unlinkAmortizationInstallmentFromDetail(${plan.id}, ${inst.id})" class="text-slate-400 hover:text-rose-600 ml-1 p-0.5" title="Verknüpfung auflösen">
              <i data-lucide="unlink" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        `;
      } else {
        actionContent = `
          <div class="flex items-center justify-end gap-1.5">
            <span class="text-xs text-slate-500">Manuell als bezahlt markiert</span>
            <button onclick="unlinkAmortizationInstallmentFromDetail(${plan.id}, ${inst.id})" class="text-slate-400 hover:text-rose-600 p-0.5" title="Auf Offen zurücksetzen">
              <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        `;
      }
    } else {
      actionContent = `
        <div class="flex items-center justify-end gap-2">
          <button onclick="createTxForInstallment(${plan.id}, ${inst.id})" class="px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md shadow-xs transition-colors flex items-center gap-1" title="Erstellt eine echte Buchung in deinen Umsätzen und markiert die Rate als bezahlt">
            <i data-lucide="plus-circle" class="w-3 h-3"></i>
            <span>Buchen</span>
          </button>
          <button onclick="openAmortizationLinkTxModal(${plan.id}, ${inst.id})" class="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md transition-colors flex items-center gap-1" title="Bestehende Buchung zuweisen">
            <i data-lucide="link" class="w-3 h-3"></i>
            <span>Verknüpfen</span>
          </button>
        </div>
      `;
    }

    return `
      <tr class="hover:bg-slate-50/80 transition-colors ${isPaid ? 'bg-slate-50/40 text-slate-600' : ''}">
        <td class="p-3 font-semibold text-slate-700">${inst.installment_number}</td>
        <td class="p-3 font-medium">${formatDateDE(inst.due_date)}</td>
        <td class="p-3 text-right font-bold text-slate-900">${formatCurrency(inst.amount)}</td>
        <td class="p-3 text-right font-medium text-slate-700">${formatCurrency(inst.principal_amount)}</td>
        <td class="p-3 text-right text-slate-500">${formatCurrency(inst.interest_amount)}</td>
        <td class="p-3 text-right text-slate-600">${formatCurrency(inst.remaining_balance)}</td>
        <td class="p-3 text-center">${statusBadge}</td>
        <td class="p-3 text-right">${actionContent}</td>
      </tr>
    `;
  }).join('');

  refreshIcons();
}

async function createTxForInstallment(planId, instId) {
  try {
    const res = await fetch(`/api/amortization-plans/${planId}/installments/${instId}/create-transaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || 'Fehler beim Erstellen der Buchung');
      return;
    }

    await openAmortizationDetailModal(planId);
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler beim Buchen der Rate:', err);
    alert('Fehler beim Erstellen der Buchung');
  }
}

async function unlinkAmortizationInstallmentFromDetail(planId, instId) {
  try {
    const res = await fetch(`/api/amortization-plans/${planId}/installments/${instId}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: null })
    });

    if (!res.ok) {
      alert('Fehler beim Auflösen der Verknüpfung');
      return;
    }

    await openAmortizationDetailModal(planId);
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler:', err);
  }
}

async function recalculateAmortizationPlan(planId) {
  if (!confirm('Möchten Sie die zukünftigen Raten und Zinsen anhand der bisher bezahlten Raten neu berechnen? Bereits bezahlte Raten bleiben unverändert.')) {
    return;
  }

  const btnRecalc = document.getElementById('amort-detail-btn-recalc');
  const origHtml = btnRecalc ? btnRecalc.innerHTML : '';
  if (btnRecalc) {
    btnRecalc.disabled = true;
    btnRecalc.innerHTML = `<span class="inline-block animate-spin rounded-full h-3.5 w-3.5 border-2 border-blue-600 border-t-transparent mr-1"></span><span>Berechne...</span>`;
  }

  try {
    const res = await fetch(`/api/amortization-plans/${planId}/recalculate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      alert(err.error || 'Fehler beim Neuberechnen des Tilgungsplans');
      return;
    }

    await openAmortizationDetailModal(planId);
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler bei der Neuberechnung:', err);
    alert('Fehler bei der Neuberechnung des Tilgungsplans');
  } finally {
    if (btnRecalc) {
      btnRecalc.disabled = false;
      btnRecalc.innerHTML = origHtml;
      refreshIcons();
    }
  }
}

let linkTxCache = [];

async function openAmortizationLinkTxModal(planId, instId) {
  document.getElementById('amort-link-plan-id').value = planId;
  document.getElementById('amort-link-inst-id').value = instId;
  const searchInput = document.getElementById('amort-link-search');
  if (searchInput) searchInput.value = '';

  const suggestionsListEl = document.getElementById('amort-link-suggestions-list');
  const suggestionsCountEl = document.getElementById('amort-link-suggestions-count');
  const manualDetailsEl = document.getElementById('amort-link-manual-details');
  const instInfoEl = document.getElementById('amort-link-inst-info');
  const unlinkContainer = document.getElementById('amort-link-unlink-container');

  if (suggestionsCountEl) suggestionsCountEl.innerHTML = '';
  if (manualDetailsEl) manualDetailsEl.open = false;
  if (instInfoEl) {
    instInfoEl.innerHTML = `
      <div class="flex items-center gap-2 text-slate-500 py-2">
        <div class="inline-block animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent"></div>
        <span>Lade Raten- und Buchungsinformationen...</span>
      </div>
    `;
  }
  if (suggestionsListEl) {
    suggestionsListEl.innerHTML = `
      <div class="p-6 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-2">
        <div class="inline-block animate-spin rounded-full h-5 w-5 border-2 border-blue-600 border-t-transparent"></div>
        <span class="font-medium text-slate-600">Suche passende Kontobuchungen...</span>
      </div>
    `;
  }

  openModal('modal-amortization-link-tx');
  refreshIcons();

  const plan = state.currentAmortizationPlan;
  let inst = plan?.installments ? plan.installments.find(i => i.id === instId) : null;

  try {
    const [suggsRes, txRes] = await Promise.all([
      fetch(`/api/amortization-plans/${planId}/installments/${instId}/transaction-suggestions?t=${Date.now()}`, { cache: 'no-cache' }).then(r => r.json()).catch(() => []),
      fetch(`/api/transactions?limit=150&exclude_linked_amortization=1${inst?.transaction_id ? '&allow_transaction_id=' + inst.transaction_id : ''}`).then(r => r.json()).catch(() => ({ transactions: [] }))
    ]);

    const suggestions = Array.isArray(suggsRes) ? suggsRes : [];
    linkTxCache = txRes.transactions || [];

    // Header sub & info box
    const subEl = document.getElementById('amort-link-sub');
    if (subEl && inst) {
      subEl.textContent = `Rate #${inst.installment_number} (${formatCurrency(inst.amount)} fällig am ${formatDateDE(inst.due_date)})`;
    }

    if (instInfoEl && inst) {
      const isLinked = !!inst.transaction_id;
      instInfoEl.innerHTML = `
        <div class="flex items-center justify-between">
          <span class="font-bold text-slate-900 text-sm">
            ${escapeHtml(plan?.name || 'Tilgungsplan')} — Rate #${inst.installment_number}${plan?.num_installments ? ` von ${plan.num_installments}` : ''}
          </span>
          <span class="font-extrabold text-sm text-slate-900">${formatCurrency(inst.amount)}</span>
        </div>
        <div class="text-slate-500 text-[11px] flex flex-wrap items-center gap-2 mt-0.5">
          <span>Fällig: <strong>${formatDateDE(inst.due_date)}</strong></span>
          <span>•</span>
          <span>Tilgung: ${formatCurrency(inst.principal_amount || 0)}</span>
          <span>•</span>
          <span>Zinsen: ${formatCurrency(inst.interest_amount || 0)}</span>
          ${plan?.account_name ? `<span>• Verrechnungskonto: ${escapeHtml(plan.account_name)}</span>` : ''}
        </div>
        ${isLinked ? `
          <div class="mt-2 pt-2 border-t border-slate-200 text-blue-700 font-semibold flex items-center justify-between">
            <span class="flex items-center gap-1.5">
              <i data-lucide="link" class="w-3.5 h-3.5 text-blue-600"></i>
              <span>Aktuell verknüpft mit Buchung #${inst.transaction_id}</span>
            </span>
          </div>
        ` : ''}
      `;
    }

    if (unlinkContainer) {
      unlinkContainer.style.display = (inst && inst.transaction_id) ? 'block' : 'none';
    }

    // Render suggestions
    if (suggestionsListEl) {
      if (suggestions.length === 0) {
        if (suggestionsCountEl) {
          suggestionsCountEl.innerHTML = `<span class="text-slate-400">0 Vorschläge</span>`;
        }
        suggestionsListEl.innerHTML = `
          <div class="p-4 text-center bg-slate-50 border border-dashed border-slate-200 rounded-xl text-slate-500 text-xs">
            <i data-lucide="sparkles" class="w-5 h-5 mx-auto mb-1.5 text-slate-300"></i>
            <p class="font-bold text-slate-700">Keine automatischen Vorschläge gefunden</p>
            <p class="text-[11px] text-slate-500 mt-0.5">Es wurden keine ungebuchten Transaktionen mit passendem Betrag oder Datum gefunden. Bitte nutze die Suche unten.</p>
          </div>
        `;
        if (manualDetailsEl) manualDetailsEl.open = true;
      } else {
        if (suggestionsCountEl) {
          suggestionsCountEl.innerHTML = `<span class="font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">${suggestions.length} ${suggestions.length === 1 ? 'Vorschlag' : 'Vorschläge'}</span>`;
        }
        if (manualDetailsEl) manualDetailsEl.open = false;

        suggestionsListEl.innerHTML = suggestions.map(s => {
          let scoreBadge = '';
          if (s.score >= 80) {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-2xs">
                <i data-lucide="check-circle" class="w-3 h-3 text-emerald-600"></i>
                <span>${s.score}% Match</span>
              </span>
            `;
          } else if (s.score >= 60) {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                <i data-lucide="sparkles" class="w-3 h-3 text-blue-600"></i>
                <span>${s.score}% Match</span>
              </span>
            `;
          } else {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                <span>${s.score}% Match</span>
              </span>
            `;
          }

          let dateDiffText = '';
          if (s.days_diff === 0) {
            dateDiffText = `<span class="text-emerald-700 font-bold">(Gleicher Tag)</span>`;
          } else if (s.days_diff === 1) {
            dateDiffText = `<span class="text-slate-500 font-medium">(1 Tag Abw.)</span>`;
          } else {
            dateDiffText = `<span class="text-slate-500 font-medium">(${s.days_diff} Tage Abw.)</span>`;
          }

          let amtDiffText = '';
          if (s.amount_diff === 0) {
            amtDiffText = `<span class="text-emerald-700 font-bold">(Exakter Betrag)</span>`;
          } else {
            amtDiffText = `<span class="text-slate-500 font-medium">(${formatCurrency(s.amount_diff)} Diff.)</span>`;
          }

          let actionBtn = '';
          if (s.is_current) {
            actionBtn = `
              <button type="button" onclick="unlinkAmortizationInstallment()" class="px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg transition-colors flex items-center gap-1.5 shadow-2xs">
                <i data-lucide="unlink" class="w-3.5 h-3.5"></i>
                <span>Trennen</span>
              </button>
            `;
          } else {
            actionBtn = `
              <button type="button" onclick="linkTransactionToInstallment(${planId}, ${instId}, ${s.transaction_id})" class="px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-lg transition-all shadow-xs hover:shadow flex items-center gap-1.5 whitespace-nowrap">
                <i data-lucide="link" class="w-3.5 h-3.5"></i>
                <span>1-Klick Verknüpfen</span>
              </button>
            `;
          }

          const reasonsHtml = (s.reasons && s.reasons.length > 0)
            ? `<div class="flex flex-wrap gap-1 mt-1.5">
                 ${s.reasons.map(r => `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 border border-slate-200/80">${escapeHtml(r)}</span>`).join('')}
               </div>`
            : '';

          const cardHighlight = s.is_current
            ? 'border-emerald-300 bg-emerald-50/40 ring-1 ring-emerald-200'
            : (s.score >= 80 ? 'border-blue-200 bg-blue-50/20' : 'border-slate-200 bg-white');

          const amtClass = s.amount < 0 ? 'text-slate-900 font-bold' : 'text-emerald-600 font-bold';

          return `
            <div class="p-3 rounded-xl border ${cardHighlight} transition-all hover:border-blue-300 text-xs shadow-2xs">
              <div class="flex items-start justify-between gap-3">
                <div class="space-y-1 min-w-0">
                  <div class="flex items-center flex-wrap gap-1.5">
                    ${scoreBadge}
                    ${s.is_current ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500 text-white flex items-center gap-1"><i data-lucide=\"check\" class=\"w-3 h-3\"></i> Aktuell verknüpft</span>' : ''}
                  </div>
                  <div class="pt-0.5">
                    <span class="font-bold text-slate-900 text-sm">${escapeHtml(s.payee || s.purpose || 'Buchung #' + s.transaction_id)}</span>
                  </div>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                    <span class="flex items-center gap-1">
                      <i data-lucide="calendar" class="w-3.5 h-3.5 text-slate-400"></i>
                      <span>Datum: <strong>${formatDateDE(s.date)}</strong></span>
                      ${dateDiffText}
                    </span>
                    <span class="flex items-center gap-1">
                      <i data-lucide="euro" class="w-3.5 h-3.5 text-slate-400"></i>
                      <span class="${amtClass}"><strong>${formatCurrency(s.amount)}</strong></span>
                      ${amtDiffText}
                    </span>
                    <span class="text-slate-500">• ${escapeHtml(s.account_name)}</span>
                  </div>
                  ${s.purpose ? `<div class="text-[11px] text-slate-500 truncate" title="${escapeHtml(s.purpose)}">${escapeHtml(s.purpose)}</div>` : ''}
                  ${reasonsHtml}
                </div>
                <div class="shrink-0 pt-0.5">
                  ${actionBtn}
                </div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    renderAmortizationTxLinkList();
    refreshIcons();
  } catch (err) {
    console.error('Fehler beim Laden der Buchungen/Vorschläge:', err);
    if (suggestionsListEl) {
      suggestionsListEl.innerHTML = `<div class="text-center py-4 text-rose-500 text-xs">Fehler beim Laden der Vorschläge: ${escapeHtml(err.message || String(err))}</div>`;
    }
  }
}

function renderAmortizationTxLinkList() {
  const container = document.getElementById('amort-link-tx-list');
  if (!container) return;

  const query = (document.getElementById('amort-link-search')?.value || '').toLowerCase().trim();

  let filtered = linkTxCache;
  if (query) {
    filtered = linkTxCache.filter(t =>
      (t.payee || '').toLowerCase().includes(query) ||
      (t.purpose || '').toLowerCase().includes(query) ||
      (t.date || '').includes(query) ||
      Math.abs(t.amount).toString().includes(query)
    );
  }

  if (filtered.length === 0) {
    container.innerHTML = '<div class="text-center py-6 text-slate-400 text-xs">Keine Buchungen gefunden.</div>';
    return;
  }

  const planId = parseInt(document.getElementById('amort-link-plan-id').value);
  const instId = parseInt(document.getElementById('amort-link-inst-id').value);

  container.innerHTML = filtered.map(t => {
    const amtClass = t.amount < 0 ? 'text-slate-900 font-bold' : 'text-emerald-600 font-bold';
    return `
      <div onclick="linkTransactionToInstallment(${planId}, ${instId}, ${t.id})" class="p-3 bg-slate-50 hover:bg-blue-50/60 border border-slate-200 hover:border-blue-300 rounded-xl cursor-pointer flex items-center justify-between gap-3 transition-colors">
        <div class="min-w-0">
          <div class="font-semibold text-slate-900 text-xs truncate">${escapeHtml(t.payee || t.purpose || 'Buchung')}</div>
          <div class="text-[11px] text-slate-500 mt-0.5 truncate">${formatDateDE(t.date)} • ${escapeHtml(t.account_name || 'Konto')} ${t.purpose ? '• ' + escapeHtml(t.purpose) : ''}</div>
        </div>
        <div class="text-right flex-shrink-0">
          <div class="${amtClass} text-xs font-bold">${formatCurrency(t.amount)}</div>
          <span class="text-[10px] text-blue-600 font-semibold hover:underline">Verknüpfen →</span>
        </div>
      </div>
    `;
  }).join('');
}

async function linkTransactionToInstallment(planId, instId, txId) {
  try {
    const res = await fetch(`/api/amortization-plans/${planId}/installments/${instId}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: txId })
    });

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || 'Fehler beim Verknüpfen');
      return;
    }

    closeModal('modal-amortization-link-tx');
    await openAmortizationDetailModal(planId);
    await loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    console.error('Fehler beim Verknüpfen:', err);
    alert('Fehler beim Verknüpfen');
  }
}

async function unlinkAmortizationInstallment() {
  const planId = parseInt(document.getElementById('amort-link-plan-id').value);
  const instId = parseInt(document.getElementById('amort-link-inst-id').value);
  closeModal('modal-amortization-link-tx');
  await unlinkAmortizationInstallmentFromDetail(planId, instId);
}

// ============================================================================
// LINK AMORTIZATION PLAN FROM TRANSACTION VIEW
// ============================================================================

async function openLinkTxToAmortizationModal(txId) {
  const txIdEl = document.getElementById('tx-link-amort-tx-id');
  if (txIdEl) txIdEl.value = txId;

  const suggestionsListEl = document.getElementById('tx-link-amort-suggestions-list');
  const suggestionsCountEl = document.getElementById('tx-link-amort-suggestions-count');
  const manualDetailsEl = document.getElementById('tx-link-amort-manual-details');
  const txInfoEl = document.getElementById('tx-link-amort-tx-info');

  if (suggestionsCountEl) suggestionsCountEl.innerHTML = '';
  if (manualDetailsEl) manualDetailsEl.open = false;
  if (txInfoEl) {
    txInfoEl.innerHTML = `
      <div class="flex items-center gap-2 text-slate-500 py-2">
        <div class="inline-block animate-spin rounded-full h-4 w-4 border-2 border-blue-600 border-t-transparent"></div>
        <span>Lade Buchungsdetails...</span>
      </div>
    `;
  }
  if (suggestionsListEl) {
    suggestionsListEl.innerHTML = `
      <div class="p-6 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-2">
        <div class="inline-block animate-spin rounded-full h-5 w-5 border-2 border-blue-600 border-t-transparent"></div>
        <span class="font-medium text-slate-600">Suche passende Tilgungsraten über alle Pläne...</span>
      </div>
    `;
  }

  openModal('modal-tx-link-amortization');
  refreshIcons();

  try {
    const [txRes, suggsRes, plansRes] = await Promise.all([
      fetch(`/api/transactions/${txId}`).then(r => r.json()),
      fetch(`/api/transactions/${txId}/amortization-suggestions?t=${Date.now()}`, { cache: 'no-cache' }).then(r => r.json()).catch(() => []),
      fetch('/api/amortization-plans').then(r => r.json()).catch(() => [])
    ]);

    if (!txRes || txRes.error) {
      alert(txRes?.error || 'Buchung konnte nicht geladen werden');
      closeModal('modal-tx-link-amortization');
      return;
    }

    const tx = txRes;
    const suggestions = Array.isArray(suggsRes) ? suggsRes : [];
    state.amortizationPlans = Array.isArray(plansRes) ? plansRes : [];

    if (txInfoEl) {
      const isIncome = tx.amount > 0;
      const amtClass = isIncome ? 'text-emerald-600' : 'text-slate-900';
      txInfoEl.innerHTML = `
        <div class="flex items-center justify-between">
          <span class="font-bold text-slate-900 text-sm">${escapeHtml(tx.payee || tx.purpose || 'Buchung #' + tx.id)}</span>
          <span class="font-extrabold text-sm ${amtClass}">${formatCurrency(tx.amount)}</span>
        </div>
        <div class="text-slate-500 text-[11px] flex flex-wrap items-center gap-2 mt-0.5">
          <span>${formatDateDE(tx.date)}</span>
          <span>•</span>
          <span>${escapeHtml(tx.account_name || 'Konto')}</span>
          ${tx.purpose ? `<span>• ${escapeHtml(tx.purpose)}</span>` : ''}
        </div>
        ${tx.amortization_plan_name ? `
          <div class="mt-2 pt-2 border-t border-slate-200 text-blue-700 font-semibold flex items-center justify-between">
            <span class="flex items-center gap-1.5">
              <i data-lucide="calculator" class="w-3.5 h-3.5 text-blue-600"></i>
              <span>Aktuell verknüpft: <strong>${escapeHtml(tx.amortization_plan_name)}</strong> — Rate #${tx.amortization_installment_number}</span>
            </span>
            <button type="button" onclick="unlinkTxFromAmortization()" class="text-rose-600 hover:text-rose-700 hover:underline text-[11px] font-bold flex items-center gap-1">
              <i data-lucide="unlink" class="w-3 h-3"></i>
              <span>Trennen</span>
            </button>
          </div>
        ` : ''}
      `;
    }

    // Render suggestions
    if (suggestionsListEl) {
      if (suggestions.length === 0) {
        if (suggestionsCountEl) {
          suggestionsCountEl.innerHTML = `<span class="text-slate-400">0 Vorschläge</span>`;
        }
        suggestionsListEl.innerHTML = `
          <div class="p-4 text-center bg-slate-50 border border-dashed border-slate-200 rounded-xl text-slate-500 text-xs">
            <i data-lucide="sparkles" class="w-5 h-5 mx-auto mb-1.5 text-slate-300"></i>
            <p class="font-bold text-slate-700">Keine automatischen Vorschläge gefunden</p>
            <p class="text-[11px] text-slate-500 mt-0.5">Es wurden keine Raten mit passendem Betrag oder Zeitraum gefunden. Bitte wähle manuell aus.</p>
          </div>
        `;
        // Automatically open the manual selection details when no smart suggestions were found
        if (manualDetailsEl) manualDetailsEl.open = true;
      } else {
        if (suggestionsCountEl) {
          suggestionsCountEl.innerHTML = `<span class="font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">${suggestions.length} ${suggestions.length === 1 ? 'Vorschlag' : 'Vorschläge'}</span>`;
        }
        if (manualDetailsEl) manualDetailsEl.open = false;

        suggestionsListEl.innerHTML = suggestions.map(s => {
          let scoreBadge = '';
          if (s.score >= 80) {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-2xs">
                <i data-lucide="check-circle" class="w-3 h-3 text-emerald-600"></i>
                <span>${s.score}% Match</span>
              </span>
            `;
          } else if (s.score >= 60) {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                <i data-lucide="sparkles" class="w-3 h-3 text-blue-600"></i>
                <span>${s.score}% Match</span>
              </span>
            `;
          } else {
            scoreBadge = `
              <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-700 border border-slate-200">
                <span>${s.score}% Match</span>
              </span>
            `;
          }

          let statusPill = '';
          if (s.is_current) {
            statusPill = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500 text-white flex items-center gap-1"><i data-lucide="check" class="w-3 h-3"></i> Aktuell verknüpft</span>`;
          } else if (s.is_linked_to_other) {
            statusPill = `<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-100 text-amber-800">Bereits verknüpft (#${s.transaction_id})</span>`;
          } else if (s.status === 'paid') {
            statusPill = `<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600">Bezahlt</span>`;
          } else {
            statusPill = `<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">Offen</span>`;
          }

          let dateDiffText = '';
          if (s.days_diff === 0) {
            dateDiffText = `<span class="text-emerald-700 font-bold">(Gleicher Tag)</span>`;
          } else if (s.days_diff === 1) {
            dateDiffText = `<span class="text-slate-500 font-medium">(1 Tag Abw.)</span>`;
          } else {
            dateDiffText = `<span class="text-slate-500 font-medium">(${s.days_diff} Tage Abw.)</span>`;
          }

          let amtDiffText = '';
          if (s.amount_diff === 0) {
            amtDiffText = `<span class="text-emerald-700 font-bold">(Exakter Betrag)</span>`;
          } else {
            amtDiffText = `<span class="text-slate-500 font-medium">(${formatCurrency(s.amount_diff)} Diff.)</span>`;
          }

          let actionBtn = '';
          if (s.is_current) {
            actionBtn = `
              <button type="button" onclick="unlinkTxFromAmortization()" class="px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg transition-colors flex items-center gap-1.5 shadow-2xs">
                <i data-lucide="unlink" class="w-3.5 h-3.5"></i>
                <span>Trennen</span>
              </button>
            `;
          } else {
            actionBtn = `
              <button type="button" onclick="linkTxToAmortizationInstallment(${s.plan_id}, ${s.installment_id}, ${txId})" class="px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 active:bg-blue-800 rounded-lg transition-all shadow-xs hover:shadow flex items-center gap-1.5 whitespace-nowrap">
                <i data-lucide="link" class="w-3.5 h-3.5"></i>
                <span>1-Klick Verknüpfen</span>
              </button>
            `;
          }

          const reasonsHtml = (s.reasons && s.reasons.length > 0)
            ? `<div class="flex flex-wrap gap-1 mt-1.5">
                 ${s.reasons.map(r => `<span class="inline-block px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 border border-slate-200/80">${escapeHtml(r)}</span>`).join('')}
               </div>`
            : '';

          const cardHighlight = s.is_current
            ? 'border-emerald-300 bg-emerald-50/40 ring-1 ring-emerald-200'
            : (s.score >= 80 ? 'border-blue-200 bg-blue-50/20' : 'border-slate-200 bg-white');

          return `
            <div class="p-3 rounded-xl border ${cardHighlight} transition-all hover:border-blue-300 text-xs shadow-2xs">
              <div class="flex items-start justify-between gap-3">
                <div class="space-y-1 min-w-0">
                  <div class="flex items-center flex-wrap gap-1.5">
                    ${scoreBadge}
                    ${statusPill}
                  </div>
                  <div class="pt-0.5">
                    <span class="font-bold text-slate-900 text-sm">${escapeHtml(s.plan_name)}</span>
                    <span class="text-slate-600 font-semibold ml-1.5">Rate #${s.installment_number}${s.total_installments ? ` von ${s.total_installments}` : ''}</span>
                  </div>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                    <span class="flex items-center gap-1">
                      <i data-lucide="calendar" class="w-3.5 h-3.5 text-slate-400"></i>
                      <span>Fällig: <strong>${formatDateDE(s.due_date)}</strong></span>
                      ${dateDiffText}
                    </span>
                    <span class="flex items-center gap-1">
                      <i data-lucide="euro" class="w-3.5 h-3.5 text-slate-400"></i>
                      <span>Rate: <strong>${formatCurrency(s.amount)}</strong></span>
                      ${amtDiffText}
                    </span>
                  </div>
                  <div class="text-[10px] text-slate-400">
                    Tilgung: ${formatCurrency(s.principal_amount)} • Zinsen: ${formatCurrency(s.interest_amount)}
                  </div>
                  ${reasonsHtml}
                </div>
                <div class="shrink-0 pt-0.5">
                  ${actionBtn}
                </div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // Populate manual plan selector options
    const planSelect = document.getElementById('tx-link-amort-plan-select');
    if (planSelect) {
      if (!state.amortizationPlans || state.amortizationPlans.length === 0) {
        planSelect.innerHTML = '<option value="">Keine Tilgungspläne vorhanden</option>';
      } else {
        let defaultPlanId = tx.amortization_plan_id;
        if (!defaultPlanId && suggestions.length > 0) {
          defaultPlanId = suggestions[0].plan_id;
        }
        planSelect.innerHTML = state.amortizationPlans.map(p => `
          <option value="${p.id}" ${defaultPlanId === p.id ? 'selected' : ''}>
            ${escapeHtml(p.name)} (${p.remaining_installments ?? '?'} Raten offen)
          </option>
        `).join('');
      }
    }

    const unlinkContainer = document.getElementById('tx-link-amort-unlink-container');
    if (unlinkContainer) {
      unlinkContainer.style.display = tx.amortization_plan_id ? 'block' : 'none';
    }

    await onTxLinkAmortPlanChange();
    refreshIcons();
  } catch (err) {
    console.error('Fehler beim Öffnen des Verknüpfungsmodals:', err);
  }
}

async function onTxLinkAmortPlanChange() {
  const planSelect = document.getElementById('tx-link-amort-plan-select');
  const container = document.getElementById('tx-link-amort-installments-list');
  const txIdInput = document.getElementById('tx-link-amort-tx-id');
  const txId = txIdInput && txIdInput.value ? parseInt(txIdInput.value) : null;

  if (!planSelect || !container || !planSelect.value) {
    if (container) container.innerHTML = '<div class="p-4 text-center text-slate-400 text-xs">Bitte wähle einen Tilgungsplan aus.</div>';
    return;
  }

  const planId = parseInt(planSelect.value);

  try {
    const plan = await fetch(`/api/amortization-plans/${planId}`).then(r => r.json());
    if (!plan || !plan.installments || plan.installments.length === 0) {
      container.innerHTML = '<div class="p-4 text-center text-slate-400 text-xs">Keine Raten in diesem Plan vorhanden.</div>';
      return;
    }

    container.innerHTML = plan.installments.map(inst => {
      const isLinkedToCurrent = (inst.transaction_id === txId);
      const isPaid = inst.status === 'paid' && !isLinkedToCurrent;

      let statusBadge = '';
      if (isLinkedToCurrent) {
        statusBadge = `<span class="badge bg-emerald-100 text-emerald-800 text-[10px] font-bold">Aktuell verknüpft</span>`;
      } else if (isPaid) {
        statusBadge = `<span class="badge bg-slate-100 text-slate-600 text-[10px]">Bezahlt${inst.transaction_id ? ' (# ' + inst.transaction_id + ')' : ''}</span>`;
      } else {
        statusBadge = `<span class="badge bg-amber-100 text-amber-800 text-[10px]">Offen</span>`;
      }

      let btnAction = '';
      if (isLinkedToCurrent) {
        btnAction = `
          <button onclick="unlinkTxFromAmortization()" class="px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg transition-colors flex items-center gap-1">
            <i data-lucide="unlink" class="w-3 h-3"></i>
            <span>Trennen</span>
          </button>
        `;
      } else {
        btnAction = `
          <button onclick="linkTxToAmortizationInstallment(${plan.id}, ${inst.id}, ${txId})" class="px-2.5 py-1 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-1 shadow-xs">
            <i data-lucide="link" class="w-3 h-3"></i>
            <span>Verknüpfen</span>
          </button>
        `;
      }

      return `
        <div class="p-2.5 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-3 text-xs ${isLinkedToCurrent ? 'border-emerald-300 bg-emerald-50/30' : ''}">
          <div>
            <div class="font-bold text-slate-900 flex items-center gap-2">
              <span>Rate #${inst.installment_number}</span>
              ${statusBadge}
            </div>
            <div class="text-[11px] text-slate-500 mt-0.5">
              Fällig am ${formatDateDE(inst.due_date)} • ${formatCurrency(inst.amount)} (Tilgung: ${formatCurrency(inst.principal_amount)})
            </div>
          </div>
          <div>${btnAction}</div>
        </div>
      `;
    }).join('');

    refreshIcons();
  } catch (err) {
    console.error('Fehler beim Laden der Raten:', err);
    container.innerHTML = '<div class="p-4 text-center text-rose-500 text-xs">Fehler beim Laden der Raten.</div>';
  }
}

async function linkTxToAmortizationInstallment(planId, instId, txId) {
  try {
    const res = await fetch(`/api/amortization-plans/${planId}/installments/${instId}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transaction_id: txId })
    });

    if (!res.ok) {
      const err = await res.json();
      alert(err.error || 'Fehler beim Verknüpfen');
      return;
    }

    closeModal('modal-tx-link-amortization');
    if (state.currentView === 'transactions') loadTransactions();
    if (state.currentView === 'amortization') loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
    if (state.currentAmortizationPlan) {
      openAmortizationDetailModal(state.currentAmortizationPlan.id);
    }
  } catch (err) {
    console.error('Fehler beim Verknüpfen:', err);
    alert('Fehler beim Verknüpfen');
  }
}

async function unlinkTxFromAmortization() {
  const txIdInput = document.getElementById('tx-link-amort-tx-id');
  const txId = txIdInput && txIdInput.value ? parseInt(txIdInput.value) : null;
  if (!txId) return;

  try {
    const tx = await fetch(`/api/transactions/${txId}`).then(r => r.json());
    if (tx && tx.amortization_plan_id && tx.amortization_installment_id) {
      const res = await fetch(`/api/amortization-plans/${tx.amortization_plan_id}/installments/${tx.amortization_installment_id}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction_id: null })
      });

      if (!res.ok) {
        alert('Fehler beim Aufheben der Verknüpfung');
        return;
      }
    }

    closeModal('modal-tx-link-amortization');
    if (state.currentView === 'transactions') loadTransactions();
    if (state.currentView === 'amortization') loadAmortizationPlans();
    if (state.currentView === 'dashboard') loadDashboard();
    if (state.currentAmortizationPlan) {
      openAmortizationDetailModal(state.currentAmortizationPlan.id);
    }
  } catch (err) {
    console.error('Fehler beim Aufheben der Verknüpfung:', err);
  }
}

async function populateAmortizationInstallmentSelect(selectedInstallmentId = null) {
  const selectEl = document.getElementById('tx-input-amortization-installment');
  if (!selectEl) return;

  try {
    const plans = await fetch('/api/amortization-plans').then(r => r.json());
    if (!plans || plans.length === 0) {
      selectEl.innerHTML = '<option value="">Keine Tilgungspläne vorhanden</option>';
      return;
    }

    const optionsHtml = ['<option value="">Keine Verknüpfung mit Tilgungsplan</option>'];

    for (const p of plans) {
      try {
        const pDetails = await fetch(`/api/amortization-plans/${p.id}`).then(r => r.json());
        if (pDetails && pDetails.installments) {
          pDetails.installments.forEach(inst => {
            const isSelected = selectedInstallmentId && inst.id === selectedInstallmentId;
            const isPaid = inst.status === 'paid' && !isSelected;
            optionsHtml.push(`
              <option value="${inst.id}" ${isSelected ? 'selected' : ''} ${isPaid ? 'disabled' : ''}>
                ${escapeHtml(p.name)} — Rate #${inst.installment_number} (${formatCurrency(inst.amount)} am ${formatDateDE(inst.due_date)}) ${isPaid ? '[Bezahlt]' : ''}
              </option>
            `);
          });
        }
      } catch (err) {
        console.error('Fehler beim Laden von Plan Details:', err);
      }
    }

    selectEl.innerHTML = optionsHtml.join('');
  } catch (err) {
    console.error('Fehler beim Befüllen des Tilgungsratenselects:', err);
  }
}

// ============================================================================
// TILGUNGSPLÄNE PDF EXPORT
// ============================================================================

function openAmortizationExportModal(selectedPlanId = null) {
  const planSelect = document.getElementById('amort-export-plan-select');
  if (planSelect) {
    const plans = state.amortizationPlans || [];
    let options = '<option value="all">Alle Tilgungspläne (Gesamtübersicht)</option>';
    plans.forEach(p => {
      const isSel = (selectedPlanId && String(p.id) === String(selectedPlanId));
      options += `<option value="${p.id}" ${isSel ? 'selected' : ''}>${escapeHtml(p.name)} (${formatCurrency(p.total_amount)})</option>`;
    });
    planSelect.innerHTML = options;
    if (selectedPlanId) {
      planSelect.value = String(selectedPlanId);
    }
  }

  // Set default preset to current_year
  const presetSelect = document.getElementById('amort-export-preset-select');
  if (presetSelect) {
    presetSelect.value = 'current_year';
  }
  onAmortExportPresetChange();

  openModal('modal-amortization-export');
  if (window.lucide) lucide.createIcons();
}

function onAmortExportPresetChange() {
  const preset = document.getElementById('amort-export-preset-select')?.value || 'current_year';
  const startInput = document.getElementById('amort-export-start');
  const endInput = document.getElementById('amort-export-end');
  if (!startInput || !endInput) return;

  const now = new Date();
  const currentYear = now.getFullYear();

  if (preset === 'current_year') {
    startInput.value = `${currentYear}-01-01`;
    endInput.value = `${currentYear}-12-31`;
  } else if (preset === 'previous_year') {
    startInput.value = `${currentYear - 1}-01-01`;
    endInput.value = `${currentYear - 1}-12-31`;
  } else if (preset === 'all') {
    startInput.value = '';
    endInput.value = '';
  }
}

async function generateAmortizationPDF() {
  const planSelectVal = document.getElementById('amort-export-plan-select')?.value || 'all';
  const startDate = document.getElementById('amort-export-start')?.value || '';
  const endDate = document.getElementById('amort-export-end')?.value || '';

  const jsPDFClass = (window.jspdf && window.jspdf.jsPDF) ? window.jspdf.jsPDF : window.jsPDF;
  if (!jsPDFClass) {
    alert('Die PDF-Bibliothek konnte nicht geladen werden.');
    return;
  }

  // Fetch full details of target plan(s)
  let plansToExport = [];
  try {
    if (planSelectVal === 'all') {
      const listRes = await fetch('/api/amortization-plans').then(r => r.json());
      const plans = Array.isArray(listRes) ? listRes : [];
      if (plans.length === 0) {
        alert('Keine Tilgungspläne vorhanden.');
        return;
      }
      // Fetch full details for each plan in parallel
      plansToExport = await Promise.all(
        plans.map(p => fetch(`/api/amortization-plans/${p.id}`).then(r => r.json()).catch(() => null))
      );
      plansToExport = plansToExport.filter(Boolean);
    } else {
      const singlePlan = await fetch(`/api/amortization-plans/${planSelectVal}`).then(r => r.json());
      if (!singlePlan || singlePlan.error) {
        alert('Der ausgewählte Tilgungsplan konnte nicht geladen werden.');
        return;
      }
      plansToExport = [singlePlan];
    }
  } catch (err) {
    console.error('Fehler beim Laden der Tilgungsplandaten für PDF:', err);
    alert('Fehler beim Laden der Tilgungsplandaten.');
    return;
  }

  if (plansToExport.length === 0) {
    alert('Keine Tilgungsplandaten zum Exportieren gefunden.');
    return;
  }

  // Filter installments by date range
  const isAllPeriod = !startDate && !endDate;
  let periodLabel = 'Gesamte Kreditlaufzeit';
  if (startDate && endDate) {
    periodLabel = `${formatDateDE(startDate)} bis ${formatDateDE(endDate)}`;
  } else if (startDate) {
    periodLabel = `Ab ${formatDateDE(startDate)}`;
  } else if (endDate) {
    periodLabel = `Bis ${formatDateDE(endDate)}`;
  }

  // Process data for export
  let totalPeriodPrincipal = 0;
  let totalPeriodInterest = 0;
  let totalPeriodInstallments = 0;
  let totalRemainingBalance = 0;

  const processedPlans = plansToExport.map(plan => {
    const allInst = plan.installments || [];
    // Sort installments by number
    allInst.sort((a, b) => (a.installment_number || 0) - (b.installment_number || 0));

    // Remaining balance at end of selected period:
    // If period filter is set, the remaining balance after the last installment up to endDate.
    // If no installments up to endDate, it's the original loan amount.
    // If beyond last installment, it's the final remaining balance (e.g. 0).
    let periodEndBalance = null;
    let upToCutoffInst = allInst;
    if (endDate) {
      upToCutoffInst = allInst.filter(i => (i.due_date || '') <= endDate);
    }

    if (upToCutoffInst.length > 0) {
      // Balance after latest installment in cutoff
      const lastCutoff = upToCutoffInst[upToCutoffInst.length - 1];
      periodEndBalance = typeof lastCutoff.remaining_balance === 'number' 
        ? lastCutoff.remaining_balance 
        : parseFloat(lastCutoff.remaining_balance || 0);
    } else {
      // Prior to first installment, remaining balance is original total amount
      periodEndBalance = parseFloat(plan.total_amount || 0);
    }

    // Filter installments falling strictly within [startDate, endDate]
    const filteredInst = allInst.filter(inst => {
      const d = inst.due_date || '';
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    });

    const sumPrincipal = filteredInst.reduce((sum, i) => sum + (parseFloat(i.principal_amount) || 0), 0);
    const sumInterest = filteredInst.reduce((sum, i) => sum + (parseFloat(i.interest_amount) || 0), 0);
    const sumTotal = filteredInst.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0);

    totalPeriodPrincipal += sumPrincipal;
    totalPeriodInterest += sumInterest;
    totalPeriodInstallments += sumTotal;
    totalRemainingBalance += (periodEndBalance || 0);

    return {
      plan,
      installments: filteredInst,
      sumPrincipal,
      sumInterest,
      sumTotal,
      periodEndBalance,
      allInstCount: allInst.length
    };
  });

  // Create PDF Document
  const doc = new jsPDFClass({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4'
  });

  const primaryBlue = [37, 99, 235];   // blue-600
  const darkSlate = [15, 23, 42];      // slate-900
  const slate600 = [71, 85, 105];     // slate-600
  const mutedSlate = [100, 116, 139];  // slate-500
  const greenPaid = [22, 101, 52];     // emerald-800
  const borderGray = [226, 232, 240];  // slate-200

  // 1. Header Title & App Name
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(primaryBlue[0], primaryBlue[1], primaryBlue[2]);
  const mainTitle = plansToExport.length === 1 
    ? `Tilgungsübersicht: ${plansToExport[0].name}` 
    : 'Tilgungspläne & Ratenkredite Übersicht';
  doc.text(mainTitle, 14, 18);

  // Subtitle / Period & Creation metadata
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(darkSlate[0], darkSlate[1], darkSlate[2]);
  doc.text(`Auswertungszeitraum: ${periodLabel}`, 14, 25);

  const nowStr = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text(`Erstellt am: ${nowStr} Uhr | VauKash Finanzmanager`, 14, 30);

  // 2. Summary KPI Cards Banner
  // Draw 3 boxes side by side: [Tilgungsanteil], [Zinsaufwand], [Verbleibende Tilgungssumme (Restschuld)]
  const boxY = 34;
  const boxW = 58;
  const boxH = 18;
  const gap = 4;

  // Box 1: Tilgung
  doc.setFillColor(239, 246, 255); // blue-50
  doc.setDrawColor(191, 219, 254); // blue-200
  doc.roundedRect(14, boxY, boxW, boxH, 2, 2, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text('GELEISTETE TILGUNG', 17, boxY + 5.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(primaryBlue[0], primaryBlue[1], primaryBlue[2]);
  doc.text(formatCurrency(totalPeriodPrincipal), 17, boxY + 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text('im ausgewählten Zeitraum', 17, boxY + 15.5);

  // Box 2: Zinsen
  const box2X = 14 + boxW + gap;
  doc.setFillColor(255, 251, 235); // amber-50
  doc.setDrawColor(253, 230, 138); // amber-200
  doc.roundedRect(box2X, boxY, boxW, boxH, 2, 2, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text('GEZAHLTE ZINSEN', box2X + 3, boxY + 5.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(180, 83, 9); // amber-700
  doc.text(formatCurrency(totalPeriodInterest), box2X + 3, boxY + 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text(`Gesamtraten: ${formatCurrency(totalPeriodInstallments)}`, box2X + 3, boxY + 15.5);

  // Box 3: Verbleibende Tilgungssumme
  const box3X = box2X + boxW + gap;
  doc.setFillColor(254, 242, 242); // rose-50
  doc.setDrawColor(254, 202, 202); // rose-200
  doc.roundedRect(box3X, boxY, boxW, boxH, 2, 2, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text('VERBLEIBENDE RESTSCHULD', box3X + 3, boxY + 5.5);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(190, 18, 60); // rose-700
  doc.text(formatCurrency(totalRemainingBalance), box3X + 3, boxY + 12);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
  doc.text(endDate ? `Stichtag: ${formatDateDE(endDate)}` : 'Stand: Aktuell / Laufzeitende', box3X + 3, boxY + 15.5);

  let currentY = boxY + boxH + 8;

  // 3. Overall Summary Table if multiple plans selected
  if (processedPlans.length > 1) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(darkSlate[0], darkSlate[1], darkSlate[2]);
    doc.text('Zusammenfassung aller Tilgungspläne', 14, currentY);

    const summaryRows = processedPlans.map(item => [
      item.plan.name,
      `${item.plan.interest_rate > 0 ? item.plan.interest_rate + ' %' : '0,0 %'}`,
      `${item.installments.length} von ${item.allInstCount}`,
      formatCurrency(item.sumPrincipal),
      formatCurrency(item.sumInterest),
      formatCurrency(item.sumTotal),
      formatCurrency(item.periodEndBalance)
    ]);

    doc.autoTable({
      startY: currentY + 3,
      head: [
        [
          { content: 'Tilgungsplan', styles: { halign: 'left' } },
          { content: 'Zinssatz', styles: { halign: 'center' } },
          { content: 'Raten', styles: { halign: 'center' } },
          { content: 'Tilgung', styles: { halign: 'right' } },
          { content: 'Zinsen', styles: { halign: 'right' } },
          { content: 'Gesamtrate', styles: { halign: 'right' } },
          { content: 'Verbl. Restschuld', styles: { halign: 'right' } }
        ]
      ],
      body: summaryRows,
      foot: [
        [
          { content: 'Gesamt:', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(totalPeriodPrincipal), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(totalPeriodInterest), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(totalPeriodInstallments), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(totalRemainingBalance), styles: { fontStyle: 'bold', halign: 'right' } }
        ]
      ],
      theme: 'grid',
      headStyles: {
        fillColor: primaryBlue,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8.5
      },
      footStyles: {
        fillColor: [239, 246, 255], // blue-50
        textColor: primaryBlue,
        fontStyle: 'bold',
        fontSize: 8.5
      },
      styles: {
        font: 'helvetica',
        fontSize: 8,
        cellPadding: 2.5
      },
      columnStyles: {
        0: { cellWidth: 50, halign: 'left' },
        1: { cellWidth: 16, halign: 'center' },
        2: { cellWidth: 20, halign: 'center' },
        3: { cellWidth: 24, halign: 'right' },
        4: { cellWidth: 22, halign: 'right' },
        5: { cellWidth: 25, halign: 'right' },
        6: { cellWidth: 25, halign: 'right' }
      }
    });

    currentY = doc.lastAutoTable.finalY + 10;
  }

  // 4. Detail Table for each Plan
  processedPlans.forEach((item, pIndex) => {
    // If not first plan or if table would be too close to page end, start on new page or check space
    if (currentY > doc.internal.pageSize.height - 45) {
      doc.addPage();
      currentY = 18;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(darkSlate[0], darkSlate[1], darkSlate[2]);
    const planHeader = `${item.plan.name} — Ursprünglicher Betrag: ${formatCurrency(item.plan.total_amount)} (${item.plan.interest_rate > 0 ? item.plan.interest_rate + ' % p.a.' : '0 % Finanzierung'})`;
    doc.text(planHeader, 14, currentY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
    const planSub = `Im Zeitraum: ${item.installments.length} Raten | Tilgung: ${formatCurrency(item.sumPrincipal)} | Zinsen: ${formatCurrency(item.sumInterest)} | Verbleibende Restschuld: ${formatCurrency(item.periodEndBalance)}`;
    doc.text(planSub, 14, currentY + 4.5);

    if (item.installments.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.5);
      doc.setTextColor(mutedSlate[0], mutedSlate[1], mutedSlate[2]);
      doc.text('Keine Fälligkeiten im gewählten Zeitraum vorhanden.', 14, currentY + 11);
      currentY += 16;
      return;
    }

    const instRows = item.installments.map(inst => {
      const isPaid = (inst.status === 'paid');
      const statusLabel = isPaid ? 'Bezahlt' : 'Offen';
      return [
        `#${inst.installment_number}`,
        formatDateDE(inst.due_date),
        formatCurrency(inst.amount),
        formatCurrency(inst.principal_amount),
        formatCurrency(inst.interest_amount),
        formatCurrency(inst.remaining_balance),
        statusLabel
      ];
    });

    doc.autoTable({
      startY: currentY + 6.5,
      showFoot: 'lastPage',
      head: [
        [
          { content: 'Rate', styles: { halign: 'center' } },
          { content: 'Fälligkeit', styles: { halign: 'center' } },
          { content: 'Gesamtrate', styles: { halign: 'right' } },
          { content: 'Tilgung', styles: { halign: 'right' } },
          { content: 'Zinsanteil', styles: { halign: 'right' } },
          { content: 'Restschuld', styles: { halign: 'right' } },
          { content: 'Status', styles: { halign: 'center' } }
        ]
      ],
      body: instRows,
      foot: [
        [
          { content: 'Summe Zeitraum:', colSpan: 2, styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(item.sumTotal), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(item.sumPrincipal), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(item.sumInterest), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: formatCurrency(item.periodEndBalance), styles: { fontStyle: 'bold', halign: 'right' } },
          { content: '', styles: { halign: 'center' } }
        ]
      ],
      theme: 'striped',
      headStyles: {
        fillColor: slate600,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8
      },
      footStyles: {
        fillColor: [241, 245, 249], // slate-100
        textColor: darkSlate,
        fontStyle: 'bold',
        fontSize: 8.5
      },
      styles: {
        font: 'helvetica',
        fontSize: 7.5,
        cellPadding: 2.2
      },
      columnStyles: {
        0: { cellWidth: 16, halign: 'center' },
        1: { cellWidth: 26, halign: 'center' },
        2: { cellWidth: 28, halign: 'right' },
        3: { cellWidth: 32, halign: 'right' },
        4: { cellWidth: 28, halign: 'right' },
        5: { cellWidth: 32, halign: 'right' },
        6: { cellWidth: 20, halign: 'center' }
      },
      didDrawPage: function(pageData) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(148, 163, 184);
        doc.text(
          `VauKash Tilgungsplan | ${periodLabel} | Seite ${pageData.pageNumber}`,
          doc.internal.pageSize.width / 2,
          doc.internal.pageSize.height - 8,
          { align: 'center' }
        );
      }
    });

    currentY = doc.lastAutoTable.finalY + 9;
  });

  // Filename formatting
  const sanitizedPlanName = (plansToExport.length === 1 
    ? plansToExport[0].name.toLowerCase().replace(/[^a-z0-9_-]/g, '_') 
    : 'alle_tilgungsplaene');
  const fileDate = new Date().toISOString().slice(0, 10);
  const filename = `tilgungsplan_${sanitizedPlanName}_${fileDate}.pdf`;

  doc.save(filename);
  closeModal('modal-amortization-export');
}

// ============================================================================
// SIDEBAR TOGGLE & COLLAPSE (DESKTOP & MOBILE DRAWER)
// ============================================================================
function initSidebar() {
  const isCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
  const sidebar = document.getElementById('app-sidebar');
  if (sidebar && isCollapsed) {
    sidebar.classList.add('sidebar-collapsed');
    updateSidebarToggleIcon(true);
  }
}

function toggleSidebarCollapse() {
  const sidebar = document.getElementById('app-sidebar');
  if (!sidebar) return;

  const isNowCollapsed = sidebar.classList.toggle('sidebar-collapsed');
  localStorage.setItem('sidebar_collapsed', isNowCollapsed ? 'true' : 'false');
  updateSidebarToggleIcon(isNowCollapsed);
  
  setTimeout(resizeAllDashboardCharts, 300);
}

function updateSidebarToggleIcon(isCollapsed) {
  const icon = document.getElementById('sidebar-toggle-icon');
  const btn = document.getElementById('btn-sidebar-toggle');
  if (icon) {
    icon.setAttribute('data-lucide', isCollapsed ? 'panel-left-open' : 'panel-left-close');
  }
  if (btn) {
    btn.title = isCollapsed ? 'Hauptmenü ausklappen' : 'Hauptmenü einklappen';
  }
  refreshIcons();
}

function toggleMobileSidebar(forceState) {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (!sidebar || !backdrop) return;

  const isHidden = sidebar.classList.contains('-translate-x-full');
  const shouldOpen = forceState !== undefined ? forceState : isHidden;

  if (shouldOpen) {
    sidebar.classList.remove('-translate-x-full');
    backdrop.classList.remove('hidden');
  } else {
    sidebar.classList.add('-translate-x-full');
    backdrop.classList.add('hidden');
  }
}

// ============================================================================
// DASHBOARD WIDGET LAYOUT, DRAG-AND-DROP & PERSISTENCE
// ============================================================================
const DEFAULT_WIDGET_LAYOUT = [
  { id: 'widget-kpis', size: 'widget-col-full' },
  { id: 'widget-forecast', size: 'widget-col-full' },
  { id: 'widget-monthly-trend', size: 'widget-col-2-3' },
  { id: 'widget-category-donut', size: 'widget-col-1-3' },
  { id: 'widget-month-course', size: 'widget-col-full' },
  { id: 'widget-net-worth-trend', size: 'widget-col-full' },
  { id: 'widget-label-bar', size: 'widget-col-1-3' },
  { id: 'widget-recent-transactions', size: 'widget-col-2-3' }
];

let isWidgetEditMode = false;

function loadSavedWidgetLayout() {
  try {
    const raw = localStorage.getItem('vaukash_widget_layout') || localStorage.getItem('finanzmanager_widget_layout');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('Fehler beim Laden des Widget-Layouts:', e);
  }
  return [...DEFAULT_WIDGET_LAYOUT];
}

function saveWidgetLayout(layout) {
  try {
    localStorage.setItem('vaukash_widget_layout', JSON.stringify(layout));
  } catch (e) {
    console.warn('Fehler beim Speichern des Widget-Layouts:', e);
  }
}

function applyWidgetLayout() {
  const container = document.getElementById('dashboard-widgets-container');
  if (!container) return;

  const layout = loadSavedWidgetLayout();
  
  const widgetMap = {};
  const existingWidgets = container.querySelectorAll('.dashboard-widget');
  existingWidgets.forEach(w => {
    const id = w.getAttribute('data-widget-id');
    if (id) widgetMap[id] = w;
  });

  layout.forEach(item => {
    const widgetEl = widgetMap[item.id];
    if (widgetEl) {
      widgetEl.classList.remove('widget-col-full', 'widget-col-2-3', 'widget-col-1-2', 'widget-col-1-3');
      widgetEl.classList.add(item.size || 'widget-col-full');
      const selectEl = widgetEl.querySelector('.widget-size-select');
      if (selectEl) selectEl.value = item.size || 'widget-col-full';
      container.appendChild(widgetEl);
    }
  });

  setupWidgetDragAndDrop();
}

let draggedDashboardWidget = null;

function setupWidgetDragAndDrop() {
  const widgets = document.querySelectorAll('.dashboard-widget');

  widgets.forEach(widget => {
    widget.setAttribute('draggable', isWidgetEditMode ? 'true' : 'false');

    if (widget.dataset.dragInitialized) return;
    widget.dataset.dragInitialized = 'true';

    widget.addEventListener('dragstart', (e) => {
      if (!isWidgetEditMode) {
        e.preventDefault();
        return false;
      }
      draggedDashboardWidget = widget;
      widget.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', widget.getAttribute('data-widget-id'));
    });

    widget.addEventListener('dragend', () => {
      if (draggedDashboardWidget) {
        draggedDashboardWidget.classList.remove('dragging');
        draggedDashboardWidget = null;
      }
      document.querySelectorAll('.dashboard-widget').forEach(w => w.classList.remove('drag-over'));
      saveCurrentWidgetLayoutFromDOM();
      resizeAllDashboardCharts();
    });

    widget.addEventListener('dragover', (e) => {
      if (!isWidgetEditMode) return;
      e.preventDefault();
      if (draggedDashboardWidget && draggedDashboardWidget !== widget) {
        widget.classList.add('drag-over');
      }
    });

    widget.addEventListener('dragleave', () => {
      widget.classList.remove('drag-over');
    });

    widget.addEventListener('drop', (e) => {
      if (!isWidgetEditMode) return;
      e.preventDefault();
      widget.classList.remove('drag-over');
      if (draggedDashboardWidget && draggedDashboardWidget !== widget) {
        const container = document.getElementById('dashboard-widgets-container');
        const children = Array.from(container.children);
        const draggedIdx = children.indexOf(draggedDashboardWidget);
        const targetIdx = children.indexOf(widget);

        if (draggedIdx < targetIdx) {
          container.insertBefore(draggedDashboardWidget, widget.nextSibling);
        } else {
          container.insertBefore(draggedDashboardWidget, widget);
        }
        saveCurrentWidgetLayoutFromDOM();
        resizeAllDashboardCharts();
      }
    });
  });
}

function saveCurrentWidgetLayoutFromDOM() {
  const container = document.getElementById('dashboard-widgets-container');
  if (!container) return;

  const newLayout = [];
  container.querySelectorAll('.dashboard-widget').forEach(w => {
    const id = w.getAttribute('data-widget-id');
    let size = 'widget-col-full';
    if (w.classList.contains('widget-col-2-3')) size = 'widget-col-2-3';
    else if (w.classList.contains('widget-col-1-2')) size = 'widget-col-1-2';
    else if (w.classList.contains('widget-col-1-3')) size = 'widget-col-1-3';
    else if (w.classList.contains('widget-col-full')) size = 'widget-col-full';

    if (id) {
      newLayout.push({ id, size });
    }
  });

  saveWidgetLayout(newLayout);
}

function changeWidgetSize(widgetId, newSize) {
  const widget = document.querySelector(`.dashboard-widget[data-widget-id="${widgetId}"]`);
  if (!widget) return;

  widget.classList.remove('widget-col-full', 'widget-col-2-3', 'widget-col-1-2', 'widget-col-1-3');
  widget.classList.add(newSize);

  saveCurrentWidgetLayoutFromDOM();
  resizeAllDashboardCharts();
}

function moveWidget(widgetId, direction) {
  const widget = document.querySelector(`.dashboard-widget[data-widget-id="${widgetId}"]`);
  if (!widget) return;
  const container = document.getElementById('dashboard-widgets-container');
  if (!container) return;

  if (direction === -1 && widget.previousElementSibling) {
    container.insertBefore(widget, widget.previousElementSibling);
  } else if (direction === 1 && widget.nextElementSibling) {
    container.insertBefore(widget.nextElementSibling, widget);
  }

  saveCurrentWidgetLayoutFromDOM();
  resizeAllDashboardCharts();
}

function resetDashboardLayout() {
  saveWidgetLayout(DEFAULT_WIDGET_LAYOUT);
  applyWidgetLayout();
  resizeAllDashboardCharts();
}

function onDashboardLayoutEditClick(e) {
  if (e) {
    e.stopPropagation();
  }
  toggleMobileSidebar(false);
  if (state.currentView !== 'dashboard') {
    switchView('dashboard');
    toggleWidgetEditMode(true);
  } else {
    toggleWidgetEditMode();
  }
}

function toggleWidgetEditMode(forceState) {
  if (typeof forceState === 'boolean') {
    isWidgetEditMode = forceState;
  } else {
    isWidgetEditMode = !isWidgetEditMode;
  }
  const container = document.getElementById('dashboard-widgets-container');
  const banner = document.getElementById('dashboard-layout-banner');
  const sidebarBtn = document.getElementById('btn-sidebar-dashboard-edit');
  
  if (isWidgetEditMode) {
    if (container) container.classList.add('widget-edit-mode');
    if (banner) banner.classList.remove('hidden');
    if (sidebarBtn) {
      sidebarBtn.classList.remove('text-slate-400', 'hover:bg-slate-700/60');
      sidebarBtn.classList.add('text-indigo-400', 'bg-slate-700/90', 'ring-1', 'ring-indigo-400/50');
      sidebarBtn.setAttribute('title', 'Layout-Modus beenden');
    }
    document.querySelectorAll('.dashboard-widget').forEach(w => {
      w.setAttribute('draggable', 'true');
    });
  } else {
    if (container) container.classList.remove('widget-edit-mode');
    if (banner) banner.classList.add('hidden');
    if (sidebarBtn) {
      sidebarBtn.classList.remove('text-indigo-400', 'bg-slate-700/90', 'ring-1', 'ring-indigo-400/50');
      sidebarBtn.classList.add('text-slate-400', 'hover:bg-slate-700/60');
      sidebarBtn.setAttribute('title', 'Dashboard-Layout anpassen');
    }
    document.querySelectorAll('.dashboard-widget').forEach(w => {
      w.setAttribute('draggable', 'false');
    });
  }

  refreshIcons();
}

function resizeAllDashboardCharts() {
  ['monthly', 'category', 'label', 'monthCourse', 'netWorthTrend', 'categoryCashflow'].forEach(key => {
    if (state.charts[key]) {
      try {
        state.charts[key].resize();
      } catch (e) {}
    }
  });
}

function debounce(fn, delay) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

// ============================================================================
// FinTS / HBCI Online-Banking & pushTAN Sync
// ============================================================================

let currentFinTSTaskId = null;
let finTSPollInterval = null;
let finTSConsecutiveErrors = 0;

function renderFinTSQuickAccounts() {
  const container = document.getElementById('fints-quick-accounts');
  if (!container) return;

  const fintsAccounts = (state.accounts || []).filter(a => a.fints_blz && a.fints_user_id);
  if (fintsAccounts.length === 0) {
    container.innerHTML = `
      <span class="text-blue-300 text-[11px]">
        Noch kein Konto für FinTS konfiguriert. Du kannst FinTS-Zugangsdaten unter <b>Konten & Labels</b> beim jeweiligen Konto hinterlegen.
      </span>
    `;
    return;
  }

  container.innerHTML = `
    <span class="text-blue-300 text-[11px] mr-1">Konfigurierte Konten:</span>
    ${fintsAccounts.map(a => `
      <button onclick="openFinTSSyncModal(${a.id})" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-800/80 hover:bg-blue-700/80 text-white font-medium text-xs transition-colors border border-blue-700/60">
        <i data-lucide="building-2" class="w-3.5 h-3.5 text-blue-300"></i>
        <span>${escapeHtml(a.name)}</span>
        <span class="text-[10px] text-blue-300 font-normal">(${a.fints_last_sync ? 'Zuletzt: ' + a.fints_last_sync.slice(0, 10) : 'Nie synchronisiert'})</span>
      </button>
    `).join('')}
  `;
  refreshIcons();
}

function openFinTSSyncModal(preferredAccountId = null) {
  const modal = document.getElementById('modal-fints-sync');
  if (!modal) return;

  finTSConsecutiveErrors = 0;

  // Reset steps
  document.getElementById('fints-sync-form').classList.remove('hidden');
  document.getElementById('fints-sync-progress').classList.add('hidden');
  document.getElementById('fints-challenge-box').classList.add('hidden');
  document.getElementById('fints-result-box').classList.add('hidden');
  document.getElementById('btn-start-sync').disabled = false;
  document.getElementById('btn-close-sync').classList.add('hidden');
  document.getElementById('btn-cancel-sync').classList.remove('hidden');

  const barEl = document.getElementById('fints-progress-bar');
  if (barEl) {
    barEl.style.width = '15%';
    barEl.className = 'bg-blue-600 h-2 rounded-full transition-all duration-300';
  }

  // Populate account select
  const accSelect = document.getElementById('fints-sync-account-select');
  const allAccounts = state.accounts || [];
  const fintsAccounts = allAccounts.filter(a => a.fints_blz && a.fints_user_id);
  const targetAccounts = fintsAccounts.length > 0 ? fintsAccounts : allAccounts;

  accSelect.innerHTML = targetAccounts.map(a => `
    <option value="${a.id}" ${preferredAccountId && a.id === preferredAccountId ? 'selected' : ''}>
      ${escapeHtml(a.name)} ${a.fints_blz ? '(BLZ ' + a.fints_blz + ')' : '(Noch nicht eingerichtet)'}
    </option>
  `).join('');

  onFinTSSyncAccountChange();
  openModal('modal-fints-sync');
}

function onFinTSSyncAccountChange() {
  const accId = parseInt(document.getElementById('fints-sync-account-select').value);
  const acc = (state.accounts || []).find(a => a.id === accId);
  const infoBox = document.getElementById('fints-account-info-box');
  const pinPromptBox = document.getElementById('fints-pin-prompt-box');
  const btnStart = document.getElementById('btn-start-sync');

  if (!acc) return;

  if (!acc.fints_blz || !acc.fints_user_id) {
    infoBox.innerHTML = `
      <div class="text-amber-800 flex items-start gap-1.5">
        <i data-lucide="alert-triangle" class="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5"></i>
        <div>
          <b>FinTS noch nicht eingerichtet</b><br>
          Bitte hinterlege zuerst BLZ, Server und Anmeldename in <b>Konten & Labels</b> -> Konto bearbeiten.
        </div>
      </div>
    `;
    btnStart.disabled = true;
    btnStart.classList.add('opacity-50', 'cursor-not-allowed');
    refreshIcons();
    return;
  }

  btnStart.disabled = false;
  btnStart.classList.remove('opacity-50', 'cursor-not-allowed');

  let details = `
    <div class="flex justify-between items-center">
      <span><b>Bank:</b> BLZ ${escapeHtml(acc.fints_blz)}</span>
      <span class="text-[11px] text-blue-700">${acc.fints_last_sync ? 'Letzter Sync: ' + acc.fints_last_sync.slice(0, 16) : 'Noch kein Sync'}</span>
    </div>
    <div><b>Benutzerkennung:</b> ${escapeHtml(acc.fints_user_id)}</div>
    ${acc.fints_iban ? `<div><b>IBAN:</b> ${escapeHtml(acc.fints_iban)}</div>` : ''}
  `;

  document.getElementById('fints-sync-pin').placeholder = 'Online-Banking PIN eingeben';

  infoBox.innerHTML = details;
  refreshIcons();
}

async function testAndDiscoverFinTS() {
  const blz = document.getElementById('acc-input-fints-blz').value.trim();
  const server = document.getElementById('acc-input-fints-server').value.trim();
  const user = document.getElementById('acc-input-fints-user').value.trim();
  const pin = document.getElementById('acc-input-fints-pin').value;
  const editId = document.getElementById('acc-edit-id').value;
  const msgEl = document.getElementById('fints-discover-msg');
  const btn = document.getElementById('btn-fints-discover');

  if (!blz || !server || !user) {
    alert('Bitte mindestens BLZ, FinTS-Server und Benutzerkennung ausfüllen.');
    return;
  }

  btn.disabled = true;
  msgEl.className = 'text-[11px] text-blue-600';
  msgEl.textContent = 'Verbindung wird geprüft...';

  try {
    const res = await fetch('/api/fints/discover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        blz,
        server,
        user_id: user,
        pin,
        account_id: editId ? parseInt(editId) : null
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Fehler beim Verbindungsaufbau');
    }

    msgEl.className = 'text-[11px] text-emerald-600 font-semibold';
    let info = '✓ Verbindung erfolgreich! ';
    if (data.accounts && data.accounts.length > 0) {
      info += `${data.accounts.length} SEPA-Konto(en) gefunden. `;
      const ibanInput = document.getElementById('acc-input-fints-iban');
      if (ibanInput && !ibanInput.value && data.accounts[0].iban) {
        ibanInput.value = data.accounts[0].iban;
        info += `IBAN ${data.accounts[0].iban} übernommen.`;
      }
    }
    if (data.secfuncs && data.secfuncs.length > 0) {
      const secNames = data.secfuncs.map(s => s.name).join(', ');
      info += ` Verfahren: ${secNames}.`;
    }
    msgEl.textContent = info;
  } catch (err) {
    msgEl.className = 'text-[11px] text-rose-600 font-medium';
    msgEl.textContent = 'Fehler: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

async function startFinTSSync() {
  const accId = parseInt(document.getElementById('fints-sync-account-select').value);
  const days = parseInt(document.getElementById('fints-sync-days').value) || 90;
  const pinInput = document.getElementById('fints-sync-pin');
  const pin = (pinInput?.value || '').trim();

  if (!pin) {
    alert('Bitte gib deine Online-Banking PIN ein.');
    pinInput?.focus();
    return;
  }

  const formEl = document.getElementById('fints-sync-form');
  const progEl = document.getElementById('fints-sync-progress');
  const titleEl = document.getElementById('fints-status-title');
  const msgEl = document.getElementById('fints-status-msg');
  const barEl = document.getElementById('fints-progress-bar');
  const spinnerEl = document.getElementById('fints-spinner');
  const iconEl = document.getElementById('fints-progress-icon');

  formEl.classList.add('hidden');
  progEl.classList.remove('hidden');
  spinnerEl.classList.remove('hidden');
  iconEl.classList.add('hidden');
  titleEl.textContent = 'Verbindung zur Bank...';
  msgEl.textContent = 'FinTS-Sitzung wird initialisiert...';
  barEl.style.width = '15%';
  barEl.className = 'bg-blue-600 h-2 rounded-full transition-all duration-300';
  finTSConsecutiveErrors = 0;

  try {
    const res = await fetch('/api/fints/sync/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account_id: accId,
        days: days,
        pin: pin
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || 'Start fehlgeschlagen');
    }

    currentFinTSTaskId = data.task_id;
    if (finTSPollInterval) clearInterval(finTSPollInterval);
    finTSPollInterval = setInterval(pollFinTSStatus, 2000);
    pollFinTSStatus();
  } catch (err) {
    spinnerEl.classList.add('hidden');
    iconEl.textContent = '❌';
    iconEl.classList.remove('hidden');
    titleEl.textContent = 'Synchronisation fehlgeschlagen';
    msgEl.textContent = err.message;
    document.getElementById('btn-close-sync').classList.remove('hidden');
    document.getElementById('btn-cancel-sync').classList.add('hidden');
  }
}

async function pollFinTSStatus() {
  if (!currentFinTSTaskId) return;

  try {
    const res = await fetch(`/api/fints/sync/status?task_id=${encodeURIComponent(currentFinTSTaskId)}`);
    const task = await res.json();
    if (!res.ok || task.error) {
      throw new Error(task.error || 'Statusabruf fehlgeschlagen');
    }
    finTSConsecutiveErrors = 0;

    const titleEl = document.getElementById('fints-status-title');
    const msgEl = document.getElementById('fints-status-msg');
    const barEl = document.getElementById('fints-progress-bar');
    const spinnerEl = document.getElementById('fints-spinner');
    const iconEl = document.getElementById('fints-progress-icon');
    const challengeBox = document.getElementById('fints-challenge-box');
    const resultBox = document.getElementById('fints-result-box');
    const btnClose = document.getElementById('btn-close-sync');
    const btnCancel = document.getElementById('btn-cancel-sync');

    barEl.style.width = (task.progress || 20) + '%';
    msgEl.textContent = task.message || '';

    if (task.status === 'running') {
      challengeBox.classList.add('hidden');
      spinnerEl.classList.remove('hidden');
      iconEl.classList.add('hidden');
      titleEl.textContent = 'Bankkonto wird synchronisiert...';
      const matrixContainer = document.getElementById('fints-challenge-matrix-container');
      if (matrixContainer) matrixContainer.classList.add('hidden');
      const decoupledIndicator = document.getElementById('fints-decoupled-indicator');
      if (decoupledIndicator) decoupledIndicator.classList.add('hidden');
      const tanInputContainer = document.getElementById('fints-tan-input-container');
      if (tanInputContainer) tanInputContainer.classList.add('hidden');
    } else if (task.status === 'waiting_tan') {
      challengeBox.classList.remove('hidden');
      spinnerEl.classList.remove('hidden');
      iconEl.classList.add('hidden');
      const ch = task.challenge || {};
      document.getElementById('fints-challenge-text').textContent = ch.text || 'Bitte bestätigen Sie den Auftrag.';

      const matrixContainer = document.getElementById('fints-challenge-matrix-container');
      if (ch.matrix) {
        const matrixImg = document.getElementById('fints-challenge-matrix-img');
        if (matrixImg) matrixImg.src = ch.matrix;
        if (matrixContainer) matrixContainer.classList.remove('hidden');
      } else if (matrixContainer) {
        matrixContainer.classList.add('hidden');
      }

      if (ch.decoupled) {
        titleEl.textContent = 'pushTAN-Freigabe erforderlich';
        document.getElementById('fints-decoupled-indicator').classList.remove('hidden');
        document.getElementById('fints-tan-input-container').classList.add('hidden');
      } else {
        titleEl.textContent = 'TAN eingeben';
        document.getElementById('fints-decoupled-indicator').classList.add('hidden');
        document.getElementById('fints-tan-input-container').classList.remove('hidden');
      }
    } else {
      challengeBox.classList.add('hidden');
    }

    if (task.status === 'completed') {
      clearInterval(finTSPollInterval);
      finTSPollInterval = null;
      spinnerEl.classList.add('hidden');
      iconEl.textContent = '✅';
      iconEl.classList.remove('hidden');
      titleEl.textContent = 'Synchronisation erfolgreich!';
      barEl.className = 'bg-emerald-500 h-2 rounded-full transition-all duration-300';
      barEl.style.width = '100%';

      const r = task.result || {};
      resultBox.innerHTML = `
        <div class="font-bold">Ergebnis:</div>
        <div>• <b>${r.imported || 0}</b> neue Umsätze importiert</div>
        <div>• <b>${r.duplicates || 0}</b> Duplikate bereits vorhanden</div>
        <div>• <b>${r.categorized || 0}</b> automatisch kategorisiert</div>
        <div>• <b>${r.total_fetched || 0}</b> Umsätze von der Bank übertragen</div>
      `;
      resultBox.classList.remove('hidden');

      btnCancel.classList.add('hidden');
      btnClose.classList.remove('hidden');

      // Reload state
      await loadMetadata();
      loadAccountsAndLabels();
      renderFinTSQuickAccounts();
      if (state.currentView === 'transactions') loadTransactions();
      if (state.currentView === 'dashboard') loadDashboard();
    } else if (task.status === 'failed' || task.status === 'cancelled') {
      clearInterval(finTSPollInterval);
      finTSPollInterval = null;
      spinnerEl.classList.add('hidden');
      challengeBox.classList.add('hidden');
      iconEl.textContent = task.status === 'cancelled' ? '⚠️' : '❌';
      iconEl.classList.remove('hidden');
      titleEl.textContent = task.status === 'cancelled' ? 'Abgebrochen' : 'Fehler beim Bankabruf';
      msgEl.textContent = task.status === 'cancelled'
        ? (task.message || 'Die Synchronisation wurde abgebrochen.')
        : (task.error || task.message || 'Fehler bei der Kommunikation mit der Bank.');
      barEl.className = task.status === 'cancelled'
        ? 'bg-amber-500 h-2 rounded-full transition-all duration-300'
        : 'bg-red-500 h-2 rounded-full transition-all duration-300';
      barEl.style.width = '100%';
      btnCancel.classList.add('hidden');
      btnClose.classList.remove('hidden');
    }
  } catch (err) {
    console.error('poll error:', err);
    finTSConsecutiveErrors++;
    if (finTSConsecutiveErrors >= 5) {
      clearInterval(finTSPollInterval);
      finTSPollInterval = null;
      const spinnerEl = document.getElementById('fints-spinner');
      const iconEl = document.getElementById('fints-progress-icon');
      const titleEl = document.getElementById('fints-status-title');
      const msgEl = document.getElementById('fints-status-msg');
      const btnClose = document.getElementById('btn-close-sync');
      const btnCancel = document.getElementById('btn-cancel-sync');
      if (spinnerEl) spinnerEl.classList.add('hidden');
      if (iconEl) {
        iconEl.textContent = '❌';
        iconEl.classList.remove('hidden');
      }
      if (titleEl) titleEl.textContent = 'Verbindungsfehler';
      if (msgEl) msgEl.textContent = 'Server nicht erreichbar oder Statusabruf fehlgeschlagen: ' + err.message;
      if (btnCancel) btnCancel.classList.add('hidden');
      if (btnClose) btnClose.classList.remove('hidden');
    }
  }
}

async function submitFinTSTan() {
  const tan = document.getElementById('fints-tan-input').value.trim();
  if (!tan || !currentFinTSTaskId) return;

  try {
    const res = await fetch('/api/fints/sync/submit-tan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task_id: currentFinTSTaskId, tan: tan })
    });
    const data = await res.json();
    if (!res.ok) alert(data.error || 'Fehler beim Übermitteln der TAN');
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function cancelFinTSSync() {
  if (currentFinTSTaskId) {
    try {
      await fetch('/api/fints/sync/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: currentFinTSTaskId })
      });
    } catch (e) {}
  }
  if (finTSPollInterval) {
    clearInterval(finTSPollInterval);
    finTSPollInterval = null;
  }
  closeModal('modal-fints-sync');
}

// ============================================================================
// Datenqualität & Bereinigung (Deduplication, Smart Categorization, Hygiene)
// ============================================================================

let currentDqTab = 'duplicates';
let currentDqDuplicateGroups = [];
let currentDqSuggestions = [];
let dqSuggestionsPage = 1;
const dqSuggestionsLimit = 50;
let dqSuggestionsTotal = 0;
let dqSearchDebounceTimer = null;

function formatDataQualityTooltip(stats) {
  if (!stats) return '';
  const dupCount = stats.duplicate_tx_count || 0;
  const dupGroups = stats.duplicate_groups_count || 0;
  const uncatCount = stats.uncategorized_count || 0;
  const orphans = stats.orphan_transfers_count || 0;
  const zeroCount = stats.zero_amount_count || 0;
  const futureCount = stats.future_count || 0;
  const totalIssues = dupCount + uncatCount;

  const lines = [`Datenqualität: ${totalIssues} offene Punkte`];
  if (dupCount > 0 || dupGroups > 0) {
    lines.push(`• Dubletten: ${dupCount} Buchungen (${dupGroups} Gruppen)`);
  }
  if (uncatCount > 0) {
    lines.push(`• Nicht kategorisiert: ${uncatCount} Buchungen`);
  }
  if (orphans > 0) {
    lines.push(`• Verwaiste Umbuchungen: ${orphans}`);
  }
  if (zeroCount > 0) {
    lines.push(`• 0,00 € Buchungen: ${zeroCount}`);
  }
  if (futureCount > 0) {
    lines.push(`• Zukünftige Buchungen: ${futureCount}`);
  }
  if (stats.quality_score !== undefined) {
    lines.push(`Qualitäts-Score: ${stats.quality_score}%`);
  }
  return lines.join('\n');
}

async function updateDataQualityBadge() {
  try {
    const res = await fetch('/api/data-quality/stats');
    if (!res.ok) return;
    const stats = await res.json();
    const badge = document.getElementById('nav-badge-data-quality');
    const totalIssues = (stats.duplicate_tx_count || 0) + (stats.uncategorized_count || 0);

    if (badge) {
      if (totalIssues > 0) {
        badge.textContent = totalIssues > 99 ? '99+' : totalIssues;
        badge.title = formatDataQualityTooltip(stats);
        badge.classList.remove('hidden');
        if (stats.duplicate_tx_count > 0) {
          badge.className = 'sidebar-text ml-auto bg-amber-500/20 text-amber-300 text-[10px] font-bold px-1.5 py-0.5 rounded-full cursor-help';
        } else {
          badge.className = 'sidebar-text ml-auto bg-blue-500/20 text-blue-300 text-[10px] font-bold px-1.5 py-0.5 rounded-full cursor-help';
        }
      } else {
        badge.classList.add('hidden');
        badge.title = '';
      }
    }

    const dupBadge = document.getElementById('dq-tab-badge-duplicates');
    if (dupBadge) dupBadge.textContent = stats.duplicate_tx_count || 0;

    const sugBadge = document.getElementById('dq-tab-badge-suggestions');
    if (sugBadge) sugBadge.textContent = stats.uncategorized_count || 0;
  } catch (err) {
    console.warn('Fehler beim Aktualisieren des Datenqualitäts-Badges:', err);
  }
}

async function loadDataQualityView() {
  populateDqAccountSelects();
  await refreshDataQualityStats();
  if (currentDqTab === 'duplicates') {
    await loadDqDuplicates();
  } else if (currentDqTab === 'suggestions') {
    await loadDqSuggestions();
  }
  refreshIcons();
}

function populateDqAccountSelects() {
  const selects = ['dq-dup-account-select', 'dq-sug-account-select'];
  selects.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const currentVal = el.value;
    let html = '<option value="">Alle Konten</option>';
    (state.accounts || []).forEach(acc => {
      html += `<option value="${acc.id}">${escapeHtml(acc.name)}</option>`;
    });
    el.innerHTML = html;
    if (currentVal) el.value = currentVal;
  });
}

async function refreshDataQualityStats() {
  try {
    const res = await fetch('/api/data-quality/stats');
    if (!res.ok) return;
    const stats = await res.json();

    const scoreEl = document.getElementById('dq-stat-score');
    const scoreLabelEl = document.getElementById('dq-stat-score-label');
    const scoreBarEl = document.getElementById('dq-stat-score-bar');
    if (scoreEl) scoreEl.textContent = `${stats.quality_score}%`;
    if (scoreBarEl) scoreBarEl.style.width = `${stats.quality_score}%`;
    if (scoreLabelEl) {
      if (stats.quality_score >= 90) {
        scoreLabelEl.textContent = 'Hervorragend';
        scoreLabelEl.className = 'text-[11px] font-medium text-emerald-600';
      } else if (stats.quality_score >= 75) {
        scoreLabelEl.textContent = 'Gut';
        scoreLabelEl.className = 'text-[11px] font-medium text-teal-600';
      } else if (stats.quality_score >= 50) {
        scoreLabelEl.textContent = 'Optimierbar';
        scoreLabelEl.className = 'text-[11px] font-medium text-amber-600';
      } else {
        scoreLabelEl.textContent = 'Verbesserungsbedarf';
        scoreLabelEl.className = 'text-[11px] font-medium text-rose-600';
      }
    }

    const dupesCountEl = document.getElementById('dq-stat-dupes-count');
    const dupesDetailEl = document.getElementById('dq-stat-dupes-detail');
    if (dupesCountEl) dupesCountEl.textContent = stats.duplicate_tx_count || 0;
    if (dupesDetailEl) dupesDetailEl.textContent = `In ${stats.duplicate_groups_count || 0} Gruppen gefunden`;

    const uncatCountEl = document.getElementById('dq-stat-uncat-count');
    const uncatPctEl = document.getElementById('dq-stat-uncat-percent');
    if (uncatCountEl) uncatCountEl.textContent = stats.uncategorized_count || 0;
    if (uncatPctEl) uncatPctEl.textContent = `${stats.uncategorized_percentage || 0}% aller Buchungen`;

    const anomaliesCountEl = document.getElementById('dq-stat-anomalies-count');
    const anomaliesDetailEl = document.getElementById('dq-stat-anomalies-detail');
    const totalAnomalies = (stats.zero_amount_count || 0) + (stats.orphan_transfers_count || 0) + (stats.future_count || 0);
    if (anomaliesCountEl) anomaliesCountEl.textContent = totalAnomalies;
    if (anomaliesDetailEl) anomaliesDetailEl.textContent = `${stats.zero_amount_count || 0} Null-Beträge, ${stats.orphan_transfers_count || 0} Waisen`;

    const zeroBadge = document.getElementById('dq-audit-zero-badge');
    if (zeroBadge) zeroBadge.textContent = stats.zero_amount_count || 0;

    const orphanBadge = document.getElementById('dq-audit-orphan-badge');
    if (orphanBadge) orphanBadge.textContent = stats.orphan_transfers_count || 0;

    const futureBadge = document.getElementById('dq-audit-future-badge');
    if (futureBadge) futureBadge.textContent = stats.future_count || 0;

    const dupBadge = document.getElementById('dq-tab-badge-duplicates');
    if (dupBadge) dupBadge.textContent = stats.duplicate_tx_count || 0;

    const sugBadge = document.getElementById('dq-tab-badge-suggestions');
    if (sugBadge) sugBadge.textContent = stats.uncategorized_count || 0;

    const navBadge = document.getElementById('nav-badge-data-quality');
    const totalIssues = (stats.duplicate_tx_count || 0) + (stats.uncategorized_count || 0);
    if (navBadge) {
      if (totalIssues > 0) {
        navBadge.textContent = totalIssues > 99 ? '99+' : totalIssues;
        navBadge.title = formatDataQualityTooltip(stats);
        navBadge.classList.remove('hidden');
      } else {
        navBadge.classList.add('hidden');
        navBadge.title = '';
      }
    }
  } catch (err) {
    console.error('Fehler beim Abruf der Datenqualitäts-Statistiken:', err);
  }
}

async function refreshDataQuality() {
  const spinner = document.getElementById('dq-refresh-spinner');
  if (spinner) spinner.classList.add('animate-spin');
  try {
    await refreshDataQualityStats();
    if (currentDqTab === 'duplicates') {
      await loadDqDuplicates();
    } else if (currentDqTab === 'suggestions') {
      await loadDqSuggestions();
    }
  } finally {
    if (spinner) spinner.classList.remove('animate-spin');
    refreshIcons();
  }
}

function switchDataQualityTab(tabName) {
  currentDqTab = tabName;
  const tabs = ['duplicates', 'suggestions', 'audit'];

  tabs.forEach(t => {
    const btn = document.getElementById(`dq-tab-btn-${t}`);
    const content = document.getElementById(`dq-tab-content-${t}`);
    if (btn) {
      if (t === tabName) {
        btn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-bold bg-brand-600 text-white shadow-sm flex items-center gap-1.5 transition-colors';
      } else {
        btn.className = 'px-3.5 py-2 rounded-lg text-xs md:text-sm font-medium text-slate-600 hover:bg-slate-100 flex items-center gap-1.5 transition-colors';
      }
    }
    if (content) {
      content.classList.toggle('hidden', t !== tabName);
    }
  });

  if (tabName === 'duplicates') loadDqDuplicates();
  if (tabName === 'suggestions') loadDqSuggestions();
  refreshIcons();
}

async function loadDqDuplicates() {
  const container = document.getElementById('dq-dup-list-container');
  if (!container) return;

  const accId = document.getElementById('dq-dup-account-select')?.value || '';
  const mode = document.getElementById('dq-dup-mode-select')?.value || 'fuzzy';

  container.innerHTML = `
    <div class="p-8 text-center text-slate-500">
      <div class="inline-block animate-spin mb-2"><i data-lucide="loader-2" class="w-6 h-6 text-brand-600"></i></div>
      <p class="text-xs">Suche nach doppelten Buchungen...</p>
    </div>
  `;
  refreshIcons();

  try {
    const params = new URLSearchParams();
    if (accId) params.append('account_id', accId);
    if (mode) params.append('mode', mode);

    const res = await fetch(`/api/data-quality/duplicates?${params.toString()}`);
    if (!res.ok) throw new Error('Fehler beim Laden der Duplikate');
    const data = await res.json();
    currentDqDuplicateGroups = data.groups || [];

    const btnResolveAll = document.getElementById('dq-btn-resolve-all');
    if (btnResolveAll) {
      btnResolveAll.disabled = currentDqDuplicateGroups.length === 0;
      btnResolveAll.classList.toggle('opacity-50', currentDqDuplicateGroups.length === 0);
    }

    if (currentDqDuplicateGroups.length === 0) {
      container.innerHTML = `
        <div class="p-8 text-center bg-emerald-50/60 border border-emerald-200 rounded-xl space-y-2">
          <div class="w-10 h-10 mx-auto rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
            <i data-lucide="check" class="w-5 h-5"></i>
          </div>
          <h4 class="font-bold text-sm text-emerald-900">Keine Duplikate gefunden!</h4>
          <p class="text-xs text-emerald-700 max-w-md mx-auto">
            Im gewählten Erkennungsmodus (${mode === 'strict' ? 'Exakt' : mode === 'relaxed' ? 'Großzügig' : mode === 'cross_account' ? 'Kontenübergreifend' : 'Standard'}) wurden keine redundanten Buchungen erkannt. Deine Buchungsdaten sind sauber.
          </p>
        </div>
      `;
      refreshIcons();
      return;
    }

    let html = '';
    currentDqDuplicateGroups.forEach((group, gIdx) => {
      const amt = group.amount;
      const amtClass = amt >= 0 ? 'text-emerald-700 font-extrabold' : 'text-slate-900 font-extrabold';
      const redundantCount = group.tx_count - 1;

      html += `
        <div class="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-sm hover:border-slate-300 transition-colors">
          <div class="bg-slate-50 px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3">
              <span class="text-sm md:text-base ${amtClass}">${formatCurrency(amt)}</span>
              <span class="text-xs text-slate-500 font-medium">• ${formatDateDE(group.earliest_date)}${group.earliest_date !== group.latest_date ? ' bis ' + formatDateDE(group.latest_date) : ''}</span>
              <span class="text-xs text-slate-700 font-semibold truncate max-w-xs" title="${escapeHtml(group.payee_preview || '')}">«${escapeHtml(group.payee_preview || 'Kein Empfänger')}»</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                ${group.tx_count} Buchungen (${redundantCount} überzählig)
              </span>
              <button onclick="ignoreDuplicateGroupByIndex(${gIdx})" title="Diese Buchungen dauerhaft als kein Duplikat merken" class="text-xs bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-medium px-2.5 py-1.5 rounded-lg shadow-sm flex items-center gap-1.5 transition-colors">
                <i data-lucide="shield-x" class="w-3.5 h-3.5 text-slate-500"></i>
                <span>Kein Duplikat</span>
              </button>
              <button onclick="resolveDuplicateGroupByIndex(${gIdx})" class="text-xs bg-brand-600 hover:bg-brand-700 text-white font-medium px-2.5 py-1.5 rounded-lg shadow-sm flex items-center gap-1.5 transition-colors">
                <i data-lucide="check" class="w-3.5 h-3.5"></i>
                <span>Gruppe bereinigen</span>
              </button>
            </div>
          </div>
          
          <div class="divide-y divide-slate-100 text-xs">
      `;

      group.transactions.forEach((tx, txIdx) => {
        const isDefaultKeep = (txIdx === 0);
        html += `
          <div class="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors">
            <div class="flex items-center gap-3 flex-1 min-w-[280px]">
              <label class="inline-flex items-center gap-2 cursor-pointer">
                <input type="radio" name="dq-dup-radio-${gIdx}" value="${tx.id}" ${isDefaultKeep ? 'checked' : ''} class="text-brand-600 focus:ring-brand-500 w-3.5 h-3.5">
                <span class="font-bold text-slate-700">${isDefaultKeep ? '★ Als Original behalten' : 'Als Duplikat löschen'}</span>
              </label>
              <span class="text-slate-400 font-mono text-[11px]">#${tx.id}</span>
              <span class="font-medium text-slate-600">${formatDateDE(tx.date)}</span>
              <span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-700 font-medium border border-slate-200">${escapeHtml(tx.account_name || 'Konto')}</span>
            </div>

            <div class="flex-1 min-w-[200px] text-slate-600">
              <div class="font-medium truncate max-w-sm" title="${escapeHtml(tx.payee || '')}">${escapeHtml(tx.payee || '—')}</div>
              <div class="text-[11px] text-slate-400 truncate max-w-sm" title="${escapeHtml(tx.purpose || '')}">${escapeHtml(tx.purpose || '—')}</div>
            </div>

            <div class="flex items-center gap-2 min-w-[140px] justify-end">
              ${tx.category_name ? `
                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  ${escapeHtml(tx.category_name)}
                </span>
              ` : `
                <span class="px-2 py-0.5 rounded-full text-[10px] font-normal bg-slate-100 text-slate-400 border border-slate-200">
                  Ohne Kategorie
                </span>
              `}
              ${tx.notes ? `<i data-lucide="file-text" class="w-3.5 h-3.5 text-blue-500" title="Notiz: ${escapeHtml(tx.notes)}"></i>` : ''}
              ${(tx.labels && tx.labels.length > 0) ? `<i data-lucide="tag" class="w-3.5 h-3.5 text-indigo-500" title="Labels: ${tx.labels.map(l => escapeHtml(l.name)).join(', ')}"></i>` : ''}
            </div>
          </div>
        `;
      });

      html += `
          </div>
        </div>
      `;
    });

    container.innerHTML = html;
    refreshIcons();
  } catch (err) {
    container.innerHTML = `
      <div class="p-6 text-center text-rose-600 bg-rose-50 border border-rose-200 rounded-xl text-xs">
        Fehler beim Abruf der Duplikate: ${escapeHtml(err.message)}
      </div>
    `;
  }
}

async function resolveDuplicateGroupByIndex(groupIndex) {
  const group = currentDqDuplicateGroups[groupIndex];
  if (!group) return;

  const selectedRadio = document.querySelector(`input[name="dq-dup-radio-${groupIndex}"]:checked`);
  if (!selectedRadio) {
    alert('Bitte wähle eine Buchung aus, die als Original behalten werden soll.');
    return;
  }

  const keepId = parseInt(selectedRadio.value);
  const deleteIds = group.transactions.map(t => t.id).filter(id => id !== keepId);
  if (deleteIds.length === 0) {
    alert('Keine Duplikate zum Löschen vorhanden.');
    return;
  }

  const mergeMeta = document.getElementById('dq-dup-merge-meta-check')?.checked !== false;

  try {
    const res = await fetch('/api/data-quality/duplicates/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        keep_id: keepId,
        delete_ids: deleteIds,
        merge_metadata: mergeMeta
      })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Bereinigen');

    await loadDqDuplicates();
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function ignoreDuplicateGroupByIndex(groupIndex) {
  const group = currentDqDuplicateGroups[groupIndex];
  if (!group || !group.transactions || group.transactions.length < 2) return;

  const txIds = group.transactions.map(t => t.id);
  if (!confirm(`Sollen diese ${txIds.length} Buchungen dauerhaft als "Kein Duplikat" (Fehlalarm) ignoriert werden?`)) {
    return;
  }

  try {
    const res = await fetch('/api/data-quality/duplicates/ignore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_ids: txIds })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Ignorieren des Duplikats.');

    await loadDqDuplicates();
    await refreshDataQualityStats();
    await updateDataQualityBadge();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function resolveAllDuplicatesAuto() {
  if (!currentDqDuplicateGroups || currentDqDuplicateGroups.length === 0) {
    alert('Keine Duplikate zur Bereinigung vorhanden.');
    return;
  }

  let totalRedundant = 0;
  currentDqDuplicateGroups.forEach(g => {
    totalRedundant += (g.tx_count - 1);
  });

  const confirmMsg = `Möchtest du wirklich alle ${totalRedundant} überzähligen Duplikate in ${currentDqDuplicateGroups.length} Gruppen automatisch bereinigen?\n\nPro Gruppe wird die ausgewählte Buchung als Original behalten. Kategorien, Notizen und Labels werden dabei automatisch zusammengeführt.`;
  if (!confirm(confirmMsg)) return;

  const mergeMeta = document.getElementById('dq-dup-merge-meta-check')?.checked !== false;
  const resolutions = [];

  currentDqDuplicateGroups.forEach((group, gIdx) => {
    const selectedRadio = document.querySelector(`input[name="dq-dup-radio-${gIdx}"]:checked`);
    const keepId = selectedRadio ? parseInt(selectedRadio.value) : group.transactions[0].id;
    const deleteIds = group.transactions.map(t => t.id).filter(id => id !== keepId);
    if (deleteIds.length > 0) {
      resolutions.push({
        keep_id: keepId,
        delete_ids: deleteIds
      });
    }
  });

  try {
    const res = await fetch('/api/data-quality/duplicates/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resolutions: resolutions,
        merge_metadata: mergeMeta
      })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Bereinigen');

    alert(`Erfolgreich bereinigt! ${result.deleted_count} Duplikat(e) entfernt.`);
    await loadDqDuplicates();
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler bei der automatischen Bereinigung: ' + err.message);
  }
}

function loadDqSuggestionsDebounced() {
  if (dqSearchDebounceTimer) clearTimeout(dqSearchDebounceTimer);
  dqSearchDebounceTimer = setTimeout(() => {
    loadDqSuggestions(1);
  }, 300);
}

async function loadDqSuggestions(page = 1) {
  dqSuggestionsPage = page;
  const tbody = document.getElementById('dq-sug-tbody');
  const countLabel = document.getElementById('dq-sug-count-label');
  const paginationEl = document.getElementById('dq-sug-pagination');
  if (!tbody) return;

  tbody.innerHTML = `
    <tr>
      <td colspan="6" class="p-8 text-center text-slate-500">
        <div class="inline-block animate-spin mb-2"><i data-lucide="loader-2" class="w-6 h-6 text-brand-600"></i></div>
        <p class="text-xs">Berechne intelligente Kategorie-Vorschläge...</p>
      </td>
    </tr>
  `;
  refreshIcons();

  const accId = document.getElementById('dq-sug-account-select')?.value || '';
  const minConf = document.getElementById('dq-sug-conf-select')?.value || '0';
  const search = document.getElementById('dq-sug-search-input')?.value || '';
  const offset = (dqSuggestionsPage - 1) * dqSuggestionsLimit;

  try {
    const params = new URLSearchParams();
    if (accId) params.append('account_id', accId);
    if (minConf) params.append('min_confidence', minConf);
    if (search) params.append('search', search);
    params.append('limit', String(dqSuggestionsLimit));
    params.append('offset', String(offset));

    const res = await fetch(`/api/data-quality/uncategorized?${params.toString()}`);
    if (!res.ok) throw new Error('Fehler beim Laden der Vorschläge');
    const data = await res.json();

    currentDqSuggestions = data.items || [];
    dqSuggestionsTotal = data.total_uncategorized || 0;

    if (countLabel) {
      countLabel.textContent = `Zeige ${currentDqSuggestions.length} von ${dqSuggestionsTotal} unkategorisierten Buchungen (${data.with_suggestion_count || 0} mit Vorschlag)`;
    }

    if (currentDqSuggestions.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="p-8 text-center bg-slate-50 text-slate-500">
            <div class="w-10 h-10 mx-auto rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mb-2">
              <i data-lucide="sparkles" class="w-5 h-5"></i>
            </div>
            <p class="font-semibold text-slate-700">Keine unkategorisierten Buchungen gefunden!</p>
            <p class="text-xs text-slate-400 mt-1">Alle Buchungen sind bereits einer Kategorie zugewiesen oder erfüllen den gewählten Filter nicht.</p>
          </td>
        </tr>
      `;
      if (paginationEl) paginationEl.innerHTML = '';
      refreshIcons();
      return;
    }

    let rowsHtml = '';
    currentDqSuggestions.forEach(item => {
      const tx = item.transaction;
      const sug = item.suggestion;
      const amtClass = tx.amount >= 0 ? 'text-emerald-700 font-bold' : 'text-slate-900 font-bold';
      const autoChecked = sug && sug.confidence >= 80;

      let suggestionBadgeHtml = '';
      if (sug) {
        let confColorClass = 'bg-emerald-100 text-emerald-800 border-emerald-200';
        if (sug.confidence < 80) confColorClass = 'bg-amber-100 text-amber-800 border-amber-200';
        if (sug.confidence >= 90) confColorClass = 'bg-teal-100 text-teal-900 border-teal-300';

        const manualCatId = item.manual_category_id;
        const currentCat = manualCatId ? state.categories?.find(c => c.id === manualCatId) : null;
        const displayName = currentCat ? (currentCat.parent_name ? `${currentCat.parent_name} › ${currentCat.name}` : currentCat.name) : sug.category_name;
        const displayColor = currentCat ? (currentCat.color || '#4f46e5') : (sug.category_color || '#4f46e5');
        const displayIcon = currentCat?.icon || sug.category_icon || 'tag';

        suggestionBadgeHtml = `
          <div class="space-y-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <button type="button" id="dq-sug-manual-btn-${tx.id}" data-cat-id="${manualCatId || sug.category_id}" onclick="openDqQuickCategory(${tx.id}, this, event)" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold text-white shadow-sm hover:opacity-95 transition-opacity" style="background-color: ${displayColor}" title="Kategorie ändern">
                <i data-lucide="${displayIcon}" class="w-3.5 h-3.5"></i>
                <span id="dq-sug-manual-label-${tx.id}" class="truncate max-w-[150px]">${escapeHtml(displayName)}</span>
                <i data-lucide="chevron-down" class="w-3 h-3 opacity-80 ml-0.5"></i>
              </button>
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${confColorClass}">
                ${sug.confidence}% Konfidenz
              </span>
            </div>
            <p class="text-[11px] text-slate-500 leading-tight">${escapeHtml(sug.reason || '')}</p>
          </div>
        `;
      } else {
        const manualCatId = item.manual_category_id;
        if (manualCatId) {
          const currentCat = state.categories?.find(c => c.id === manualCatId);
          const displayName = currentCat ? (currentCat.parent_name ? `${currentCat.parent_name} › ${currentCat.name}` : currentCat.name) : 'Kategorie';
          const displayColor = currentCat?.color || '#4f46e5';
          suggestionBadgeHtml = `
            <div class="space-y-1">
              <button type="button" id="dq-sug-manual-btn-${tx.id}" data-cat-id="${manualCatId}" onclick="openDqQuickCategory(${tx.id}, this, event)" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold text-white shadow-sm hover:opacity-95 transition-opacity" style="background-color: ${displayColor}" title="Kategorie ändern">
                <i data-lucide="${currentCat?.icon || 'tag'}" class="w-3.5 h-3.5"></i>
                <span id="dq-sug-manual-label-${tx.id}" class="truncate max-w-[150px]">${escapeHtml(displayName)}</span>
                <i data-lucide="chevron-down" class="w-3 h-3 opacity-80 ml-0.5"></i>
              </button>
              <p class="text-[10px] text-slate-400">Manuell gewählt</p>
            </div>
          `;
        } else {
          suggestionBadgeHtml = `
            <div class="space-y-1">
              <button type="button" id="dq-sug-manual-btn-${tx.id}" data-cat-id="" onclick="openDqQuickCategory(${tx.id}, this, event)" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 hover:border-brand-500 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium transition-colors shadow-sm" title="Kategorie zuweisen">
                <span class="w-2 h-2 rounded-full bg-slate-300 inline-block flex-shrink-0" id="dq-sug-manual-dot-${tx.id}"></span>
                <span id="dq-sug-manual-label-${tx.id}" class="truncate max-w-[150px]">Kategorie auswählen...</span>
                <i data-lucide="chevron-down" class="w-3 h-3 text-slate-400 flex-shrink-0"></i>
              </button>
              <p class="text-[10px] text-slate-400">Keine automatische Regel oder Historie erkannt</p>
            </div>
          `;
        }
      }

      rowsHtml += `
        <tr class="hover:bg-slate-50 transition-colors">
          <td class="py-2.5 px-3 text-center">
            <input type="checkbox" data-tx-id="${tx.id}" class="dq-sug-item-check rounded border-slate-300 text-brand-600 focus:ring-brand-500 w-3.5 h-3.5" ${autoChecked ? 'checked' : ''}>
          </td>
          <td class="py-2.5 px-3 whitespace-nowrap">
            <div class="font-medium text-slate-800">${formatDateDE(tx.date)}</div>
            <div class="text-[10px] text-slate-400 truncate max-w-[120px]">${escapeHtml(tx.account_name || 'Konto')}</div>
          </td>
          <td class="py-2.5 px-3">
            <div class="font-semibold text-slate-800 max-w-xs truncate" title="${escapeHtml(tx.payee || '')}">${escapeHtml(tx.payee || '—')}</div>
            <div class="text-[11px] text-slate-500 max-w-sm truncate" title="${escapeHtml(tx.purpose || '')}">${escapeHtml(tx.purpose || '—')}</div>
          </td>
          <td class="py-2.5 px-3 text-right whitespace-nowrap ${amtClass}">
            ${formatCurrency(tx.amount)}
          </td>
          <td class="py-2.5 px-3">
            ${suggestionBadgeHtml}
          </td>
          <td class="py-2.5 px-3 text-right whitespace-nowrap">
            <button onclick="applySingleCategorySuggestion(${tx.id})" class="text-xs bg-slate-100 hover:bg-brand-600 hover:text-white text-slate-700 font-semibold px-2.5 py-1 rounded-lg border border-slate-200 transition-colors inline-flex items-center gap-1">
              <i data-lucide="check" class="w-3 h-3"></i>
              <span>Übernehmen</span>
            </button>
          </td>
        </tr>
      `;
    });

    tbody.innerHTML = rowsHtml;

    // Render pagination
    if (paginationEl) {
      const totalPages = Math.ceil(dqSuggestionsTotal / dqSuggestionsLimit);
      if (totalPages > 1) {
        let pagHtml = '';
        if (dqSuggestionsPage > 1) {
          pagHtml += `<button onclick="loadDqSuggestions(${dqSuggestionsPage - 1})" class="px-2 py-1 bg-white border border-slate-200 rounded text-xs hover:bg-slate-50">Zurück</button>`;
        }
        pagHtml += `<span class="px-2 py-1 text-xs text-slate-600 font-medium">Seite ${dqSuggestionsPage} von ${totalPages}</span>`;
        if (dqSuggestionsPage < totalPages) {
          pagHtml += `<button onclick="loadDqSuggestions(${dqSuggestionsPage + 1})" class="px-2 py-1 bg-white border border-slate-200 rounded text-xs hover:bg-slate-50">Weiter</button>`;
        }
        paginationEl.innerHTML = pagHtml;
      } else {
        paginationEl.innerHTML = '';
      }
    }

    refreshIcons();
  } catch (err) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="p-6 text-center text-rose-600 bg-rose-50 text-xs">
          Fehler beim Laden: ${escapeHtml(err.message)}
        </td>
      </tr>
    `;
  }
}

function toggleDqSelectAll(checked) {
  const checks = document.querySelectorAll('.dq-sug-item-check');
  checks.forEach(c => { c.checked = checked; });
}

function openDqQuickCategory(txId, anchorEl, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = currentDqSuggestions.find(i => i.transaction.id === txId);
  const currentCatId = (item?.manual_category_id !== undefined && item?.manual_category_id !== null)
    ? item.manual_category_id
    : (item?.suggestion?.category_id || null);

  openTxQuickCategory(txId, anchorEl, event, {
    currentCategoryId: currentCatId,
    onSelect: (catId) => {
      setDqManualCategory(txId, catId);
    }
  });
}

function setDqManualCategory(txId, catId) {
  const item = currentDqSuggestions.find(i => i.transaction.id === txId);
  if (!item) return;

  item.manual_category_id = catId;
  const btn = document.getElementById(`dq-sug-manual-btn-${txId}`);
  if (!btn) return;

  btn.dataset.catId = catId ? String(catId) : '';

  if (catId) {
    const cat = state.categories?.find(c => c.id === catId);
    const pName = cat?.parent_id ? (state.categories?.find(p => p.id === cat.parent_id)?.name || cat.parent_name) : null;
    const displayName = cat ? (pName ? `${pName} › ${cat.name}` : cat.name) : 'Kategorie';
    const displayColor = cat?.color || '#4f46e5';
    const displayIcon = cat?.icon || 'tag';

    btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold text-white shadow-sm hover:opacity-95 transition-opacity';
    btn.style.backgroundColor = displayColor;
    btn.innerHTML = `
      <i data-lucide="${displayIcon}" class="w-3.5 h-3.5"></i>
      <span id="dq-sug-manual-label-${txId}" class="truncate max-w-[150px]">${escapeHtml(displayName)}</span>
      <i data-lucide="chevron-down" class="w-3 h-3 opacity-80 ml-0.5"></i>
    `;

    const chk = document.querySelector(`.dq-sug-item-check[data-tx-id="${txId}"]`);
    if (chk) chk.checked = true;
  } else {
    btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 hover:border-brand-500 bg-white hover:bg-slate-50 text-slate-600 text-xs font-medium transition-colors shadow-sm';
    btn.style.backgroundColor = '';
    btn.innerHTML = `
      <span class="w-2 h-2 rounded-full bg-slate-300 inline-block flex-shrink-0" id="dq-sug-manual-dot-${txId}"></span>
      <span id="dq-sug-manual-label-${txId}" class="truncate max-w-[150px]">Kategorie auswählen...</span>
      <i data-lucide="chevron-down" class="w-3 h-3 text-slate-400 flex-shrink-0"></i>
    `;
  }
  refreshIcons();
}

async function applySingleCategorySuggestion(txId) {
  const item = currentDqSuggestions.find(i => i.transaction.id === txId);
  if (!item) return;

  const manualBtn = document.getElementById(`dq-sug-manual-btn-${txId}`);
  let chosenCatId = null;
  if (item.manual_category_id !== undefined) {
    chosenCatId = item.manual_category_id;
  } else if (manualBtn?.dataset?.catId) {
    chosenCatId = parseInt(manualBtn.dataset.catId);
  } else if (item.suggestion?.category_id) {
    chosenCatId = item.suggestion.category_id;
  }

  if (!chosenCatId) {
    alert('Bitte wähle eine Kategorie für diese Buchung aus.');
    return;
  }

  const catId = chosenCatId;
  let rulePattern = '';
  let ruleField = 'payee';

  if (item.suggestion && item.suggestion.category_id === catId && item.suggestion.rule_candidate) {
    rulePattern = item.suggestion.rule_candidate.pattern || '';
    ruleField = item.suggestion.rule_candidate.match_field || 'payee';
  } else {
    rulePattern = item.transaction.payee ? item.transaction.payee.slice(0, 30) : '';
    ruleField = 'payee';
  }

  const createRule = document.getElementById('dq-sug-create-rules-check')?.checked !== false;

  try {
    const res = await fetch('/api/data-quality/uncategorized/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignments: [{
          transaction_id: txId,
          category_id: catId,
          create_rule: createRule,
          rule_pattern: rulePattern,
          rule_match_field: ruleField
        }],
        auto_apply_rules: true
      })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Zuweisen der Kategorie');

    await loadDqSuggestions(dqSuggestionsPage);
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function applySelectedCategorySuggestions() {
  const checks = document.querySelectorAll('.dq-sug-item-check:checked');
  if (checks.length === 0) {
    alert('Bitte wähle mindestens eine Buchung aus.');
    return;
  }

  const createRule = document.getElementById('dq-sug-create-rules-check')?.checked !== false;
  const assignments = [];

  checks.forEach(chk => {
    const txId = parseInt(chk.dataset.txId);
    const item = currentDqSuggestions.find(i => i.transaction.id === txId);
    if (!item) return;

    const manualBtn = document.getElementById(`dq-sug-manual-btn-${txId}`);
    let chosenCatId = null;
    if (item.manual_category_id !== undefined) {
      chosenCatId = item.manual_category_id;
    } else if (manualBtn?.dataset?.catId) {
      chosenCatId = parseInt(manualBtn.dataset.catId);
    } else if (item.suggestion?.category_id) {
      chosenCatId = item.suggestion.category_id;
    }

    if (chosenCatId) {
      const catId = chosenCatId;
      let rulePattern = '';
      let ruleField = 'payee';

      if (item.suggestion && item.suggestion.category_id === catId && item.suggestion.rule_candidate) {
        rulePattern = item.suggestion.rule_candidate.pattern || '';
        ruleField = item.suggestion.rule_candidate.match_field || 'payee';
      } else {
        rulePattern = item.transaction.payee ? item.transaction.payee.slice(0, 30) : '';
        ruleField = 'payee';
      }

      assignments.push({
        transaction_id: txId,
        category_id: catId,
        create_rule: createRule,
        rule_pattern: rulePattern,
        rule_match_field: ruleField
      });
    }
  });

  if (assignments.length === 0) {
    alert('Keine gültigen Kategorien für die ausgewählten Buchungen gefunden.');
    return;
  }

  try {
    const res = await fetch('/api/data-quality/uncategorized/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignments: assignments,
        auto_apply_rules: true
      })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Anwenden der Vorschläge');

    alert(`Erfolgreich angewendet! ${result.updated_count} Buchung(en) aktualisiert` + (result.rules_created ? `, ${result.rules_created} neue Regel(n) angelegt.` : '.'));
    await loadDqSuggestions(dqSuggestionsPage);
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function applyAllHighConfidenceSuggestions() {
  const highConfItems = currentDqSuggestions.filter(i => i.suggestion && i.suggestion.confidence >= 80);
  if (highConfItems.length === 0) {
    alert('In der aktuellen Ansicht gibt es keine Vorschläge mit mindestens 80% Konfidenz.');
    return;
  }

  const confirmMsg = `${highConfItems.length} Vorschläge mit hoher Konfidenz (≥80%) automatisch zuweisen?`;
  if (!confirm(confirmMsg)) return;

  const createRule = document.getElementById('dq-sug-create-rules-check')?.checked !== false;
  const assignments = highConfItems.map(item => ({
    transaction_id: item.transaction.id,
    category_id: item.suggestion.category_id,
    create_rule: createRule,
    rule_pattern: item.suggestion.rule_candidate?.pattern || '',
    rule_match_field: item.suggestion.rule_candidate?.match_field || 'payee'
  }));

  try {
    const res = await fetch('/api/data-quality/uncategorized/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignments: assignments,
        auto_apply_rules: true
      })
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Anwenden');

    alert(`Erfolgreich! ${result.updated_count} Buchungen kategorisiert` + (result.rules_created ? `, ${result.rules_created} Regeln angelegt.` : '.'));
    await loadDqSuggestions(dqSuggestionsPage);
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function cleanZeroAmountTransactions() {
  if (!confirm('Möchtest du wirklich alle Buchungen mit einem Betrag von genau 0,00 € unwiderruflich löschen?')) {
    return;
  }

  try {
    const res = await fetch('/api/data-quality/clean-zero-amount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'Fehler beim Bereinigen');

    alert(result.message || `${result.deleted_count} 0,00 € Buchungen gelöscht.`);
    await refreshDataQualityStats();
    await updateDataQualityBadge();
    loadMetadata();
    if (state.currentView === 'transactions') loadTransactions();
  } catch (err) {
    alert('Fehler: ' + err.message);
  }
}

async function auditCheckOrphanTransfers() {
  try {
    const res = await fetch('/api/data-quality/audit/orphans').then(r => r.json());
    if (!res || !res.ids || res.ids.length === 0) {
      alert('Keine verwaisten Umbuchungen vorhanden.');
      return;
    }
    const periodSel = document.getElementById('filter-period');
    if (periodSel) periodSel.value = 'all';
    applyPeriodDates('all');

    state.filters.ids = res.ids;
    state.filters.account_id = '';
    const accSel = document.getElementById('filter-account');
    if (accSel) accSel.value = '';

    state.filters.search = '';
    const searchInp = document.getElementById('tx-search-input');
    if (searchInp) searchInp.value = '';

    state.filters.amount = '';
    const amtInp = document.getElementById('tx-search-amount');
    if (amtInp) amtInp.value = '';

    state.filters.category_ids = [];
    state.filters.label_ids = [];

    renderCategoryFilterCheckboxes();
    renderLabelFilterCheckboxes();
    renderActiveFilterChips();
    switchView('transactions');
  } catch (err) {
    console.error('Fehler beim Abrufen verwaister Umbuchungen:', err);
    alert('Fehler beim Abrufen verwaister Umbuchungen.');
  }
}
