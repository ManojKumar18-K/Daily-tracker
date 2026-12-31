/* =====================================================================
   Daylog — Daily Task & Time Tracker (Zero-dependency, GitHub-ready)
   ===================================================================== */
(function () {
  'use strict';

  const STORAGE_KEY = 'daylog_v1';
  const SYNC_KEY = 'daylog_sync_v1';
  const THEME_HINT_KEY = 'daylog_theme_hint';
  const GIST_FILENAME = 'daylog-data.json';
  const cryptoApi = window.DaylogCrypto;

  const MOODS = {
    great: { emoji: '😄', label: 'Great' },
    good:  { emoji: '🙂', label: 'Good' },
    okay:  { emoji: '😐', label: 'Okay' },
    low:   { emoji: '😔', label: 'Low' },
    rough: { emoji: '😫', label: 'Rough' }
  };

  const CATEGORIES = ['Work', 'Study', 'Personal', 'Health', 'Creative', 'Admin'];

  // ---------- Default Data ----------
  function defaultState() {
    return {
      version: 1,
      updatedAt: new Date().toISOString(),
      settings: {
        theme: 'system',
        defaultDuration: 60,
        defaultCategory: 'Work',
        sound: true,
        autoLockMin: 15
      },
      templates: [
        { id: uid(), title: 'Morning planning & priorities', durationMin: 15, category: 'Admin' },
        { id: uid(), title: 'Deep focus work session', durationMin: 90, category: 'Work' },
        { id: uid(), title: 'Workout / walk', durationMin: 45, category: 'Health' },
        { id: uid(), title: 'Read or learn something new', durationMin: 30, category: 'Study' }
      ],
      days: {}
    };
  }

  function defaultSyncConfig() {
    return {
      token: '',
      gistId: '',
      autoSync: false,
      encryptSync: true,
      lastSyncedAt: null
    };
  }

  // ---------- Runtime State ----------
  let state = defaultState();
  let syncCfg = defaultSyncConfig();
  let activeView = 'today';
  let currentDate = todayKey();
  let taskFilter = 'all';
  let insightsRange = '30';
  let calYear = new Date().getFullYear();
  let calMonth = new Date().getMonth();
  let selectedHistoryDate = currentDate;

  let extendTarget = null; // { dateKey, taskId }
  let editTarget = null;   // { dateKey, taskId }
  let timeUpTarget = null; // { dateKey, taskId }
  let selectedExtReason = '';
  let timerInterval = null;
  let reflectionSaveTimer = null;
  let autoSyncTimer = null;
  let autoLockTimer = null;
  let confirmResolver = null;
  let decryptResolver = null;
  let isSyncing = false;
  let saveQueue = Promise.resolve();

  // ---------- Utilities ----------
  function uid() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function toDateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function todayKey() {
    return toDateKey(new Date());
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(key, delta) {
    const d = parseDateKey(key);
    d.setDate(d.getDate() + delta);
    return toDateKey(d);
  }

  function formatWeekday(key) {
    const today = todayKey();
    if (key === today) return 'Today';
    if (key === addDays(today, -1)) return 'Yesterday';
    if (key === addDays(today, 1)) return 'Tomorrow';
    return parseDateKey(key).toLocaleDateString(undefined, { weekday: 'long' });
  }

  function formatDateLong(key) {
    return parseDateKey(key).toLocaleDateString(undefined, {
      month: 'long', day: 'numeric', year: 'numeric'
    });
  }

  function formatDateShort(key) {
    return parseDateKey(key).toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric'
    });
  }

  function formatDuration(minutes) {
    const m = Math.round(minutes || 0);
    if (m === 0) return '0m';
    const abs = Math.abs(m);
    const hrs = Math.floor(abs / 60);
    const rem = abs % 60;
    const sign = m < 0 ? '-' : '';
    if (hrs === 0) return `${sign}${rem}m`;
    if (rem === 0) return `${sign}${hrs}h`;
    return `${sign}${hrs}h ${rem}m`;
  }

  function formatClock(totalSeconds) {
    const neg = totalSeconds < 0;
    const s = Math.abs(Math.floor(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const prefix = neg ? '+' : '';
    if (hrs > 0) return `${prefix}${hrs}:${pad(mins)}:${pad(secs)}`;
    return `${prefix}${pad(mins)}:${pad(secs)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function catClass(cat) {
    const c = String(cat || 'work').toLowerCase();
    return CATEGORIES.map(x => x.toLowerCase()).includes(c) ? `cat-${c}` : 'cat-admin';
  }

  function ensureDay(key) {
    if (!state.days[key]) {
      state.days[key] = {
        tasks: [],
        reflection: '',
        win: '',
        tomorrow: '',
        mood: '',
        updatedAt: new Date().toISOString()
      };
    }
    return state.days[key];
  }

  function dayHasContent(day) {
    if (!day) return false;
    return (day.tasks && day.tasks.length > 0) ||
      Boolean((day.reflection || '').trim()) ||
      Boolean((day.win || '').trim()) ||
      Boolean((day.tomorrow || '').trim()) ||
      Boolean(day.mood);
  }

  function taskBudgetMin(task) {
    return (Number(task.plannedMin) || 0) + (Number(task.extendedMin) || 0);
  }

  function taskLiveElapsedSec(task) {
    const base = Number(task.elapsedSec) || 0;
    if (!task.startedAt) return base;
    return base + Math.max(0, Math.floor((Date.now() - task.startedAt) / 1000));
  }

  function findRunningTask() {
    for (const [dateKey, day] of Object.entries(state.days)) {
      if (!day || !day.tasks) continue;
      for (const task of day.tasks) {
        if (task.startedAt) return { dateKey, task };
      }
    }
    return null;
  }

  function findTask(dateKey, taskId) {
    const day = state.days[dateKey];
    if (!day || !day.tasks) return null;
    return day.tasks.find(t => t.id === taskId) || null;
  }

  // ---------- Persistence (AES-256-GCM Encrypted) ----------
  async function loadStateAsync() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      let parsed = JSON.parse(raw);
      if (cryptoApi && cryptoApi.isEncryptedEnvelope(parsed)) {
        parsed = await cryptoApi.decryptJSON(parsed);
      }
      return normalizeState(parsed);
    } catch (e) {
      toast('Could not decrypt local data. You may need to re-unlock.', 'error');
      return defaultState();
    }
  }

  function normalizeState(parsed) {
    const base = defaultState();
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      version: 1,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
      settings: Object.assign({}, base.settings, parsed.settings || {}),
      templates: Array.isArray(parsed.templates) ? parsed.templates : base.templates,
      days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {}
    };
  }

  function saveState(opts = {}) {
    state.updatedAt = new Date().toISOString();
    const snapshot = JSON.parse(JSON.stringify(state));
    saveQueue = saveQueue.then(async () => {
      try {
        if (cryptoApi && cryptoApi.isUnlocked()) {
          const enc = await cryptoApi.encryptJSON(snapshot);
          localStorage.setItem(STORAGE_KEY, JSON.stringify(enc));
        } else {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
        }
      } catch (e) {
        toast('Could not save locally (storage may be full). Export a backup!', 'error');
      }
    });
    if (!opts.skipSync && syncCfg.autoSync && syncCfg.token && syncCfg.gistId) {
      scheduleAutoSync();
    }
  }

  async function loadSyncConfigAsync() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (!raw) return defaultSyncConfig();
      let parsed = JSON.parse(raw);
      if (cryptoApi && cryptoApi.isEncryptedEnvelope(parsed)) {
        parsed = await cryptoApi.decryptJSON(parsed);
      }
      return Object.assign(defaultSyncConfig(), parsed);
    } catch (e) {
      return defaultSyncConfig();
    }
  }

  function saveSyncConfig() {
    const snapshot = Object.assign({}, syncCfg);
    saveQueue = saveQueue.then(async () => {
      try {
        if (cryptoApi && cryptoApi.isUnlocked()) {
          const enc = await cryptoApi.encryptJSON(snapshot);
          localStorage.setItem(SYNC_KEY, JSON.stringify(enc));
        } else {
          localStorage.setItem(SYNC_KEY, JSON.stringify(snapshot));
        }
      } catch (e) {
        // ignore
      }
    });
    updateSyncUI();
  }

  function lockApp() {
    if (timerInterval) clearInterval(timerInterval);
    if (autoLockTimer) clearTimeout(autoLockTimer);
    if (cryptoApi) cryptoApi.lockNow();
    location.replace('unlock.html' + (location.hash || ''));
  }

  function resetAutoLockTimer() {
    if (autoLockTimer) clearTimeout(autoLockTimer);
    const mins = Number(state.settings.autoLockMin);
    if (!mins || mins <= 0) return;
    autoLockTimer = setTimeout(() => {
      lockApp();
    }, mins * 60 * 1000);
  }

  function askDecryptPassword() {
    return new Promise(resolve => {
      decryptResolver = resolve;
      document.getElementById('decrypt-gist-password').value = '';
      openModal('modal-decrypt-gist');
      setTimeout(() => document.getElementById('decrypt-gist-password').focus(), 60);
    });
  }

  // ---------- Theme ----------
  function applyTheme() {
    const pref = state.settings.theme || 'system';
    try { localStorage.setItem(THEME_HINT_KEY, pref); } catch (e) {}
    const isDark = pref === 'dark' ||
      (pref === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  }

  function toggleThemeQuick() {
    const current = document.documentElement.getAttribute('data-theme');
    state.settings.theme = current === 'dark' ? 'light' : 'dark';
    saveState();
    applyTheme();
    const sel = document.getElementById('setting-theme');
    if (sel) sel.value = state.settings.theme;
  }

  // ---------- Toasts & Confirm ----------
  function toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  function confirmDialog({ title = 'Confirm', message = '', okLabel = 'Confirm', danger = false }) {
    return new Promise(resolve => {
      confirmResolver = resolve;
      document.getElementById('confirm-title').textContent = title;
      document.getElementById('confirm-message').textContent = message;
      const okBtn = document.getElementById('confirm-ok-btn');
      okBtn.textContent = okLabel;
      okBtn.className = danger ? 'btn btn-amber-solid' : 'btn btn-primary';
      openModal('modal-confirm');
    });
  }

  // ---------- Modals ----------
  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
    if (id === 'modal-confirm' && confirmResolver) {
      confirmResolver(false);
      confirmResolver = null;
    }
    if (id === 'modal-decrypt-gist' && decryptResolver) {
      decryptResolver(null);
      decryptResolver = null;
    }
  }

  // ---------- Sound & Notifications ----------
  function playChime() {
    if (!state.settings.sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = ctx.currentTime + i * 0.14;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.14, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.48);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.52);
      });
    } catch (e) {
      // ignore audio errors
    }
  }

  function sendNotification(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body });
      } catch (e) {
        // ignore
      }
    }
  }

  function updateNotifStatus() {
    const btn = document.getElementById('enable-notif-btn');
    const txt = document.getElementById('notif-status-text');
    if (!('Notification' in window)) {
      btn.disabled = true;
      btn.textContent = 'Unsupported';
      txt.textContent = 'Your browser does not support notifications.';
      return;
    }
    if (Notification.permission === 'granted') {
      btn.textContent = 'Enabled';
      btn.disabled = true;
      txt.textContent = 'Notifications are active when timers finish.';
    } else if (Notification.permission === 'denied') {
      btn.textContent = 'Blocked';
      btn.disabled = true;
      txt.textContent = 'Blocked in browser settings.';
    } else {
      btn.textContent = 'Enable';
      btn.disabled = false;
      txt.textContent = 'Get notified even when switching tabs.';
    }
  }

  // ---------- View Navigation ----------
  function switchView(view) {
    activeView = view;
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.getElementById(`view-${view}`).classList.add('active');
    document.querySelectorAll('.nav-btn, .nav-mob-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    if (location.hash !== `#${view}`) {
      history.replaceState(null, '', `#${view}`);
    }
    if (view === 'today') renderToday();
    if (view === 'history') renderHistory();
    if (view === 'insights') renderInsights();
    if (view === 'settings') renderSettings();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------- Today View ----------
  function renderToday() {
    const today = todayKey();
    document.getElementById('date-weekday').textContent = formatWeekday(currentDate);
    document.getElementById('date-full').textContent = formatDateLong(currentDate);
    document.getElementById('date-picker').value = currentDate;
    document.getElementById('jump-today-btn').classList.toggle('hidden', currentDate === today);

    const day = state.days[currentDate] || { tasks: [], reflection: '', win: '', tomorrow: '', mood: '' };
    const tasks = day.tasks || [];

    // Summary stats
    const activeTasks = tasks.filter(t => t.status !== 'deferred');
    const plannedMin = activeTasks.reduce((sum, t) => sum + (Number(t.plannedMin) || 0), 0);
    const extendedMin = activeTasks.reduce((sum, t) => sum + (Number(t.extendedMin) || 0), 0);
    const extendCount = activeTasks.reduce((sum, t) => sum + ((t.extensions || []).length), 0);
    const totalBudget = plannedMin + extendedMin;
    const doneTasks = activeTasks.filter(t => t.status === 'done');
    const completedMin = doneTasks.reduce((sum, t) => sum + taskBudgetMin(t), 0);
    const pct = activeTasks.length ? Math.round((doneTasks.length / activeTasks.length) * 100) : 0;

    document.getElementById('stat-planned').textContent = formatDuration(plannedMin);
    document.getElementById('stat-task-count').textContent = `${doneTasks.length}/${activeTasks.length} tasks done`;
    document.getElementById('stat-extended').textContent = `+${formatDuration(extendedMin)}`;
    document.getElementById('stat-extend-count').textContent = `${extendCount} extension${extendCount === 1 ? '' : 's'}`;
    document.getElementById('stat-completed').textContent = formatDuration(completedMin);
    document.getElementById('stat-total-budget').textContent = `of ${formatDuration(totalBudget)} total`;
    document.getElementById('stat-pct').textContent = `${pct}%`;
    document.getElementById('stat-progress-bar').style.width = `${pct}%`;

    // Filter counts
    const cAll = tasks.length;
    const cActive = tasks.filter(t => t.status === 'todo' || t.status === 'in_progress').length;
    const cDone = tasks.filter(t => t.status === 'done').length;
    const cDeferred = tasks.filter(t => t.status === 'deferred').length;
    document.getElementById('count-all').textContent = cAll;
    document.getElementById('count-active').textContent = cActive;
    document.getElementById('count-done').textContent = cDone;
    document.getElementById('count-deferred').textContent = cDeferred;
    document.querySelectorAll('.filter-pills[aria-label="Filter tasks"] .pill').forEach(p => {
      p.classList.toggle('active', p.dataset.filter === taskFilter);
    });

    const remainingMin = activeTasks
      .filter(t => t.status !== 'done')
      .reduce((sum, t) => sum + taskBudgetMin(t), 0);
    document.getElementById('remaining-summary').textContent =
      cActive > 0 ? `${formatDuration(remainingMin)} remaining` : (cAll > 0 ? 'All done for this day! 🎉' : '');

    // Filtered list
    let visible = tasks.slice();
    if (taskFilter === 'active') visible = visible.filter(t => t.status === 'todo' || t.status === 'in_progress');
    if (taskFilter === 'done') visible = visible.filter(t => t.status === 'done');
    if (taskFilter === 'deferred') visible = visible.filter(t => t.status === 'deferred');

    // Sort: running first, then todo/in_progress, then done, then deferred
    const order = { in_progress: 1, todo: 2, done: 3, deferred: 4 };
    visible.sort((a, b) => {
      if (Boolean(a.startedAt) !== Boolean(b.startedAt)) return a.startedAt ? -1 : 1;
      return (order[a.status] || 5) - (order[b.status] || 5);
    });

    const listEl = document.getElementById('task-list');
    if (visible.length === 0) {
      const emptyMsg = cAll === 0
        ? { icon: '📝', title: 'No tasks planned yet', sub: 'Add a task above with your estimated time — or load a routine from Templates.' }
        : { icon: '✨', title: 'Nothing in this filter', sub: 'Try switching back to All to see your tasks.' };
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">${emptyMsg.icon}</div>
          <h3>${emptyMsg.title}</h3>
          <p>${emptyMsg.sub}</p>
        </div>`;
    } else {
      listEl.innerHTML = visible.map(t => renderTaskCard(t)).join('');
    }

    // Reflection fields (avoid overwriting while typing)
    const refText = document.getElementById('reflection-text');
    const refWin = document.getElementById('reflection-win');
    const refTom = document.getElementById('reflection-tomorrow');
    if (document.activeElement !== refText) refText.value = day.reflection || '';
    if (document.activeElement !== refWin) refWin.value = day.win || '';
    if (document.activeElement !== refTom) refTom.value = day.tomorrow || '';
    document.querySelectorAll('.mood-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mood === (day.mood || ''));
    });

    updateActiveTimerBar();
  }

  function renderTaskCard(t) {
    const budgetMin = taskBudgetMin(t);
    const budgetSec = budgetMin * 60;
    const elapsedSec = taskLiveElapsedSec(t);
    const remainingSec = budgetSec - elapsedSec;
    const isRunning = Boolean(t.startedAt);
    const isOvertime = t.status !== 'done' && elapsedSec > budgetSec && budgetSec > 0;
    const pct = budgetSec > 0 ? Math.min(100, Math.round((elapsedSec / budgetSec) * 100)) : 0;

    const cardClasses = ['task-card'];
    if (isRunning) cardClasses.push('running');
    if (isOvertime) cardClasses.push('overtime');
    if (t.status === 'done') cardClasses.push('done');
    if (t.status === 'deferred') cardClasses.push('deferred');

    const extCount = (t.extensions || []).length;
    const latestExt = extCount > 0 ? t.extensions[extCount - 1] : null;
    const extDetailText = latestExt
      ? t.extensions.map(e => `+${formatDuration(e.minutes)}${e.reason ? ` (${e.reason})` : ''}${e.note ? ` — ${e.note}` : ''}`).join(' · ')
      : '';

    let timerPill = '';
    if (isRunning || elapsedSec > 0) {
      const label = isOvertime
        ? `${formatClock(elapsedSec - budgetSec)} over`
        : `${formatClock(remainingSec)} left`;
      timerPill = `<span class="live-timer-pill ${isOvertime ? 'overtime' : ''}" data-timer-pill="${t.id}">${label}</span>`;
    }

    return `
      <article class="${cardClasses.join(' ')}" data-task-id="${t.id}">
        <div class="task-main">
          <button
            type="button"
            class="task-check ${t.status === 'done' ? 'checked' : ''}"
            data-action="toggle-done"
            data-id="${t.id}"
            aria-label="${t.status === 'done' ? 'Mark as not done' : 'Mark as done'}"
          >
            ${t.status === 'done' ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
          </button>
          <div class="task-body">
            <div class="task-title-row">
              <span class="task-title">${escapeHtml(t.title)}</span>
            </div>
            ${t.notes ? `<p class="task-notes">${escapeHtml(t.notes)}</p>` : ''}
            <div class="task-badges">
              <span class="badge ${catClass(t.category)}">${escapeHtml(t.category)}</span>
              ${t.priority === 'high' ? '<span class="badge prio-high">High</span>' : ''}
              ${t.priority === 'low' ? '<span class="badge prio-low">Low</span>' : ''}
              <span class="badge badge-time">Planned: ${formatDuration(t.plannedMin)}</span>
              ${t.extendedMin > 0 ? `<span class="badge badge-extended">+${formatDuration(t.extendedMin)} ext</span>` : ''}
              ${t.status === 'done' ? '<span class="badge badge-done">Done</span>' : ''}
              ${t.status === 'deferred' ? '<span class="badge badge-deferred">Moved to next day</span>' : ''}
            </div>
            ${(elapsedSec > 0 || t.status === 'done') ? `
              <div class="task-progress">
                <div class="task-progress-fill ${isOvertime ? 'overtime' : (t.status === 'done' ? 'done' : '')}"
                     data-progress-fill="${t.id}"
                     style="width: ${t.status === 'done' ? 100 : pct}%"></div>
              </div>` : ''}
          </div>
        </div>

        ${extDetailText ? `<div class="ext-note-line">Extended: ${escapeHtml(extDetailText)}</div>` : ''}

        <div class="task-footer">
          <div class="task-time-detail">
            <span>Total budget: <strong>${formatDuration(budgetMin)}</strong></span>
            ${elapsedSec > 0 ? `<span data-elapsed-text="${t.id}">· Spent: ${formatClock(elapsedSec)}</span>` : ''}
            ${timerPill}
          </div>
          <div class="task-actions">
            ${t.status !== 'done' && t.status !== 'deferred' ? `
              <button type="button" class="btn btn-xs ${isRunning ? 'btn-primary' : 'btn-secondary'}" data-action="toggle-timer" data-id="${t.id}">
                ${isRunning ? 'Pause' : (elapsedSec > 0 ? 'Resume' : 'Start')}
              </button>
              <button type="button" class="btn btn-xs btn-amber-outline" data-action="extend" data-id="${t.id}">+ Extend</button>
              <button type="button" class="btn btn-xs btn-ghost" data-action="move-tomorrow" data-id="${t.id}" title="Move to next day">Move →</button>
            ` : ''}
            <button type="button" class="btn btn-xs btn-ghost" data-action="edit" data-id="${t.id}">Edit</button>
          </div>
        </div>
      </article>
    `;
  }

  // ---------- Task Actions ----------
  function addTask({ title, plannedMin, category, priority, dateKey = currentDate, notes = '' }) {
    const day = ensureDay(dateKey);
    const task = {
      id: uid(),
      title: title.trim(),
      category: category || state.settings.defaultCategory || 'Work',
      priority: priority || 'medium',
      plannedMin: Math.max(5, Math.min(720, Math.round(plannedMin || 60))),
      extendedMin: 0,
      extensions: [],
      status: 'todo',
      notes: notes.trim(),
      elapsedSec: 0,
      startedAt: null,
      notifiedTimeUp: false,
      createdAt: new Date().toISOString(),
      completedAt: null
    };
    day.tasks.push(task);
    day.updatedAt = new Date().toISOString();
    saveState();
    if (activeView === 'today' && dateKey === currentDate) renderToday();
    return task;
  }

  function pauseRunningTimer(exceptTaskId = null) {
    const running = findRunningTask();
    if (running && running.task.id !== exceptTaskId) {
      running.task.elapsedSec = taskLiveElapsedSec(running.task);
      running.task.startedAt = null;
      return true;
    }
    return false;
  }

  function toggleTaskTimer(dateKey, taskId) {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    if (task.startedAt) {
      task.elapsedSec = taskLiveElapsedSec(task);
      task.startedAt = null;
      saveState();
      renderToday();
    } else {
      pauseRunningTimer(taskId);
      task.startedAt = Date.now();
      if (task.status === 'todo') task.status = 'in_progress';
      saveState();
      renderToday();
      toast(`Timer started for "${task.title}"`);
    }
  }

  function toggleTaskDone(dateKey, taskId) {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    if (task.status === 'done') {
      task.status = task.elapsedSec > 0 ? 'in_progress' : 'todo';
      task.completedAt = null;
    } else {
      if (task.startedAt) {
        task.elapsedSec = taskLiveElapsedSec(task);
        task.startedAt = null;
      }
      task.status = 'done';
      task.completedAt = new Date().toISOString();
      toast(`Completed "${task.title}"`, 'success');
    }
    ensureDay(dateKey).updatedAt = new Date().toISOString();
    saveState();
    renderToday();
  }

  function extendTask(dateKey, taskId, minutes, reason = '', note = '') {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    const mins = Math.max(1, Math.min(480, Math.round(Number(minutes) || 0)));
    if (!mins) return;
    task.extendedMin = (Number(task.extendedMin) || 0) + mins;
    if (!Array.isArray(task.extensions)) task.extensions = [];
    task.extensions.push({
      minutes: mins,
      reason: reason || '',
      note: note.trim(),
      at: new Date().toISOString()
    });
    task.notifiedTimeUp = false;
    ensureDay(dateKey).updatedAt = new Date().toISOString();
    saveState();
    renderToday();
    toast(`Extended "${task.title}" by +${formatDuration(mins)}`, 'info');
  }

  function moveTaskToTomorrow(dateKey, taskId) {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    if (task.startedAt) {
      task.elapsedSec = taskLiveElapsedSec(task);
      task.startedAt = null;
    }
    const nextDate = addDays(dateKey, 1);
    task.status = 'deferred';
    ensureDay(dateKey).updatedAt = new Date().toISOString();
    addTask({
      title: task.title,
      plannedMin: task.plannedMin,
      category: task.category,
      priority: task.priority,
      dateKey: nextDate,
      notes: task.notes ? task.notes : ''
    });
    saveState();
    renderToday();
    toast(`Moved "${task.title}" to ${formatDateShort(nextDate)}`);
  }

  async function rolloverUnfinished() {
    const day = state.days[currentDate];
    if (!day) return toast('No tasks to roll over.');
    const pending = day.tasks.filter(t => t.status === 'todo' || t.status === 'in_progress');
    if (pending.length === 0) return toast('No unfinished tasks to roll over.');
    const nextDate = addDays(currentDate, 1);
    const ok = await confirmDialog({
      title: 'Roll over unfinished tasks?',
      message: `Move ${pending.length} unfinished task${pending.length === 1 ? '' : 's'} to ${formatDateShort(nextDate)}? They will be marked as "Moved" on this day.`,
      okLabel: `Move ${pending.length} task${pending.length === 1 ? '' : 's'}`
    });
    if (!ok) return;
    pending.forEach(t => {
      if (t.startedAt) {
        t.elapsedSec = taskLiveElapsedSec(t);
        t.startedAt = null;
      }
      t.status = 'deferred';
      addTask({
        title: t.title,
        plannedMin: t.plannedMin,
        category: t.category,
        priority: t.priority,
        dateKey: nextDate,
        notes: t.notes || ''
      });
    });
    saveState();
    renderToday();
    toast(`Rolled over ${pending.length} task${pending.length === 1 ? '' : 's'} to ${formatDateShort(nextDate)}`, 'success');
  }

  // ---------- Extend Modal ----------
  function openExtendModal(dateKey, taskId) {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    extendTarget = { dateKey, taskId };
    selectedExtReason = '';
    document.getElementById('extend-task-name').textContent = task.title;
    document.getElementById('extend-custom-min').value = '15';
    document.getElementById('extend-note-input').value = '';
    document.querySelectorAll('#modal-extend [data-ext]').forEach(c => {
      c.classList.toggle('active', c.dataset.ext === '15');
    });
    document.querySelectorAll('#modal-extend [data-reason]').forEach(c => {
      c.classList.remove('active');
    });
    const histEl = document.getElementById('extend-history-box');
    const exts = task.extensions || [];
    if (exts.length > 0) {
      histEl.innerHTML = `<div class="field-label">Previous extensions</div>` +
        exts.map(e => `
          <div class="ext-history-item">
            <span><strong>+${formatDuration(e.minutes)}</strong>${e.reason ? ` · ${escapeHtml(e.reason)}` : ''}${e.note ? ` — ${escapeHtml(e.note)}` : ''}</span>
            <span>${new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          </div>`).join('');
    } else {
      histEl.innerHTML = '';
    }
    updateExtendPreview();
    openModal('modal-extend');
  }

  function updateExtendPreview() {
    if (!extendTarget) return;
    const task = findTask(extendTarget.dateKey, extendTarget.taskId);
    if (!task) return;
    const addMin = Math.max(0, Number(document.getElementById('extend-custom-min').value) || 0);
    const curTotal = taskBudgetMin(task);
    document.getElementById('extend-preview').textContent =
      `Current: ${formatDuration(curTotal)}  +  ${formatDuration(addMin)}  →  New total: ${formatDuration(curTotal + addMin)}`;
  }

  // ---------- Edit Task Modal ----------
  function openEditModal(dateKey, taskId) {
    const task = findTask(dateKey, taskId);
    if (!task) return;
    editTarget = { dateKey, taskId };
    document.getElementById('edit-task-title').value = task.title;
    document.getElementById('edit-task-planned').value = task.plannedMin;
    document.getElementById('edit-task-status').value = task.status;
    document.getElementById('edit-task-category').value = task.category;
    document.getElementById('edit-task-priority').value = task.priority;
    document.getElementById('edit-task-notes').value = task.notes || '';
    openModal('modal-edit-task');
  }

  // ---------- Templates Modal ----------
  function openTemplatesModal() {
    renderTemplatesList();
    openModal('modal-templates');
  }

  function renderTemplatesList() {
    const el = document.getElementById('template-list');
    if (!state.templates || state.templates.length === 0) {
      el.innerHTML = `<div class="empty-state"><p>No templates saved yet. Add one above!</p></div>`;
      return;
    }
    el.innerHTML = state.templates.map(tpl => `
      <div class="template-item">
        <div class="template-item-info">
          <strong>${escapeHtml(tpl.title)}</strong>
          <span>${escapeHtml(tpl.category)} · ${formatDuration(tpl.durationMin)}</span>
        </div>
        <div class="template-item-actions">
          <button type="button" class="btn btn-xs btn-primary" data-tpl-add="${tpl.id}">+ Add</button>
          <button type="button" class="btn btn-xs btn-ghost" data-tpl-del="${tpl.id}" aria-label="Delete template">Delete</button>
        </div>
      </div>
    `).join('');
  }

  // ---------- Live Timer Tick ----------
  function updateActiveTimerBar() {
    const running = findRunningTask();
    const bar = document.getElementById('active-timer-bar');
    if (!running) {
      bar.classList.add('hidden');
      document.title = 'Daylog — Daily Task & Time Tracker';
      return;
    }
    const { dateKey, task } = running;
    const budgetSec = taskBudgetMin(task) * 60;
    const elapsedSec = taskLiveElapsedSec(task);
    const remainingSec = budgetSec - elapsedSec;
    const isOvertime = elapsedSec > budgetSec && budgetSec > 0;

    bar.classList.remove('hidden');
    bar.classList.toggle('overtime', isOvertime);
    document.getElementById('timer-bar-title').textContent = task.title;
    document.getElementById('timer-bar-date').textContent = dateKey === todayKey() ? '' : `(${formatDateShort(dateKey)})`;
    const clockStr = isOvertime ? `${formatClock(elapsedSec - budgetSec)} over` : formatClock(remainingSec);
    document.getElementById('timer-bar-clock').textContent = clockStr;
    document.getElementById('timer-bar-toggle').textContent = 'Pause';
    document.getElementById('timer-bar-dot').classList.remove('paused');
    document.title = `${isOvertime ? '⚠ ' : '⏱ '}${clockStr} — ${task.title}`;

    // Update inline card timer elements without full re-render
    if (activeView === 'today' && dateKey === currentDate) {
      const pill = document.querySelector(`[data-timer-pill="${task.id}"]`);
      if (pill) {
        pill.textContent = isOvertime ? `${formatClock(elapsedSec - budgetSec)} over` : `${formatClock(remainingSec)} left`;
        pill.classList.toggle('overtime', isOvertime);
      }
      const elapsedEl = document.querySelector(`[data-elapsed-text="${task.id}"]`);
      if (elapsedEl) elapsedEl.textContent = `· Spent: ${formatClock(elapsedSec)}`;
      const fillEl = document.querySelector(`[data-progress-fill="${task.id}"]`);
      if (fillEl && budgetSec > 0) {
        fillEl.style.width = `${Math.min(100, Math.round((elapsedSec / budgetSec) * 100))}%`;
        fillEl.classList.toggle('overtime', isOvertime);
      }
      const card = document.querySelector(`.task-card[data-task-id="${task.id}"]`);
      if (card) card.classList.toggle('overtime', isOvertime);
    }

    // Trigger time's up alert once per budget
    if (isOvertime && !task.notifiedTimeUp) {
      task.notifiedTimeUp = true;
      saveState({ skipSync: true });
      playChime();
      sendNotification("Daylog — Time's up!", `"${task.title}" reached its planned time.`);
      timeUpTarget = { dateKey, taskId: task.id };
      document.getElementById('time-up-task-name').textContent = task.title;
      openModal('modal-time-up');
    }
  }

  function startTimerLoop() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(updateActiveTimerBar, 1000);
    updateActiveTimerBar();
  }

  // ---------- Reflection Auto-save ----------
  function scheduleReflectionSave() {
    const badge = document.getElementById('reflection-save-status');
    badge.textContent = 'Saving…';
    badge.classList.add('saving');
    if (reflectionSaveTimer) clearTimeout(reflectionSaveTimer);
    reflectionSaveTimer = setTimeout(() => {
      const day = ensureDay(currentDate);
      day.reflection = document.getElementById('reflection-text').value;
      day.win = document.getElementById('reflection-win').value;
      day.tomorrow = document.getElementById('reflection-tomorrow').value;
      day.updatedAt = new Date().toISOString();
      saveState();
      badge.textContent = 'Saved ✓';
      badge.classList.remove('saving');
    }, 350);
  }

  function buildDayMarkdown(dateKey) {
    const day = state.days[dateKey] || { tasks: [], reflection: '', win: '', tomorrow: '', mood: '' };
    const tasks = day.tasks || [];
    const active = tasks.filter(t => t.status !== 'deferred');
    const planned = active.reduce((s, t) => s + (Number(t.plannedMin) || 0), 0);
    const extended = active.reduce((s, t) => s + (Number(t.extendedMin) || 0), 0);
    const doneCount = active.filter(t => t.status === 'done').length;
    const moodInfo = day.mood && MOODS[day.mood] ? `${MOODS[day.mood].emoji} ${MOODS[day.mood].label}` : '—';

    const lines = [
      `## ${formatDateLong(dateKey)} (${formatWeekday(dateKey)})`,
      `**Summary:** ${doneCount}/${active.length} tasks done · Planned ${formatDuration(planned)} · Extended +${formatDuration(extended)} · Mood: ${moodInfo}`,
      ''
    ];
    if (tasks.length) {
      lines.push('### Tasks');
      tasks.forEach(t => {
        const mark = t.status === 'done' ? 'x' : (t.status === 'deferred' ? '>' : ' ');
        const ext = t.extendedMin > 0 ? ` (+${formatDuration(t.extendedMin)} ext)` : '';
        lines.push(`- [${mark}] **${t.title}** — ${t.category} · Planned ${formatDuration(t.plannedMin)}${ext}`);
        (t.extensions || []).forEach(e => {
          lines.push(`  - Extended +${formatDuration(e.minutes)}${e.reason ? ` (${e.reason})` : ''}${e.note ? `: ${e.note}` : ''}`);
        });
      });
      lines.push('');
    }
    if ((day.reflection || '').trim()) {
      lines.push('### How my day went', day.reflection.trim(), '');
    }
    if ((day.win || '').trim()) lines.push(`**Key win:** ${day.win.trim()}`);
    if ((day.tomorrow || '').trim()) lines.push(`**Tomorrow's focus:** ${day.tomorrow.trim()}`);
    return lines.join('\n').trim();
  }

  // ---------- History View ----------
  function renderHistory() {
    const loggedKeys = Object.keys(state.days).filter(k => dayHasContent(state.days[k])).sort().reverse();
    document.getElementById('history-subtitle').textContent =
      `${loggedKeys.length} day${loggedKeys.length === 1 ? '' : 's'} in your track record.`;

    renderCalendar();
    renderHistoryDayDetail(selectedHistoryDate);
    renderHistoryFeed(loggedKeys);
  }

  function renderCalendar() {
    const label = new Date(calYear, calMonth, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    document.getElementById('cal-month-label').textContent = label;
    const grid = document.getElementById('calendar-grid');
    const firstDay = new Date(calYear, calMonth, 1).getDay();
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const today = todayKey();

    let html = '';
    for (let i = 0; i < firstDay; i++) {
      html += `<div class="cal-day empty-pad"></div>`;
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${calYear}-${pad(calMonth + 1)}-${pad(d)}`;
      const day = state.days[key];
      const has = dayHasContent(day);
      let levelClass = '';
      let meta = '';
      if (has) {
        const active = (day.tasks || []).filter(t => t.status !== 'deferred');
        const done = active.filter(t => t.status === 'done').length;
        const pct = active.length ? Math.round((done / active.length) * 100) : -1;
        if (pct >= 80) levelClass = 'level-high';
        else if (pct >= 40) levelClass = 'level-mid';
        else levelClass = 'level-low';
        const moodEmoji = day.mood && MOODS[day.mood] ? MOODS[day.mood].emoji : '';
        meta = `${moodEmoji || (active.length ? `${done}/${active.length}` : '📝')}`;
      }
      const cls = ['cal-day', levelClass];
      if (key === today) cls.push('today');
      if (key === selectedHistoryDate) cls.push('selected');
      html += `
        <button type="button" class="${cls.join(' ')}" data-cal-date="${key}">
          <span class="cal-num">${d}</span>
          <span class="cal-meta">${meta}</span>
        </button>`;
    }
    grid.innerHTML = html;
  }

  function renderHistoryDayDetail(dateKey) {
    const el = document.getElementById('history-day-detail');
    const day = state.days[dateKey];
    if (!dayHasContent(day)) {
      el.innerHTML = `
        <div class="detail-head">
          <div>
            <h3 class="section-title">${formatDateLong(dateKey)}</h3>
            <p class="section-sub">${formatWeekday(dateKey)}</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-open-day="${dateKey}">Open Day</button>
        </div>
        <div class="empty-state">
          <div class="empty-state-icon">🗓️</div>
          <h3>No log for this day</h3>
          <p>Click "Open Day" to add tasks or a reflection.</p>
        </div>`;
      return;
    }

    const tasks = day.tasks || [];
    const active = tasks.filter(t => t.status !== 'deferred');
    const doneCount = active.filter(t => t.status === 'done').length;
    const planned = active.reduce((s, t) => s + (Number(t.plannedMin) || 0), 0);
    const extended = active.reduce((s, t) => s + (Number(t.extendedMin) || 0), 0);
    const moodInfo = day.mood && MOODS[day.mood] ? `${MOODS[day.mood].emoji} ${MOODS[day.mood].label}` : '';

    el.innerHTML = `
      <div class="detail-head">
        <div>
          <h3 class="section-title">${formatDateLong(dateKey)}</h3>
          <p class="section-sub">${formatWeekday(dateKey)}${moodInfo ? ` · ${moodInfo}` : ''}</p>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-open-day="${dateKey}">Edit Day</button>
      </div>

      <div class="detail-stats">
        <span class="badge badge-done">${doneCount}/${active.length} done</span>
        <span class="badge badge-time">Planned ${formatDuration(planned)}</span>
        ${extended > 0 ? `<span class="badge badge-extended">+${formatDuration(extended)} ext</span>` : ''}
      </div>

      ${(day.reflection || '').trim() ? `<div class="detail-reflection">${escapeHtml(day.reflection)}</div>` : ''}
      ${(day.win || '').trim() ? `<div class="section-sub"><strong>Win:</strong> ${escapeHtml(day.win)}</div>` : ''}
      ${(day.tomorrow || '').trim() ? `<div class="section-sub"><strong>Next focus:</strong> ${escapeHtml(day.tomorrow)}</div>` : ''}

      <div class="detail-tasks">
        ${tasks.map(t => `
          <div class="detail-task-row">
            <div class="detail-task-left">
              <span>${t.status === 'done' ? '✅' : (t.status === 'deferred' ? '↪️' : '⬜')}</span>
              <div>
                <div style="${t.status === 'done' ? 'text-decoration:line-through;color:var(--text-muted)' : ''}">${escapeHtml(t.title)}</div>
                ${(t.extensions || []).length ? `<div class="section-sub" style="color:var(--amber)">${t.extensions.map(e => `+${formatDuration(e.minutes)}${e.reason ? ` (${escapeHtml(e.reason)})` : ''}`).join(', ')}</div>` : ''}
              </div>
            </div>
            <div class="detail-task-time">${formatDuration(t.plannedMin)}${t.extendedMin > 0 ? ` +${formatDuration(t.extendedMin)}` : ''}</div>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderHistoryFeed(loggedKeys) {
    const query = (document.getElementById('history-search').value || '').trim().toLowerCase();
    const moodFilter = document.getElementById('history-mood-filter').value;
    const catFilter = document.getElementById('history-category-filter').value;

    const filtered = loggedKeys.filter(key => {
      const day = state.days[key];
      if (moodFilter !== 'all' && day.mood !== moodFilter) return false;
      if (catFilter !== 'all' && !(day.tasks || []).some(t => t.category === catFilter)) return false;
      if (query) {
        const hay = [
          key,
          day.reflection || '',
          day.win || '',
          day.tomorrow || '',
          ...(day.tasks || []).flatMap(t => [
            t.title, t.notes || '', t.category,
            ...(t.extensions || []).map(e => `${e.reason} ${e.note}`)
          ])
        ].join(' ').toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    document.getElementById('feed-count').textContent = `${filtered.length} day${filtered.length === 1 ? '' : 's'}`;
    const feed = document.getElementById('history-feed');
    if (filtered.length === 0) {
      feed.innerHTML = `<div class="empty-state"><h3>No matching days</h3><p>Start logging today or adjust your search filters.</p></div>`;
      return;
    }
    feed.innerHTML = filtered.slice(0, 60).map(key => {
      const day = state.days[key];
      const active = (day.tasks || []).filter(t => t.status !== 'deferred');
      const done = active.filter(t => t.status === 'done').length;
      const planned = active.reduce((s, t) => s + (Number(t.plannedMin) || 0), 0);
      const extended = active.reduce((s, t) => s + (Number(t.extendedMin) || 0), 0);
      const mood = day.mood && MOODS[day.mood] ? `${MOODS[day.mood].emoji} ${MOODS[day.mood].label}` : '';
      return `
        <article class="card feed-card" data-feed-date="${key}">
          <div class="feed-card-head">
            <span class="feed-date">${formatDateShort(key)} · <span class="muted">${key}</span></span>
            <div class="detail-stats">
              ${mood ? `<span class="badge cat-personal">${mood}</span>` : ''}
              <span class="badge badge-done">${done}/${active.length} done</span>
              <span class="badge badge-time">${formatDuration(planned)}</span>
              ${extended > 0 ? `<span class="badge badge-extended">+${formatDuration(extended)}</span>` : ''}
            </div>
          </div>
          ${(day.reflection || '').trim() ? `<p class="feed-text">${escapeHtml(day.reflection)}</p>` : ''}
          ${(day.win || '').trim() ? `<div class="section-sub"><strong>Key win:</strong> ${escapeHtml(day.win)}</div>` : ''}
        </article>`;
    }).join('');
  }

  // ---------- Insights View ----------
  function computeStreak() {
    const today = todayKey();
    let cursor = today;
    if (!dayIsLoggedForStreak(state.days[cursor])) {
      cursor = addDays(today, -1);
    }
    let streak = 0;
    while (dayIsLoggedForStreak(state.days[cursor])) {
      streak++;
      cursor = addDays(cursor, -1);
    }
    return streak;
  }

  function dayIsLoggedForStreak(day) {
    if (!day) return false;
    const hasDone = (day.tasks || []).some(t => t.status === 'done');
    const hasReflection = Boolean((day.reflection || '').trim());
    return hasDone || hasReflection;
  }

  function renderInsights() {
    document.querySelectorAll('#insights-range-pills .pill').forEach(p => {
      p.classList.toggle('active', p.dataset.range === insightsRange);
    });

    const today = todayKey();
    const allKeys = Object.keys(state.days).filter(k => dayHasContent(state.days[k])).sort();
    let keys = allKeys;
    if (insightsRange !== 'all') {
      const cutoff = addDays(today, -(Number(insightsRange) - 1));
      keys = allKeys.filter(k => k >= cutoff && k <= today);
    }

    let totalTasks = 0, doneTasks = 0, plannedMin = 0, extendedMin = 0;
    const catTotals = {};
    const reasonTotals = {};
    const moodCounts = { great: 0, good: 0, okay: 0, low: 0, rough: 0 };

    keys.forEach(k => {
      const day = state.days[k];
      if (day.mood && moodCounts[day.mood] !== undefined) moodCounts[day.mood]++;
      (day.tasks || []).forEach(t => {
        if (t.status === 'deferred') return;
        totalTasks++;
        if (t.status === 'done') doneTasks++;
        const p = Number(t.plannedMin) || 0;
        const e = Number(t.extendedMin) || 0;
        plannedMin += p;
        extendedMin += e;
        catTotals[t.category] = (catTotals[t.category] || 0) + (p + e);
        (t.extensions || []).forEach(ex => {
          const r = (ex.reason || '').trim() || 'Unspecified';
          reasonTotals[r] = (reasonTotals[r] || 0) + (Number(ex.minutes) || 0);
        });
      });
    });

    const totalBudget = plannedMin + extendedMin;
    const completionRate = totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0;
    const accuracy = totalBudget > 0 ? Math.round((plannedMin / totalBudget) * 100) : 100;
    const streak = computeStreak();

    document.getElementById('insights-kpis').innerHTML = `
      <div class="stat-card"><div class="stat-label">Current Streak</div><div class="stat-value">${streak} day${streak === 1 ? '' : 's'}</div><div class="stat-sub">Done task or reflection</div></div>
      <div class="stat-card"><div class="stat-label">Days Logged</div><div class="stat-value">${keys.length}</div><div class="stat-sub">${allKeys.length} all time</div></div>
      <div class="stat-card stat-emerald"><div class="stat-label">Completion Rate</div><div class="stat-value">${completionRate}%</div><div class="stat-sub">${doneTasks}/${totalTasks} tasks done</div></div>
      <div class="stat-card"><div class="stat-label">Total Time Budget</div><div class="stat-value">${formatDuration(totalBudget)}</div><div class="stat-sub">Planned ${formatDuration(plannedMin)}</div></div>
      <div class="stat-card stat-amber"><div class="stat-label">Total Extended</div><div class="stat-value">+${formatDuration(extendedMin)}</div><div class="stat-sub">Added beyond plan</div></div>
      <div class="stat-card"><div class="stat-label">Estimate Accuracy</div><div class="stat-value">${accuracy}%</div><div class="stat-sub">Planned ÷ Total time</div></div>
    `;

    renderDailyHoursChart(keys);
    renderHeatmap();
    renderBarList('chart-categories', catTotals, false, 'No task data in this range.');
    renderBarList('chart-reasons', reasonTotals, true, 'No time extensions in this range — nice estimating!');
    renderMoodDist(moodCounts);
  }

  function renderDailyHoursChart(keys) {
    const container = document.getElementById('chart-daily-hours');
    const today = todayKey();
    const numDays = insightsRange === '7' ? 7 : (insightsRange === '30' ? 14 : Math.min(21, Math.max(7, keys.length)));
    const plotKeys = [];
    if (insightsRange === 'all' && keys.length > 0) {
      plotKeys.push(...keys.slice(-numDays));
    } else {
      for (let i = numDays - 1; i >= 0; i--) plotKeys.push(addDays(today, -i));
    }

    const data = plotKeys.map(k => {
      const day = state.days[k];
      const active = (day && day.tasks ? day.tasks : []).filter(t => t.status !== 'deferred');
      const p = active.reduce((s, t) => s + (Number(t.plannedMin) || 0), 0) / 60;
      const e = active.reduce((s, t) => s + (Number(t.extendedMin) || 0), 0) / 60;
      return { key: k, label: parseDateKey(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), p, e, total: p + e };
    });

    const maxVal = Math.max(2, ...data.map(d => d.total));
    const W = 720, H = 210, padL = 36, padR = 12, padT = 16, padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const step = innerW / Math.max(1, data.length);
    const barW = Math.min(34, step * 0.62);

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const val = (maxVal / 4) * i;
      const y = padT + innerH - (val / maxVal) * innerH;
      grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />`;
      grid += `<text x="${padL - 6}" y="${y + 4}" text-anchor="end" fill="var(--text-muted)" font-size="10">${val.toFixed(val % 1 === 0 ? 0 : 1)}h</text>`;
    }

    let bars = '';
    data.forEach((d, i) => {
      const x = padL + i * step + (step - barW) / 2;
      const pH = (d.p / maxVal) * innerH;
      const eH = (d.e / maxVal) * innerH;
      const pY = padT + innerH - pH;
      const eY = pY - eH;
      if (d.p > 0) bars += `<rect x="${x}" y="${pY}" width="${barW}" height="${pH}" rx="3" fill="var(--primary)"><title>${d.key}: Planned ${d.p.toFixed(1)}h, Extended ${d.e.toFixed(1)}h</title></rect>`;
      if (d.e > 0) bars += `<rect x="${x}" y="${eY}" width="${barW}" height="${eH}" rx="3" fill="var(--amber)"><title>${d.key}: Extended +${d.e.toFixed(1)}h</title></rect>`;
      const showLabel = data.length <= 14 || i % 2 === 0;
      if (showLabel) {
        const shortLbl = d.key.slice(5);
        bars += `<text x="${x + barW / 2}" y="${H - 12}" text-anchor="middle" fill="var(--text-muted)" font-size="10">${shortLbl}</text>`;
      }
    });

    container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Planned vs Extended hours chart">${grid}${bars}</svg>`;
  }

  function renderHeatmap() {
    const wrap = document.getElementById('chart-heatmap');
    const today = parseDateKey(todayKey());
    const start = new Date(today);
    start.setDate(start.getDate() - 83); // 12 weeks = 84 days
    // Align to Sunday
    start.setDate(start.getDate() - start.getDay());
    const cells = [];
    const cursor = new Date(start);
    while (cursor <= today) {
      const key = toDateKey(cursor);
      const day = state.days[key];
      let lvl = '';
      let title = `${key}: no entry`;
      if (dayHasContent(day)) {
        const active = (day.tasks || []).filter(t => t.status !== 'deferred');
        const done = active.filter(t => t.status === 'done').length;
        const pct = active.length ? Math.round((done / active.length) * 100) : 0;
        if (pct >= 85) lvl = 'l4';
        else if (pct >= 60) lvl = 'l3';
        else if (pct >= 30) lvl = 'l2';
        else lvl = 'l1';
        title = `${key}: ${done}/${active.length} tasks done${day.mood && MOODS[day.mood] ? ` · ${MOODS[day.mood].label}` : ''}`;
      }
      cells.push(`<div class="hm-cell ${lvl}" title="${escapeHtml(title)}"></div>`);
      cursor.setDate(cursor.getDate() + 1);
    }
    wrap.innerHTML = `<div class="heatmap-grid">${cells.join('')}</div>`;
  }

  function renderBarList(elId, totalsMap, isAmber, emptyMsg) {
    const el = document.getElementById(elId);
    const entries = Object.entries(totalsMap).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      el.innerHTML = `<p class="section-sub">${emptyMsg}</p>`;
      return;
    }
    const max = entries[0][1] || 1;
    el.innerHTML = entries.map(([label, mins]) => `
      <div class="bar-item">
        <div class="bar-item-head">
          <span>${escapeHtml(label)}</span>
          <span class="bar-item-val">${formatDuration(mins)}</span>
        </div>
        <div class="bar-track">
          <div class="bar-fill ${isAmber ? 'amber' : ''}" style="width: ${Math.max(4, Math.round((mins / max) * 100))}%"></div>
        </div>
      </div>
    `).join('');
  }

  function renderMoodDist(counts) {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    document.getElementById('chart-moods').innerHTML = Object.entries(MOODS).map(([k, info]) => {
      const c = counts[k] || 0;
      const pct = total ? Math.round((c / total) * 100) : 0;
      return `
        <div class="mood-dist-item">
          <div class="mood-dist-emoji">${info.emoji}</div>
          <div class="mood-dist-label">${info.label}</div>
          <div class="mood-dist-count">${c}</div>
          <div class="mood-dist-pct">${pct}%</div>
        </div>`;
    }).join('');
  }

  // ---------- Settings View ----------
  function renderSettings() {
    document.getElementById('setting-theme').value = state.settings.theme || 'system';
    document.getElementById('setting-default-duration').value = String(state.settings.defaultDuration || 60);
    document.getElementById('setting-default-category').value = state.settings.defaultCategory || 'Work';
    document.getElementById('setting-sound').checked = state.settings.sound !== false;
    document.getElementById('sync-token-input').value = syncCfg.token || '';
    document.getElementById('sync-gist-input').value = syncCfg.gistId || '';
    document.getElementById('setting-autosync').checked = Boolean(syncCfg.autoSync);
    document.getElementById('setting-encrypt-sync').checked = syncCfg.encryptSync !== false;
    document.getElementById('setting-autolock').value = String(state.settings.autoLockMin ?? 15);
    updateNotifStatus();
    updateSyncUI();
  }

  function updateSyncUI() {
    const connected = Boolean(syncCfg.token && syncCfg.gistId);
    const dot = document.getElementById('topbar-sync-dot');
    const lbl = document.getElementById('topbar-sync-label');
    const badge = document.getElementById('sync-status-badge');
    const last = document.getElementById('sync-last-text');

    dot.className = 'sync-dot';
    badge.className = 'status-badge';
    if (isSyncing) {
      dot.classList.add('syncing');
      lbl.textContent = 'Syncing…';
      badge.textContent = 'Syncing…';
    } else if (connected) {
      dot.classList.add('synced');
      lbl.textContent = 'Synced';
      badge.textContent = 'Connected';
      badge.classList.add('connected');
    } else if (syncCfg.token) {
      lbl.textContent = 'Ready';
      badge.textContent = 'Token saved';
    } else {
      lbl.textContent = 'Local';
      badge.textContent = 'Not connected';
    }
    last.textContent = syncCfg.lastSyncedAt
      ? `Last synced: ${new Date(syncCfg.lastSyncedAt).toLocaleString()}`
      : 'Last synced: never';
  }

  // ---------- GitHub Private Gist Sync ----------
  function scheduleAutoSync() {
    if (autoSyncTimer) clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      pushToGitHub({ silent: true });
    }, 2500);
  }

  async function pushToGitHub({ silent = false } = {}) {
    const tokenInput = document.getElementById('sync-token-input');
    const gistInput = document.getElementById('sync-gist-input');
    const token = (tokenInput && activeView === 'settings' ? tokenInput.value : syncCfg.token).trim();
    let gistId = (gistInput && activeView === 'settings' ? gistInput.value : syncCfg.gistId).trim();

    if (!token) {
      if (!silent) toast('Paste your GitHub Personal Access Token first.', 'error');
      return;
    }

    isSyncing = true;
    updateSyncUI();
    try {
      const dataToStore = (syncCfg.encryptSync !== false && cryptoApi && cryptoApi.isUnlocked())
        ? await cryptoApi.encryptForPortableSync(state)
        : state;
      const payload = JSON.stringify(dataToStore, null, 2);
      const headers = {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      };
      const body = {
        description: 'Daylog — Daily Task & Time Tracker backup',
        files: { [GIST_FILENAME]: { content: payload } }
      };

      let res;
      if (gistId) {
        res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
          method: 'PATCH', headers, body: JSON.stringify(body)
        });
      } else {
        body.public = false;
        res = await fetch('https://api.github.com/gists', {
          method: 'POST', headers, body: JSON.stringify(body)
        });
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `GitHub returned HTTP ${res.status}`);
      }
      const data = await res.json();
      syncCfg.token = token;
      syncCfg.gistId = data.id;
      syncCfg.lastSyncedAt = new Date().toISOString();
      if (gistInput) gistInput.value = data.id;
      isSyncing = false;
      saveSyncConfig();
      if (!silent) toast('Synced to your private GitHub Gist!', 'success');
    } catch (e) {
      isSyncing = false;
      updateSyncUI();
      document.getElementById('topbar-sync-dot').classList.add('error');
      document.getElementById('sync-status-badge').classList.add('error');
      document.getElementById('sync-status-badge').textContent = 'Sync failed';
      if (!silent) toast(`GitHub sync failed: ${e.message}`, 'error');
    }
  }

  async function pullFromGitHub() {
    const token = (document.getElementById('sync-token-input').value || syncCfg.token).trim();
    const gistId = (document.getElementById('sync-gist-input').value || syncCfg.gistId).trim();
    if (!token || !gistId) {
      toast('Enter both your GitHub token and Gist ID to pull.', 'error');
      return;
    }
    isSyncing = true;
    updateSyncUI();
    try {
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${token}`
        }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `GitHub returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const file = data.files && data.files[GIST_FILENAME];
      if (!file || !file.content) throw new Error(`File "${GIST_FILENAME}" not found in this gist.`);
      let parsedRemote = JSON.parse(file.content);
      if (cryptoApi && cryptoApi.isEncryptedEnvelope(parsedRemote)) {
        let decrypted = await cryptoApi.decryptPortableAuto(parsedRemote);
        if (!decrypted) {
          isSyncing = false;
          updateSyncUI();
          const pwd = await askDecryptPassword();
          if (!pwd) return;
          isSyncing = true;
          updateSyncUI();
          try {
            decrypted = await cryptoApi.decryptPortableWithPassword(parsedRemote, pwd);
          } catch (decErr) {
            throw new Error('Wrong password for this encrypted backup.');
          }
        }
        parsedRemote = decrypted;
      }
      const remoteState = normalizeState(parsedRemote);
      isSyncing = false;

      const ok = await confirmDialog({
        title: 'Pull data from GitHub?',
        message: `Found ${Object.keys(remoteState.days).length} logged days in your gist (updated ${new Date(remoteState.updatedAt).toLocaleString()}). Merge with this device?`,
        okLabel: 'Merge & Update'
      });
      if (!ok) { updateSyncUI(); return; }

      mergeIntoState(remoteState);
      syncCfg.token = token;
      syncCfg.gistId = gistId;
      syncCfg.lastSyncedAt = new Date().toISOString();
      saveSyncConfig();
      saveState({ skipSync: true });
      applyTheme();
      renderToday();
      toast('Pulled and merged data from GitHub!', 'success');
    } catch (e) {
      isSyncing = false;
      updateSyncUI();
      toast(`Pull failed: ${e.message}`, 'error');
    }
  }

  function mergeIntoState(incoming) {
    Object.entries(incoming.days || {}).forEach(([k, remoteDay]) => {
      const localDay = state.days[k];
      if (!localDay) {
        state.days[k] = remoteDay;
      } else {
        const remoteTime = new Date(remoteDay.updatedAt || 0).getTime();
        const localTime = new Date(localDay.updatedAt || 0).getTime();
        if (remoteTime >= localTime) state.days[k] = remoteDay;
      }
    });
    if (Array.isArray(incoming.templates) && incoming.templates.length) {
      const existingIds = new Set(state.templates.map(t => t.id));
      incoming.templates.forEach(t => { if (!existingIds.has(t.id)) state.templates.push(t); });
    }
  }

  // ---------- Exports & Demo ----------
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV() {
    const rows = [['Date', 'Mood', 'Task', 'Category', 'Priority', 'Status', 'Planned (min)', 'Extended (min)', 'Total (min)', 'Extension Reasons', 'Day Reflection']];
    Object.keys(state.days).sort().forEach(key => {
      const day = state.days[key];
      const tasks = day.tasks || [];
      if (tasks.length === 0 && (day.reflection || '').trim()) {
        rows.push([key, day.mood || '', '', '', '', '', '', '', '', '', day.reflection || '']);
      }
      tasks.forEach(t => {
        const reasons = (t.extensions || []).map(e => `+${e.minutes}m${e.reason ? ` (${e.reason})` : ''}`).join('; ');
        rows.push([
          key, day.mood || '', t.title, t.category, t.priority, t.status,
          t.plannedMin, t.extendedMin || 0, taskBudgetMin(t), reasons, day.reflection || ''
        ]);
      });
    });
    const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    downloadFile(`daylog-export-${todayKey()}.csv`, csv, 'text/csv;charset=utf-8');
    toast('CSV exported!', 'success');
  }

  function exportMarkdown() {
    const keys = Object.keys(state.days).filter(k => dayHasContent(state.days[k])).sort().reverse();
    const md = ['# Daylog — Track Record', '', ...keys.map(k => buildDayMarkdown(k) + '\n\n---\n')].join('\n');
    downloadFile(`daylog-journal-${todayKey()}.md`, md, 'text/markdown;charset=utf-8');
    toast('Markdown journal exported!', 'success');
  }

  function loadDemoData() {
    const today = todayKey();
    const samples = [
      {
        offset: -6, mood: 'good',
        reflection: 'Solid start to the week. Knocked out the planning early and kept distractions low.',
        win: 'Finished the project outline before lunch.',
        tasks: [
          { title: 'Weekly planning', category: 'Admin', plannedMin: 30, extendedMin: 0, status: 'done' },
          { title: 'Build landing page draft', category: 'Work', plannedMin: 120, extendedMin: 30, status: 'done', extReason: 'Scope grew' },
          { title: 'Evening walk', category: 'Health', plannedMin: 45, extendedMin: 0, status: 'done' }
        ]
      },
      {
        offset: -5, mood: 'okay',
        reflection: 'Meetings broke up the afternoon so deep work took longer than planned.',
        win: 'Still got my study session in.',
        tasks: [
          { title: 'Client review prep', category: 'Work', plannedMin: 60, extendedMin: 30, status: 'done', extReason: 'Interruption' },
          { title: 'Read 2 chapters', category: 'Study', plannedMin: 45, extendedMin: 0, status: 'done' },
          { title: 'Clean inbox', category: 'Admin', plannedMin: 30, extendedMin: 0, status: 'deferred' }
        ]
      },
      {
        offset: -4, mood: 'great',
        reflection: 'One of my best focus days! Stuck to every time block with almost no spillover.',
        win: 'Completed every single task on the list.',
        tasks: [
          { title: 'Deep work sprint', category: 'Work', plannedMin: 90, extendedMin: 0, status: 'done' },
          { title: 'Strength workout', category: 'Health', plannedMin: 60, extendedMin: 0, status: 'done' },
          { title: 'Sketch new idea', category: 'Creative', plannedMin: 60, extendedMin: 15, status: 'done', extReason: 'Deep focus' }
        ]
      },
      {
        offset: -3, mood: 'good',
        reflection: 'Slightly underestimated a bug fix, glad I logged the extra time so I know for next time.',
        win: 'Shipped the fix cleanly.',
        tasks: [
          { title: 'Debug sync issue', category: 'Work', plannedMin: 60, extendedMin: 45, status: 'done', extReason: 'Underestimated' },
          { title: 'Groceries & meal prep', category: 'Personal', plannedMin: 60, extendedMin: 0, status: 'done' }
        ]
      },
      {
        offset: -1, mood: 'great',
        reflection: 'Wrapped up the year feeling organized and calm. Ready to keep the streak going!',
        win: 'Consistent logging all week.',
        tasks: [
          { title: 'Review monthly goals', category: 'Personal', plannedMin: 45, extendedMin: 15, status: 'done', extReason: 'Deep focus' },
          { title: 'Organize workspace', category: 'Admin', plannedMin: 30, extendedMin: 0, status: 'done' },
          { title: 'Online course module', category: 'Study', plannedMin: 60, extendedMin: 0, status: 'done' }
        ]
      }
    ];

    samples.forEach(s => {
      const key = addDays(today, s.offset);
      state.days[key] = {
        tasks: s.tasks.map(t => ({
          id: uid(),
          title: t.title,
          category: t.category,
          priority: 'medium',
          plannedMin: t.plannedMin,
          extendedMin: t.extendedMin,
          extensions: t.extendedMin > 0 ? [{ minutes: t.extendedMin, reason: t.extReason || 'Underestimated', note: '', at: new Date().toISOString() }] : [],
          status: t.status,
          notes: '',
          elapsedSec: t.status === 'done' ? (t.plannedMin + t.extendedMin) * 60 : 0,
          startedAt: null,
          notifiedTimeUp: false,
          createdAt: new Date().toISOString(),
          completedAt: t.status === 'done' ? new Date().toISOString() : null
        })),
        reflection: s.reflection,
        win: s.win,
        tomorrow: '',
        mood: s.mood,
        updatedAt: new Date().toISOString()
      };
    });
    saveState();
    renderToday();
    toast('Loaded 5 sample days — check History & Insights!', 'success');
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // Navigation
    document.querySelectorAll('.nav-btn, .nav-mob-btn').forEach(btn => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.getElementById('brand-link').addEventListener('click', e => {
      e.preventDefault();
      switchView('today');
    });
    document.getElementById('topbar-sync-btn').addEventListener('click', () => switchView('settings'));
    document.getElementById('lock-now-btn').addEventListener('click', lockApp);
    document.getElementById('settings-lock-btn').addEventListener('click', lockApp);
    document.getElementById('theme-toggle-btn').addEventListener('click', toggleThemeQuick);

    // Date navigation
    document.getElementById('prev-day-btn').addEventListener('click', () => {
      currentDate = addDays(currentDate, -1);
      renderToday();
    });
    document.getElementById('next-day-btn').addEventListener('click', () => {
      currentDate = addDays(currentDate, 1);
      renderToday();
    });
    document.getElementById('jump-today-btn').addEventListener('click', () => {
      currentDate = todayKey();
      renderToday();
    });
    document.getElementById('date-picker').addEventListener('change', e => {
      if (e.target.value) {
        currentDate = e.target.value;
        renderToday();
      }
    });

    // Header actions
    document.getElementById('open-templates-btn').addEventListener('click', openTemplatesModal);
    document.getElementById('rollover-btn').addEventListener('click', rolloverUnfinished);

    // Active timer bar controls
    document.getElementById('timer-bar-toggle').addEventListener('click', () => {
      const r = findRunningTask();
      if (r) toggleTaskTimer(r.dateKey, r.task.id);
    });
    document.getElementById('timer-bar-extend').addEventListener('click', () => {
      const r = findRunningTask();
      if (r) extendTask(r.dateKey, r.task.id, 15, 'Extended live');
    });
    document.getElementById('timer-bar-done').addEventListener('click', () => {
      const r = findRunningTask();
      if (r) toggleTaskDone(r.dateKey, r.task.id);
    });

    // Add task duration chips
    document.querySelectorAll('.duration-presets .chip').forEach(chip => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('.duration-presets .chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        const inp = document.getElementById('task-duration-input');
        inp.step = '5';
        inp.min = '5';
        inp.max = '720';
        inp.value = chip.dataset.duration;
        document.getElementById('task-duration-unit').value = 'min';
      });
    });

    document.getElementById('task-duration-input').addEventListener('input', () => {
      const val = Number(document.getElementById('task-duration-input').value);
      const unit = document.getElementById('task-duration-unit').value;
      const mins = unit === 'hr' ? Math.round(val * 60) : val;
      document.querySelectorAll('.duration-presets .chip').forEach(c => {
        c.classList.toggle('active', Number(c.dataset.duration) === mins);
      });
    });

    document.getElementById('task-duration-unit').addEventListener('change', e => {
      const inp = document.getElementById('task-duration-input');
      const val = Number(inp.value) || 0;
      if (e.target.value === 'hr') {
        inp.value = val >= 15 ? String(Math.max(0.25, Math.round((val / 60) * 4) / 4)) : String(val || 1);
        inp.step = '0.25';
        inp.min = '0.25';
        inp.max = '12';
      } else {
        inp.value = String(Math.max(5, Math.round(val * 60)));
        inp.step = '5';
        inp.min = '5';
        inp.max = '720';
      }
      const mins = e.target.value === 'hr' ? Math.round(Number(inp.value) * 60) : Number(inp.value);
      document.querySelectorAll('.duration-presets .chip').forEach(c => {
        c.classList.toggle('active', Number(c.dataset.duration) === mins);
      });
    });

    document.getElementById('add-task-form').addEventListener('submit', e => {
      e.preventDefault();
      const titleInput = document.getElementById('task-title-input');
      const title = titleInput.value.trim();
      if (!title) return;
      const rawVal = Number(document.getElementById('task-duration-input').value) || 60;
      const unit = document.getElementById('task-duration-unit').value;
      const plannedMin = unit === 'hr' ? rawVal * 60 : rawVal;
      addTask({
        title,
        plannedMin,
        category: document.getElementById('task-category-select').value,
        priority: document.getElementById('task-priority-select').value
      });
      titleInput.value = '';
      titleInput.focus();
      toast('Task added');
    });

    // Filter pills
    document.querySelectorAll('.filter-pills[aria-label="Filter tasks"] .pill').forEach(pill => {
      pill.addEventListener('click', () => {
        taskFilter = pill.dataset.filter;
        renderToday();
      });
    });

    // Delegated task card actions
    document.getElementById('task-list').addEventListener('click', e => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      if (action === 'toggle-done') toggleTaskDone(currentDate, id);
      if (action === 'toggle-timer') toggleTaskTimer(currentDate, id);
      if (action === 'extend') openExtendModal(currentDate, id);
      if (action === 'edit') openEditModal(currentDate, id);
      if (action === 'move-tomorrow') moveTaskToTomorrow(currentDate, id);
    });

    // Reflection inputs
    ['reflection-text', 'reflection-win', 'reflection-tomorrow'].forEach(id => {
      document.getElementById(id).addEventListener('input', scheduleReflectionSave);
    });
    document.querySelectorAll('.mood-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const day = ensureDay(currentDate);
        day.mood = day.mood === btn.dataset.mood ? '' : btn.dataset.mood;
        day.updatedAt = new Date().toISOString();
        saveState();
        document.querySelectorAll('.mood-btn').forEach(b => b.classList.toggle('active', b.dataset.mood === day.mood));
      });
    });
    document.getElementById('copy-day-md-btn').addEventListener('click', async () => {
      const md = buildDayMarkdown(currentDate);
      try {
        await navigator.clipboard.writeText(md);
        toast('Daily summary copied to clipboard!', 'success');
      } catch (e) {
        downloadFile(`daylog-${currentDate}.md`, md, 'text/markdown;charset=utf-8');
        toast('Downloaded daily summary!');
      }
    });

    // History view controls
    document.getElementById('cal-prev-btn').addEventListener('click', () => {
      calMonth--;
      if (calMonth < 0) { calMonth = 11; calYear--; }
      renderCalendar();
    });
    document.getElementById('cal-next-btn').addEventListener('click', () => {
      calMonth++;
      if (calMonth > 11) { calMonth = 0; calYear++; }
      renderCalendar();
    });
    document.getElementById('calendar-grid').addEventListener('click', e => {
      const btn = e.target.closest('[data-cal-date]');
      if (!btn) return;
      selectedHistoryDate = btn.dataset.calDate;
      renderCalendar();
      renderHistoryDayDetail(selectedHistoryDate);
    });
    document.getElementById('history-day-detail').addEventListener('click', e => {
      const btn = e.target.closest('[data-open-day]');
      if (!btn) return;
      currentDate = btn.dataset.openDay;
      switchView('today');
    });
    document.getElementById('history-feed').addEventListener('click', e => {
      const card = e.target.closest('[data-feed-date]');
      if (!card) return;
      selectedHistoryDate = card.dataset.feedDate;
      const d = parseDateKey(selectedHistoryDate);
      calYear = d.getFullYear();
      calMonth = d.getMonth();
      renderCalendar();
      renderHistoryDayDetail(selectedHistoryDate);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    ['history-search', 'history-mood-filter', 'history-category-filter'].forEach(id => {
      document.getElementById(id).addEventListener('input', () => {
        const loggedKeys = Object.keys(state.days).filter(k => dayHasContent(state.days[k])).sort().reverse();
        renderHistoryFeed(loggedKeys);
      });
    });

    // Insights range
    document.querySelectorAll('#insights-range-pills .pill').forEach(p => {
      p.addEventListener('click', () => {
        insightsRange = p.dataset.range;
        renderInsights();
      });
    });

    // Settings controls
    document.getElementById('setting-theme').addEventListener('change', e => {
      state.settings.theme = e.target.value;
      saveState();
      applyTheme();
    });
    document.getElementById('setting-default-duration').addEventListener('change', e => {
      state.settings.defaultDuration = Number(e.target.value) || 60;
      const inp = document.getElementById('task-duration-input');
      inp.step = '5';
      inp.min = '5';
      inp.max = '720';
      inp.value = state.settings.defaultDuration;
      document.getElementById('task-duration-unit').value = 'min';
      document.querySelectorAll('.duration-presets .chip').forEach(c => {
        c.classList.toggle('active', Number(c.dataset.duration) === state.settings.defaultDuration);
      });
      saveState();
    });
    document.getElementById('setting-default-category').addEventListener('change', e => {
      state.settings.defaultCategory = e.target.value;
      document.getElementById('task-category-select').value = e.target.value;
      saveState();
    });
    document.getElementById('setting-sound').addEventListener('change', e => {
      state.settings.sound = e.target.checked;
      saveState();
    });
    document.getElementById('enable-notif-btn').addEventListener('click', async () => {
      if ('Notification' in window) {
        await Notification.requestPermission();
        updateNotifStatus();
      }
    });

    // Sync controls
    document.getElementById('toggle-token-btn').addEventListener('click', () => {
      const inp = document.getElementById('sync-token-input');
      const isPwd = inp.type === 'password';
      inp.type = isPwd ? 'text' : 'password';
      document.getElementById('toggle-token-btn').textContent = isPwd ? 'Hide' : 'Show';
    });
    document.getElementById('setting-autosync').addEventListener('change', e => {
      syncCfg.autoSync = e.target.checked;
      saveSyncConfig();
    });
    document.getElementById('setting-encrypt-sync').addEventListener('change', e => {
      syncCfg.encryptSync = e.target.checked;
      saveSyncConfig();
    });
    document.getElementById('setting-autolock').addEventListener('change', e => {
      state.settings.autoLockMin = Number(e.target.value);
      saveState();
      resetAutoLockTimer();
    });
    document.getElementById('change-password-form').addEventListener('submit', async e => {
      e.preventDefault();
      const cur = document.getElementById('cp-current').value;
      const nw = document.getElementById('cp-new').value;
      const cf = document.getElementById('cp-confirm').value;
      if (nw !== cf) {
        toast('New passwords do not match.', 'error');
        return;
      }
      try {
        await saveQueue;
        await cryptoApi.changePassword(cur, nw);
        document.getElementById('change-password-form').reset();
        toast('Password updated and local data re-encrypted!', 'success');
      } catch (err) {
        toast(err.message || 'Could not change password.', 'error');
      }
    });
    document.getElementById('decrypt-gist-form').addEventListener('submit', e => {
      e.preventDefault();
      const val = document.getElementById('decrypt-gist-password').value;
      const fn = decryptResolver;
      decryptResolver = null;
      document.getElementById('modal-decrypt-gist').classList.add('hidden');
      if (fn) fn(val);
    });
    document.getElementById('sync-save-push-btn').addEventListener('click', () => pushToGitHub({ silent: false }));
    document.getElementById('sync-pull-btn').addEventListener('click', pullFromGitHub);
    document.getElementById('sync-disconnect-btn').addEventListener('click', async () => {
      if (!syncCfg.token && !syncCfg.gistId) return;
      const ok = await confirmDialog({
        title: 'Disconnect GitHub Sync?',
        message: 'This clears the token from this browser. Your local data and private gist remain safe.',
        okLabel: 'Disconnect', danger: true
      });
      if (!ok) return;
      syncCfg = defaultSyncConfig();
      saveSyncConfig();
      renderSettings();
      toast('Disconnected from GitHub Sync');
    });

    // Export / Import / Demo / Clear
    document.getElementById('export-json-btn').addEventListener('click', () => {
      downloadFile(`daylog-backup-${todayKey()}.json`, JSON.stringify(state, null, 2), 'application/json');
      toast('JSON backup downloaded!', 'success');
    });
    document.getElementById('import-json-input').addEventListener('change', async e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const incoming = normalizeState(JSON.parse(text));
        const ok = await confirmDialog({
          title: 'Import JSON Backup?',
          message: `Merge ${Object.keys(incoming.days).length} days from "${file.name}" into your current log? Newer day records win.`,
          okLabel: 'Import & Merge'
        });
        if (!ok) return;
        mergeIntoState(incoming);
        saveState();
        renderToday();
        toast('Backup imported successfully!', 'success');
      } catch (err) {
        toast('Could not read that JSON file.', 'error');
      }
    });
    document.getElementById('export-csv-btn').addEventListener('click', exportCSV);
    document.getElementById('export-md-btn').addEventListener('click', exportMarkdown);
    document.getElementById('load-demo-btn').addEventListener('click', loadDemoData);
    document.getElementById('clear-data-btn').addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: 'Clear all local data?',
        message: 'This deletes all tasks, reflections, and history from this browser. Download a JSON backup first if you want to keep it.',
        okLabel: 'Clear Everything', danger: true
      });
      if (!ok) return;
      state = defaultState();
      saveState({ skipSync: true });
      renderToday();
      toast('All local data cleared');
    });

    // Extend Modal
    document.querySelectorAll('#modal-extend [data-ext]').forEach(chip => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#modal-extend [data-ext]').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        document.getElementById('extend-custom-min').value = chip.dataset.ext;
        updateExtendPreview();
      });
    });
    document.getElementById('extend-custom-min').addEventListener('input', () => {
      const val = Number(document.getElementById('extend-custom-min').value);
      document.querySelectorAll('#modal-extend [data-ext]').forEach(c => {
        c.classList.toggle('active', Number(c.dataset.ext) === val);
      });
      updateExtendPreview();
    });
    document.querySelectorAll('#modal-extend [data-reason]').forEach(chip => {
      chip.addEventListener('click', () => {
        const already = chip.classList.contains('active');
        document.querySelectorAll('#modal-extend [data-reason]').forEach(c => c.classList.remove('active'));
        if (!already) {
          chip.classList.add('active');
          selectedExtReason = chip.dataset.reason;
        } else {
          selectedExtReason = '';
        }
      });
    });
    document.getElementById('confirm-extend-btn').addEventListener('click', () => {
      if (!extendTarget) return;
      const mins = Number(document.getElementById('extend-custom-min').value) || 0;
      if (mins <= 0) return toast('Enter minutes greater than 0.', 'error');
      const note = document.getElementById('extend-note-input').value;
      extendTask(extendTarget.dateKey, extendTarget.taskId, mins, selectedExtReason, note);
      closeModal('modal-extend');
      extendTarget = null;
    });

    // Edit Task Modal
    document.getElementById('edit-task-form').addEventListener('submit', e => {
      e.preventDefault();
      if (!editTarget) return;
      const task = findTask(editTarget.dateKey, editTarget.taskId);
      if (!task) return;
      task.title = document.getElementById('edit-task-title').value.trim();
      task.plannedMin = Math.max(5, Math.min(720, Math.round(Number(document.getElementById('edit-task-planned').value) || 60)));
      const newStatus = document.getElementById('edit-task-status').value;
      if (newStatus === 'done' && task.startedAt) {
        task.elapsedSec = taskLiveElapsedSec(task);
        task.startedAt = null;
      }
      task.status = newStatus;
      task.category = document.getElementById('edit-task-category').value;
      task.priority = document.getElementById('edit-task-priority').value;
      task.notes = document.getElementById('edit-task-notes').value.trim();
      ensureDay(editTarget.dateKey).updatedAt = new Date().toISOString();
      saveState();
      closeModal('modal-edit-task');
      renderToday();
      toast('Task updated');
    });
    document.getElementById('delete-task-btn').addEventListener('click', async () => {
      if (!editTarget) return;
      const task = findTask(editTarget.dateKey, editTarget.taskId);
      if (!task) return;
      const ok = await confirmDialog({
        title: 'Delete task?',
        message: `Remove "${task.title}" from ${formatDateShort(editTarget.dateKey)}?`,
        okLabel: 'Delete', danger: true
      });
      if (!ok) return;
      const day = state.days[editTarget.dateKey];
      day.tasks = day.tasks.filter(t => t.id !== editTarget.taskId);
      day.updatedAt = new Date().toISOString();
      saveState();
      closeModal('modal-edit-task');
      closeModal('modal-confirm');
      renderToday();
      toast('Task deleted');
    });

    // Templates Modal
    document.getElementById('add-template-form').addEventListener('submit', e => {
      e.preventDefault();
      const title = document.getElementById('tpl-title-input').value.trim();
      const durationMin = Math.max(5, Math.round(Number(document.getElementById('tpl-duration-input').value) || 30));
      const category = document.getElementById('tpl-category-select').value;
      if (!title) return;
      state.templates.push({ id: uid(), title, durationMin, category });
      saveState();
      document.getElementById('tpl-title-input').value = '';
      renderTemplatesList();
      toast('Template saved');
    });
    document.getElementById('template-list').addEventListener('click', e => {
      const addBtn = e.target.closest('[data-tpl-add]');
      const delBtn = e.target.closest('[data-tpl-del]');
      if (addBtn) {
        const tpl = state.templates.find(t => t.id === addBtn.dataset.tplAdd);
        if (tpl) {
          addTask({ title: tpl.title, plannedMin: tpl.durationMin, category: tpl.category });
          toast(`Added "${tpl.title}"`, 'success');
        }
      }
      if (delBtn) {
        state.templates = state.templates.filter(t => t.id !== delBtn.dataset.tplDel);
        saveState();
        renderTemplatesList();
      }
    });
    document.getElementById('add-all-templates-btn').addEventListener('click', () => {
      if (!state.templates.length) return;
      state.templates.forEach(tpl => {
        addTask({ title: tpl.title, plannedMin: tpl.durationMin, category: tpl.category });
      });
      closeModal('modal-templates');
      toast(`Added ${state.templates.length} routine tasks!`, 'success');
    });

    // Time's Up Modal
    document.getElementById('time-up-done-btn').addEventListener('click', () => {
      if (timeUpTarget) toggleTaskDone(timeUpTarget.dateKey, timeUpTarget.taskId);
      closeModal('modal-time-up');
      timeUpTarget = null;
    });
    document.querySelectorAll('[data-tu-ext]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (timeUpTarget) extendTask(timeUpTarget.dateKey, timeUpTarget.taskId, Number(btn.dataset.tuExt), 'Needed more time');
        closeModal('modal-time-up');
        timeUpTarget = null;
      });
    });

    // Confirm Modal
    document.getElementById('confirm-ok-btn').addEventListener('click', () => {
      const fn = confirmResolver;
      confirmResolver = null;
      document.getElementById('modal-confirm').classList.add('hidden');
      if (fn) fn(true);
    });
    document.getElementById('confirm-cancel-btn').addEventListener('click', () => closeModal('modal-confirm'));

    // Close modals via [data-close-modal], backdrop, or Escape
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => {
        if (e.target === bd) closeModal(bd.id);
      });
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => closeModal(m.id));
      }
    });

    // Clear activity-based auto-lock timer on interaction
    ['click', 'keydown', 'input', 'touchstart'].forEach(evt => {
      document.addEventListener(evt, resetAutoLockTimer, { passive: true });
    });

    // System theme change listener
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (state.settings.theme === 'system') applyTheme();
      });
    }
  }

  // ---------- Init ----------
  async function init() {
    if (cryptoApi && !cryptoApi.isUnlocked()) {
      location.replace('unlock.html' + (location.hash || ''));
      return;
    }

    state = await loadStateAsync();
    syncCfg = await loadSyncConfigAsync();

    applyTheme();
    document.getElementById('task-category-select').value = state.settings.defaultCategory || 'Work';
    const defDur = state.settings.defaultDuration || 60;
    document.getElementById('task-duration-input').value = defDur;
    document.querySelectorAll('.duration-presets .chip').forEach(c => {
      c.classList.toggle('active', Number(c.dataset.duration) === defDur);
    });

    bindEvents();
    updateSyncUI();
    startTimerLoop();
    resetAutoLockTimer();

    const hash = location.hash.replace('#', '');
    if (['today', 'history', 'insights', 'settings'].includes(hash)) {
      switchView(hash);
    } else {
      renderToday();
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
