import {
  parseTodoMarkdown,
  serializeTodoMarkdown,
  parseTaskText,
  formatLocalDate,
} from './lib/markdown.mjs';
import {
  loadGitHubConfig,
  saveGitHubConfig,
  clearGitHubConfig,
  parseHashPrefill,
  fetchTodoFromGitHub,
  saveTodoToGitHub,
} from './github-sync.mjs';

const EMPTY_TEMPLATE_MD = `# Personal Tasks

## Today

## Upcoming

## Someday

## Done
`;

const state = {
  doc: parseTodoMarkdown(EMPTY_TEMPLATE_MD),
  markdown: EMPTY_TEMPLATE_MD,
  view: 'all', // 'all' | 'today' | 'upcoming' | 'done' | `sec:${name}`
  tagFilter: null,
  prioFilter: 'all',
  search: '',
  expandedTaskId: null,
  mode: 'connecting', // 'local' | 'github' | 'offline'
  ghConfig: null,
  ghSha: null,
  syncQueue: Promise.resolve(),
  dragTask: null,
};

const els = {
  sidebar: document.getElementById('sidebar'),
  sidebarBackdrop: document.getElementById('sidebarBackdrop'),
  mobileMenuBtn: document.getElementById('mobileMenuBtn'),
  docTitle: document.getElementById('docTitle'),
  syncBadge: document.getElementById('syncBadge'),
  syncLabel: document.getElementById('syncLabel'),
  connectBanner: document.getElementById('connectBanner'),
  bannerConnectBtn: document.getElementById('bannerConnectBtn'),
  refreshBtn: document.getElementById('refreshBtn'),
  sectionNav: document.getElementById('sectionNav'),
  tagNav: document.getElementById('tagNav'),
  viewTitle: document.getElementById('viewTitle'),
  viewSubtitle: document.getElementById('viewSubtitle'),
  progressRing: document.getElementById('progressRing'),
  progressText: document.getElementById('progressText'),
  searchInput: document.getElementById('searchInput'),
  activeFilters: document.getElementById('activeFilters'),
  composerForm: document.getElementById('composerForm'),
  composerInput: document.getElementById('composerInput'),
  composerSection: document.getElementById('composerSection'),
  composerPriority: document.getElementById('composerPriority'),
  composerDue: document.getElementById('composerDue'),
  composerPreview: document.getElementById('composerPreview'),
  board: document.getElementById('board'),
  mdDrawer: document.getElementById('mdDrawer'),
  mdEditor: document.getElementById('mdEditor'),
  toggleMarkdownBtn: document.getElementById('toggleMarkdownBtn'),
  closeMdBtn: document.getElementById('closeMdBtn'),
  saveMdBtn: document.getElementById('saveMdBtn'),
  copyMdBtn: document.getElementById('copyMdBtn'),
  githubSettingsBtn: document.getElementById('githubSettingsBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  addSectionBtn: document.getElementById('addSectionBtn'),
  sectionModal: document.getElementById('sectionModal'),
  sectionModalForm: document.getElementById('sectionModalForm'),
  newSectionName: document.getElementById('newSectionName'),
  cancelSectionModal: document.getElementById('cancelSectionModal'),
  githubModal: document.getElementById('githubModal'),
  githubModalForm: document.getElementById('githubModalForm'),
  ghOwner: document.getElementById('ghOwner'),
  ghRepo: document.getElementById('ghRepo'),
  ghBranch: document.getElementById('ghBranch'),
  ghPath: document.getElementById('ghPath'),
  ghToken: document.getElementById('ghToken'),
  ghError: document.getElementById('ghError'),
  disconnectGhBtn: document.getElementById('disconnectGhBtn'),
  cancelGhModal: document.getElementById('cancelGhModal'),
  saveGhBtn: document.getElementById('saveGhBtn'),
  toast: document.getElementById('toast'),
  toastText: document.getElementById('toastText'),
  toastAction: document.getElementById('toastAction'),
};

let toastTimer = null;
function showToast(message, undoMarkdown = null) {
  clearTimeout(toastTimer);
  els.toastText.textContent = message;
  if (undoMarkdown !== null) {
    els.toastAction.hidden = false;
    els.toastAction.onclick = () => {
      els.toast.classList.remove('show');
      saveRawMarkdown(undoMarkdown, 'Undid last change');
    };
  } else {
    els.toastAction.hidden = true;
    els.toastAction.onclick = null;
  }
  els.toast.classList.add('show');
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 4500);
}

function setSyncStatus(status, label) {
  els.syncBadge.classList.remove('offline', 'syncing');
  if (status === 'offline') els.syncBadge.classList.add('offline');
  if (status === 'syncing') els.syncBadge.classList.add('syncing');
  els.syncLabel.textContent = label;
}

// Theme
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('personal_theme', theme);
}

function initTheme() {
  const saved = localStorage.getItem('personal_theme');
  if (saved) return applyTheme(saved);
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  applyTheme(prefersDark ? 'dark' : 'light');
}

// Initialization & Dual Sync Engine (Local server.mjs OR Direct GitHub API)
async function bootstrap() {
  // 1. Try local Node server first (only when served from localhost / 127.0.0.1 / Tailscale)
  const isHostedStatic = /\.github\.io$/i.test(window.location.hostname);
  if (!isHostedStatic) {
    try {
      const res = await fetch('./api/todo', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const payload = await res.json();
        state.mode = 'local';
        state.markdown = payload.markdown;
        state.doc = payload.doc;
        els.connectBanner.hidden = true;
        els.refreshBtn.hidden = true;
        setSyncStatus('live', payload.file || 'todo.md');
        render();
        connectLocalEvents();
        return;
      }
    } catch {
      // Fall through to GitHub sync / local mode
    }
  }

  // 2. Try saved GitHub config
  const gh = loadGitHubConfig();
  if (gh) {
    state.ghConfig = gh;
    state.mode = 'github';
    els.connectBanner.hidden = true;
    els.refreshBtn.hidden = false;
    await refreshFromGitHub({ silent: true });
    return;
  }

  // 3. Unconnected hosted mode -> show clean empty workspace + Connect GitHub banner
  state.mode = 'offline';
  els.connectBanner.hidden = false;
  els.refreshBtn.hidden = true;
  const cached = localStorage.getItem('personal_todo_md_local');
  if (cached) {
    state.markdown = cached;
    state.doc = parseTodoMarkdown(cached);
  }
  setSyncStatus('offline', 'not connected');
  render();
}

function connectLocalEvents() {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('./api/events');
  es.addEventListener('update', (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (payload.markdown === state.markdown) return;
      state.markdown = payload.markdown;
      state.doc = payload.doc;
      if (els.mdDrawer.classList.contains('open')) {
        els.mdEditor.value = state.markdown;
      }
      render();
      if (payload.source === 'external') {
        showToast('Synced external changes from todo.md');
      }
    } catch {
      // ignore malformed SSE
    }
  });
}

async function refreshFromGitHub({ silent = false } = {}) {
  if (!state.ghConfig) return;
  els.refreshBtn.classList.add('spinning');
  setSyncStatus('syncing', 'syncing…');
  try {
    const res = await fetchTodoFromGitHub(state.ghConfig);
    const changed = res.markdown !== state.markdown;
    state.markdown = res.markdown;
    state.ghSha = res.sha;
    state.doc = parseTodoMarkdown(res.markdown);
    localStorage.setItem('personal_todo_md_cache', res.markdown);
    if (els.mdDrawer.classList.contains('open')) {
      els.mdEditor.value = state.markdown;
    }
    setSyncStatus('live', `${state.ghConfig.repo}`);
    render();
    if (!silent) {
      showToast(changed ? 'Synced latest from GitHub' : 'Already up to date');
    }
  } catch (err) {
    // Load cached copy so UI remains usable offline
    const cached = localStorage.getItem('personal_todo_md_cache');
    if (cached && state.markdown === EMPTY_TEMPLATE_MD) {
      state.markdown = cached;
      state.doc = parseTodoMarkdown(cached);
      render();
    }
    setSyncStatus('offline', 'sync error');
    showToast(err.message);
  } finally {
    els.refreshBtn.classList.remove('spinning');
  }
}

function enqueueGitHubWrite(markdown, commitMsg, toastMsg, undoMd) {
  state.syncQueue = state.syncQueue.then(async () => {
    if (!state.ghConfig) return;
    setSyncStatus('syncing', 'saving…');
    try {
      const saved = await saveTodoToGitHub(state.ghConfig, markdown, state.ghSha, commitMsg);
      state.ghSha = saved.sha;
      localStorage.setItem('personal_todo_md_cache', saved.markdown);
      setSyncStatus('live', `${state.ghConfig.repo}`);
      if (toastMsg) showToast(toastMsg, undoMd);
    } catch (err) {
      if (err.code === 'CONFLICT') {
        showToast('Remote todo.md changed — refreshing latest');
        await refreshFromGitHub({ silent: true });
      } else {
        setSyncStatus('offline', 'save failed');
        showToast(err.message);
      }
    }
  });
}

async function persistDoc(toastMsg = null, allowUndo = false, commitMsg = 'Update todo.md') {
  const previousMd = state.markdown;
  const nextMd = serializeTodoMarkdown(state.doc);
  state.markdown = nextMd;
  if (els.mdDrawer.classList.contains('open')) {
    els.mdEditor.value = nextMd;
  }
  render();

  if (state.mode === 'github' && state.ghConfig) {
    enqueueGitHubWrite(nextMd, commitMsg, toastMsg, allowUndo ? previousMd : null);
    return;
  }

  if (state.mode === 'offline') {
    localStorage.setItem('personal_todo_md_local', nextMd);
    if (toastMsg) showToast(toastMsg, allowUndo ? previousMd : null);
    return;
  }

  try {
    const res = await fetch('./api/todo', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc: state.doc }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    state.markdown = payload.markdown;
    if (toastMsg) showToast(toastMsg, allowUndo ? previousMd : null);
  } catch (err) {
    showToast(`Save failed: ${err.message}`);
  }
}

async function saveRawMarkdown(markdown, toastMsg = 'Saved todo.md') {
  const previousMd = state.markdown;
  state.markdown = markdown;
  state.doc = parseTodoMarkdown(markdown);
  if (els.mdDrawer.classList.contains('open')) {
    els.mdEditor.value = markdown;
  }
  render();

  if (state.mode === 'github' && state.ghConfig) {
    enqueueGitHubWrite(markdown, 'Edit todo.md', toastMsg, previousMd);
    return;
  }

  if (state.mode === 'offline') {
    localStorage.setItem('personal_todo_md_local', markdown);
    showToast(toastMsg);
    return;
  }

  try {
    const res = await fetch('./api/todo', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    state.markdown = payload.markdown;
    state.doc = payload.doc;
    render();
    showToast(toastMsg);
  } catch (err) {
    showToast(`Save failed: ${err.message}`);
  }
}

// GitHub Connect Modal
function openGitHubModal() {
  const prefill = parseHashPrefill();
  const existing = state.ghConfig || loadGitHubConfig();
  els.ghOwner.value = existing?.owner || prefill.owner || '';
  els.ghRepo.value = existing?.repo || prefill.repo || '';
  els.ghBranch.value = existing?.branch || prefill.branch || 'main';
  els.ghPath.value = existing?.path || prefill.path || 'todo.md';
  els.ghToken.value = existing?.token || '';
  els.ghError.hidden = true;
  els.disconnectGhBtn.hidden = !existing;
  els.githubModal.showModal();
  if (els.ghOwner.value && els.ghRepo.value && !els.ghToken.value) {
    els.ghToken.focus();
  } else {
    els.ghOwner.focus();
  }
}

els.githubModalForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  els.ghError.hidden = true;
  els.saveGhBtn.disabled = true;
  els.saveGhBtn.textContent = 'Connecting…';

  const candidate = {
    owner: els.ghOwner.value.trim(),
    repo: els.ghRepo.value.trim(),
    branch: els.ghBranch.value.trim() || 'main',
    path: els.ghPath.value.trim() || 'todo.md',
    token: els.ghToken.value.trim(),
  };

  try {
    const fetched = await fetchTodoFromGitHub(candidate);
    state.ghConfig = saveGitHubConfig(candidate);
    state.ghSha = fetched.sha;
    state.mode = 'github';
    state.markdown = fetched.markdown;
    state.doc = parseTodoMarkdown(fetched.markdown);
    localStorage.setItem('personal_todo_md_cache', fetched.markdown);
    els.connectBanner.hidden = true;
    els.refreshBtn.hidden = false;
    setSyncStatus('live', `${state.ghConfig.repo}`);
    els.githubModal.close();
    render();
    showToast(`Connected to ${candidate.owner}/${candidate.repo}`);
  } catch (err) {
    els.ghError.textContent = err.message;
    els.ghError.hidden = false;
  } finally {
    els.saveGhBtn.disabled = false;
    els.saveGhBtn.textContent = 'Connect & Sync';
  }
});

els.disconnectGhBtn.addEventListener('click', () => {
  clearGitHubConfig();
  localStorage.removeItem('personal_todo_md_cache');
  state.ghConfig = null;
  state.ghSha = null;
  state.mode = 'offline';
  state.markdown = EMPTY_TEMPLATE_MD;
  state.doc = parseTodoMarkdown(EMPTY_TEMPLATE_MD);
  els.connectBanner.hidden = false;
  els.refreshBtn.hidden = true;
  setSyncStatus('offline', 'not connected');
  els.githubModal.close();
  render();
  showToast('Disconnected from GitHub');
});

els.cancelGhModal.addEventListener('click', () => els.githubModal.close());
els.githubSettingsBtn.addEventListener('click', () => {
  closeMobileSidebar();
  openGitHubModal();
});
els.bannerConnectBtn.addEventListener('click', openGitHubModal);
els.syncBadge.addEventListener('click', () => {
  if (state.mode !== 'local') openGitHubModal();
});
els.refreshBtn.addEventListener('click', () => refreshFromGitHub({ silent: false }));

// Auto-refresh when returning to the tab / iOS PWA
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.mode === 'github' && state.ghConfig) {
    refreshFromGitHub({ silent: true });
  }
});

// Helpers
function todayStr() {
  return formatLocalDate(new Date());
}

function formatDueBadge(due) {
  if (!due) return null;
  const today = todayStr();
  if (due < today) return { label: `Overdue · ${due}`, cls: 'overdue' };
  if (due === today) return { label: 'Today', cls: 'today' };
  const [y, m, d] = due.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (due === formatLocalDate(tomorrow)) return { label: 'Tomorrow', cls: '' };
  const formatted = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return { label: formatted, cls: '' };
}

function getAllTasks() {
  const out = [];
  for (const sec of state.doc.sections) {
    for (const task of sec.tasks) {
      out.push({ section: sec, task });
    }
  }
  return out;
}

function getOrCreateSection(name) {
  let sec = state.doc.sections.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (!sec) {
    sec = { id: `sec_${Date.now()}`, name, tasks: [], extraLines: [] };
    state.doc.sections.push(sec);
  }
  return sec;
}

function findTaskLocation(taskId) {
  for (const sec of state.doc.sections) {
    const idx = sec.tasks.findIndex((t) => t.id === taskId);
    if (idx !== -1) return { section: sec, index: idx, task: sec.tasks[idx] };
  }
  return null;
}

function matchesFilters(task, sectionName) {
  if (state.prioFilter !== 'all' && task.priority !== state.prioFilter) {
    return false;
  }
  if (state.tagFilter && !(task.tags || []).includes(state.tagFilter)) {
    return false;
  }
  if (state.search.trim()) {
    const q = state.search.trim().toLowerCase();
    const hay = [
      task.title,
      sectionName,
      ...(task.tags || []).map((t) => `#${t}`),
      ...(task.notes || []),
    ]
      .join(' ')
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

// Mutations
function toggleTaskDone(taskId) {
  const loc = findTaskLocation(taskId);
  if (!loc) return;
  const { section, index, task } = loc;
  task.done = !task.done;
  if (task.done) {
    task.doneDate = todayStr();
    const doneSec = state.doc.sections.find((s) => s.name.toLowerCase() === 'done');
    if (doneSec && doneSec !== section) {
      section.tasks.splice(index, 1);
      doneSec.tasks.unshift(task);
    }
    persistDoc(`Completed "${task.title}"`, true, `Complete: ${task.title}`);
  } else {
    task.doneDate = null;
    if (section.name.toLowerCase() === 'done') {
      const target =
        state.doc.sections.find((s) => s.name.toLowerCase() === 'today') ||
        state.doc.sections.find((s) => s.name.toLowerCase() !== 'done') ||
        section;
      if (target !== section) {
        section.tasks.splice(index, 1);
        target.tasks.unshift(task);
      }
    }
    persistDoc(`Reopened "${task.title}"`, true, `Reopen: ${task.title}`);
  }
}

function deleteTask(taskId) {
  const loc = findTaskLocation(taskId);
  if (!loc) return;
  const title = loc.task.title;
  loc.section.tasks.splice(loc.index, 1);
  if (state.expandedTaskId === taskId) state.expandedTaskId = null;
  persistDoc(`Deleted "${title}"`, true, `Remove: ${title}`);
}

function addTaskFromComposer() {
  const raw = els.composerInput.value.trim();
  if (!raw) return;

  const parsed = parseTaskText(raw);
  const title = parsed.title || raw;
  const sectionName = els.composerSection.value || state.doc.sections[0]?.name || 'Today';
  const priority = parsed.priority || els.composerPriority.value || null;
  const due = parsed.due || els.composerDue.value || null;
  const tags = [...parsed.tags];
  if (state.tagFilter && !tags.includes(state.tagFilter)) {
    tags.push(state.tagFilter);
  }

  const sec = getOrCreateSection(sectionName);
  sec.tasks.unshift({
    id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    done: false,
    tags,
    priority,
    due,
    doneDate: null,
    notes: [],
  });

  els.composerInput.value = '';
  els.composerPriority.value = '';
  els.composerDue.value = '';
  updateComposerPreview();
  persistDoc(`Added to ${sec.name}`, false, `Add: ${title}`);
}

function moveTaskToSection(taskId, targetSectionName, targetIndex = null) {
  const loc = findTaskLocation(taskId);
  if (!loc) return;
  const targetSec = getOrCreateSection(targetSectionName);
  const [moved] = loc.section.tasks.splice(loc.index, 1);

  if (targetSec.name.toLowerCase() === 'done' && !moved.done) {
    moved.done = true;
    moved.doneDate = todayStr();
  } else if (targetSec.name.toLowerCase() !== 'done' && moved.done && loc.section.name.toLowerCase() === 'done') {
    moved.done = false;
    moved.doneDate = null;
  }

  if (targetIndex === null || targetIndex < 0 || targetIndex > targetSec.tasks.length) {
    targetSec.tasks.push(moved);
  } else {
    targetSec.tasks.splice(targetIndex, 0, moved);
  }
  persistDoc(null, false, `Move: ${moved.title}`);
}

// Rendering
function renderSidebar() {
  els.docTitle.textContent = state.doc.title || 'Personal';
  const all = getAllTasks();
  const today = todayStr();

  const counts = {
    all: all.filter(({ task }) => !task.done).length,
    today: all.filter(
      ({ section, task }) =>
        !task.done && (section.name.toLowerCase() === 'today' || (task.due && task.due <= today))
    ).length,
    upcoming: all.filter(
      ({ section, task }) =>
        !task.done && (section.name.toLowerCase() === 'upcoming' || (task.due && task.due > today))
    ).length,
    done: all.filter(({ task }) => task.done).length,
  };

  for (const [key, val] of Object.entries(counts)) {
    const el = document.querySelector(`[data-count="${key}"]`);
    if (el) el.textContent = String(val);
  }

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });

  els.sectionNav.innerHTML = '';
  for (const sec of state.doc.sections) {
    if (sec.name.toLowerCase() === 'done') continue;
    const viewKey = `sec:${sec.name}`;
    const activeCount = sec.tasks.filter((t) => !t.done).length;
    const btn = document.createElement('button');
    btn.className = `nav-item${state.view === viewKey ? ' active' : ''}`;
    btn.innerHTML = `
      <span class="nav-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 7h16M4 12h16M4 17h10"/></svg></span>
      <span class="nav-text"></span>
      <span class="nav-count">${activeCount}</span>
    `;
    btn.querySelector('.nav-text').textContent = sec.name;
    btn.onclick = () => {
      state.view = viewKey;
      closeMobileSidebar();
      render();
    };
    els.sectionNav.appendChild(btn);
  }

  const tagCounts = new Map();
  for (const { task } of all) {
    if (task.done && state.view !== 'done') continue;
    for (const tag of task.tags || []) {
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }
  els.tagNav.innerHTML = '';
  const sortedTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (sortedTags.length === 0) {
    els.tagNav.innerHTML = `<span style="font-size:12px;color:var(--text-faint);padding:2px 4px">Add #tags to tasks</span>`;
  } else {
    for (const [tag, count] of sortedTags) {
      const btn = document.createElement('button');
      btn.className = `tag-btn${state.tagFilter === tag ? ' active' : ''}`;
      btn.innerHTML = `#${escapeHtml(tag)} <span class="tag-c">${count}</span>`;
      btn.onclick = () => {
        state.tagFilter = state.tagFilter === tag ? null : tag;
        closeMobileSidebar();
        render();
      };
      els.tagNav.appendChild(btn);
    }
  }

  const prevChoice = els.composerSection.value;
  const nonDoneSections = state.doc.sections.filter((s) => s.name.toLowerCase() !== 'done');
  els.composerSection.innerHTML = '';
  for (const sec of nonDoneSections) {
    const opt = document.createElement('option');
    opt.value = sec.name;
    opt.textContent = sec.name;
    els.composerSection.appendChild(opt);
  }
  if (state.view.startsWith('sec:')) {
    const target = state.view.slice(4);
    if (nonDoneSections.some((s) => s.name === target)) {
      els.composerSection.value = target;
    }
  } else if (state.view === 'today' && nonDoneSections.some((s) => s.name.toLowerCase() === 'today')) {
    els.composerSection.value = nonDoneSections.find((s) => s.name.toLowerCase() === 'today').name;
  } else if (state.view === 'upcoming' && nonDoneSections.some((s) => s.name.toLowerCase() === 'upcoming')) {
    els.composerSection.value = nonDoneSections.find((s) => s.name.toLowerCase() === 'upcoming').name;
  } else if (prevChoice && nonDoneSections.some((s) => s.name === prevChoice)) {
    els.composerSection.value = prevChoice;
  }
}

function renderHeader() {
  const all = getAllTasks();
  const total = all.length;
  const completed = all.filter(({ task }) => task.done).length;
  const pct = total > 0 ? completed / total : 0;
  const circumference = 2 * Math.PI * 14;
  els.progressRing.style.strokeDashoffset = String(circumference * (1 - pct));
  els.progressText.textContent = `${completed} / ${total}`;

  const dateLabel = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  if (state.view === 'all') {
    els.viewTitle.textContent = 'All Active';
    els.viewSubtitle.textContent = `${dateLabel} · ${total - completed} open`;
  } else if (state.view === 'today') {
    els.viewTitle.textContent = 'Today';
    els.viewSubtitle.textContent = dateLabel;
  } else if (state.view === 'upcoming') {
    els.viewTitle.textContent = 'Upcoming';
    els.viewSubtitle.textContent = 'Scheduled and upcoming items';
  } else if (state.view === 'done') {
    els.viewTitle.textContent = 'Completed';
    els.viewSubtitle.textContent = `${completed} finished`;
  } else if (state.view.startsWith('sec:')) {
    els.viewTitle.textContent = state.view.slice(4);
    els.viewSubtitle.textContent = dateLabel;
  }

  els.activeFilters.innerHTML = '';
  if (state.tagFilter) {
    const chip = document.createElement('button');
    chip.className = 'clear-filter-chip';
    chip.textContent = `#${state.tagFilter} ×`;
    chip.onclick = () => {
      state.tagFilter = null;
      render();
    };
    els.activeFilters.appendChild(chip);
  }
  if (state.search.trim()) {
    const chip = document.createElement('button');
    chip.className = 'clear-filter-chip';
    chip.textContent = `"${state.search.trim()}" ×`;
    chip.onclick = () => {
      state.search = '';
      els.searchInput.value = '';
      render();
    };
    els.activeFilters.appendChild(chip);
  }
}

function getVisibleGroups() {
  const today = todayStr();
  if (state.view === 'done') {
    const doneItems = getAllTasks()
      .filter(({ section, task }) => task.done && matchesFilters(task, section.name))
      .map(({ section, task }) => ({ task, sectionName: section.name }));
    return [{ name: 'Completed', sectionName: 'Done', items: doneItems }];
  }

  if (state.view === 'today') {
    const items = getAllTasks()
      .filter(
        ({ section, task }) =>
          !task.done &&
          (section.name.toLowerCase() === 'today' || (task.due && task.due <= today)) &&
          matchesFilters(task, section.name)
      )
      .map(({ section, task }) => ({ task, sectionName: section.name }));
    return [{ name: 'Today', sectionName: 'Today', items }];
  }

  if (state.view === 'upcoming') {
    const items = getAllTasks()
      .filter(
        ({ section, task }) =>
          !task.done &&
          (section.name.toLowerCase() === 'upcoming' || (task.due && task.due > today)) &&
          matchesFilters(task, section.name)
      )
      .sort((a, b) => (a.task.due || '9999').localeCompare(b.task.due || '9999'))
      .map(({ section, task }) => ({ task, sectionName: section.name }));
    return [{ name: 'Upcoming', sectionName: 'Upcoming', items }];
  }

  if (state.view.startsWith('sec:')) {
    const secName = state.view.slice(4);
    const sec = state.doc.sections.find((s) => s.name === secName);
    if (!sec) return [];
    const items = sec.tasks
      .filter((t) => !t.done && matchesFilters(t, sec.name))
      .map((task) => ({ task, sectionName: sec.name }));
    return [{ name: sec.name, sectionName: sec.name, items }];
  }

  const groups = [];
  for (const sec of state.doc.sections) {
    if (sec.name.toLowerCase() === 'done') continue;
    const items = sec.tasks
      .filter((t) => !t.done && matchesFilters(t, sec.name))
      .map((task) => ({ task, sectionName: sec.name }));
    if (items.length > 0 || (!state.search && !state.tagFilter && state.prioFilter === 'all' && sec.tasks.length > 0)) {
      groups.push({ name: sec.name, sectionName: sec.name, items });
    }
  }
  return groups;
}

function renderTaskCard(task, sectionName) {
  const isExpanded = state.expandedTaskId === task.id;
  const card = document.createElement('article');
  card.className = `task-card${task.done ? ' done' : ''}${isExpanded ? ' expanded' : ''}`;
  card.draggable = !isExpanded;
  card.dataset.taskId = task.id;
  card.dataset.section = sectionName;

  card.addEventListener('dragstart', (e) => {
    if (isExpanded) return e.preventDefault();
    state.dragTask = { taskId: task.id, fromSection: sectionName };
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', task.id);
  });
  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
    state.dragTask = null;
    document.querySelectorAll('.section-list.drag-over').forEach((el) => el.classList.remove('drag-over'));
  });

  const row = document.createElement('div');
  row.className = 'task-row';

  const handle = document.createElement('span');
  handle.className = 'drag-handle';
  handle.title = 'Drag to reorder or move list';
  handle.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>`;
  row.appendChild(handle);

  const check = document.createElement('button');
  check.type = 'button';
  check.className = `check-btn${task.priority ? ` prio-${task.priority}` : ''}`;
  check.setAttribute('aria-label', task.done ? 'Mark incomplete' : 'Mark complete');
  check.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  check.onclick = (e) => {
    e.stopPropagation();
    toggleTaskDone(task.id);
  };
  row.appendChild(check);

  const body = document.createElement('div');
  body.className = 'task-body';

  const titleEl = document.createElement('div');
  titleEl.className = 'task-title';
  titleEl.textContent = task.title;
  body.appendChild(titleEl);

  if (task.notes && task.notes.length > 0 && !isExpanded) {
    const notesEl = document.createElement('div');
    notesEl.className = 'task-notes-preview';
    for (const note of task.notes) {
      const n = document.createElement('span');
      n.textContent = `· ${note}`;
      notesEl.appendChild(n);
    }
    body.appendChild(notesEl);
  }

  const hasMeta =
    task.priority ||
    task.due ||
    (task.done && task.doneDate) ||
    (task.tags && task.tags.length > 0);
  if (hasMeta) {
    const meta = document.createElement('div');
    meta.className = 'task-meta';

    if (task.priority) {
      const b = document.createElement('span');
      b.className = `badge badge-${task.priority}`;
      b.textContent = task.priority === 'high' ? 'High' : task.priority === 'med' ? 'Med' : 'Low';
      meta.appendChild(b);
    }

    const dueInfo = formatDueBadge(task.due);
    if (dueInfo && !task.done) {
      const b = document.createElement('span');
      b.className = `badge badge-due${dueInfo.cls ? ` ${dueInfo.cls}` : ''}`;
      b.textContent = dueInfo.label;
      meta.appendChild(b);
    }

    if (task.done && task.doneDate) {
      const b = document.createElement('span');
      b.className = 'badge badge-done';
      b.textContent = `Done ${task.doneDate}`;
      meta.appendChild(b);
    }

    for (const tag of task.tags || []) {
      const b = document.createElement('span');
      b.className = 'badge badge-tag';
      b.textContent = `#${tag}`;
      b.onclick = (e) => {
        e.stopPropagation();
        state.tagFilter = state.tagFilter === tag ? null : tag;
        render();
      };
      meta.appendChild(b);
    }

    body.appendChild(meta);
  }
  row.appendChild(body);

  const actions = document.createElement('div');
  actions.className = 'task-quick-actions';
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'icon-mini';
  delBtn.title = 'Delete task';
  delBtn.setAttribute('aria-label', 'Delete task');
  delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/></svg>`;
  delBtn.onclick = (e) => {
    e.stopPropagation();
    deleteTask(task.id);
  };
  actions.appendChild(delBtn);
  row.appendChild(actions);

  row.onclick = () => {
    state.expandedTaskId = isExpanded ? null : task.id;
    renderBoard();
  };

  card.appendChild(row);

  if (isExpanded) {
    const editor = document.createElement('div');
    editor.className = 'task-editor';
    editor.onclick = (e) => e.stopPropagation();

    const sectionOptions = state.doc.sections
      .map(
        (s) =>
          `<option value="${escapeAttr(s.name)}"${s.name === sectionName ? ' selected' : ''}>${escapeHtml(s.name)}</option>`
      )
      .join('');

    editor.innerHTML = `
      <div class="editor-field">
        <label>Task</label>
        <input type="text" class="editor-input" data-field="title" value="${escapeAttr(task.title)}" />
      </div>
      <div class="editor-field">
        <label>Notes (one bullet per line)</label>
        <textarea class="editor-textarea" data-field="notes" placeholder="Add details, links, or sub-steps…">${escapeHtml((task.notes || []).join('\n'))}</textarea>
      </div>
      <div class="editor-grid">
        <div class="editor-field">
          <label>List</label>
          <select class="editor-select" data-field="section">${sectionOptions}</select>
        </div>
        <div class="editor-field">
          <label>Priority</label>
          <select class="editor-select" data-field="priority">
            <option value=""${!task.priority ? ' selected' : ''}>None</option>
            <option value="high"${task.priority === 'high' ? ' selected' : ''}>High</option>
            <option value="med"${task.priority === 'med' ? ' selected' : ''}>Medium</option>
            <option value="low"${task.priority === 'low' ? ' selected' : ''}>Low</option>
          </select>
        </div>
        <div class="editor-field">
          <label>Due Date</label>
          <input type="date" class="editor-input" data-field="due" value="${escapeAttr(task.due || '')}" />
        </div>
      </div>
      <div class="editor-field">
        <label>Tags (space or comma separated)</label>
        <input type="text" class="editor-input" data-field="tags" placeholder="xmas, gifts, home" value="${escapeAttr((task.tags || []).join(' '))}" />
      </div>
      <div class="editor-actions">
        <button type="button" class="btn-danger" data-action="delete">Delete</button>
        <div class="editor-actions-right">
          <button type="button" class="btn-secondary" data-action="cancel">Cancel</button>
          <button type="button" class="btn-primary" data-action="save">Save</button>
        </div>
      </div>
    `;

    const saveChanges = () => {
      const nextTitle = editor.querySelector('[data-field="title"]').value.trim();
      if (!nextTitle) return;
      const nextNotes = editor
        .querySelector('[data-field="notes"]')
        .value.split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const nextSection = editor.querySelector('[data-field="section"]').value;
      const nextPrio = editor.querySelector('[data-field="priority"]').value || null;
      const nextDue = editor.querySelector('[data-field="due"]').value || null;
      const nextTags = editor
        .querySelector('[data-field="tags"]')
        .value.split(/[\s,]+/)
        .map((t) => t.replace(/^#/, '').trim().toLowerCase())
        .filter(Boolean);

      task.title = nextTitle;
      task.notes = nextNotes;
      task.priority = nextPrio;
      task.due = nextDue;
      task.tags = [...new Set(nextTags)];

      state.expandedTaskId = null;
      if (nextSection !== sectionName) {
        moveTaskToSection(task.id, nextSection, 0);
      } else {
        persistDoc('Task updated', false, `Update: ${nextTitle}`);
      }
    };

    editor.querySelector('[data-action="save"]').onclick = saveChanges;
    editor.querySelector('[data-action="cancel"]').onclick = () => {
      state.expandedTaskId = null;
      renderBoard();
    };
    editor.querySelector('[data-action="delete"]').onclick = () => deleteTask(task.id);
    editor.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        saveChanges();
      } else if (e.key === 'Escape') {
        state.expandedTaskId = null;
        renderBoard();
      }
    });

    card.appendChild(editor);
  }

  return card;
}

function renderBoard() {
  const groups = getVisibleGroups();
  els.board.innerHTML = '';

  const totalItems = groups.reduce((acc, g) => acc + g.items.length, 0);
  if (totalItems === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <h3>Nothing here yet</h3>
      <p>Add a task above, or clear active filters.</p>
    `;
    els.board.appendChild(empty);
    return;
  }

  for (const group of groups) {
    if (group.items.length === 0 && groups.length > 1) continue;
    const secEl = document.createElement('section');
    secEl.className = 'section-card';

    const header = document.createElement('div');
    header.className = 'section-header';
    header.innerHTML = `
      <div class="section-title-wrap">
        <h2 class="section-title"></h2>
        <span class="section-badge">${group.items.length}</span>
      </div>
    `;
    header.querySelector('.section-title').textContent = group.name;
    secEl.appendChild(header);

    const list = document.createElement('div');
    list.className = 'section-list';
    list.dataset.section = group.sectionName;

    list.addEventListener('dragover', (e) => {
      if (!state.dragTask) return;
      e.preventDefault();
      list.classList.add('drag-over');
    });
    list.addEventListener('dragleave', (e) => {
      if (!list.contains(e.relatedTarget)) {
        list.classList.remove('drag-over');
      }
    });
    list.addEventListener('drop', (e) => {
      e.preventDefault();
      list.classList.remove('drag-over');
      if (!state.dragTask) return;
      const cards = [...list.querySelectorAll('.task-card:not(.dragging)')];
      let targetIdx = cards.length;
      for (let i = 0; i < cards.length; i++) {
        const rect = cards[i].getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
          targetIdx = i;
          break;
        }
      }
      moveTaskToSection(state.dragTask.taskId, group.sectionName, targetIdx);
    });

    for (const { task, sectionName } of group.items) {
      list.appendChild(renderTaskCard(task, sectionName));
    }

    secEl.appendChild(list);
    els.board.appendChild(secEl);
  }
}

function updateComposerPreview() {
  const raw = els.composerInput.value.trim();
  els.composerPreview.innerHTML = '';
  if (!raw) return;
  const parsed = parseTaskText(raw);
  if (parsed.priority) {
    const b = document.createElement('span');
    b.className = `badge badge-${parsed.priority}`;
    b.textContent = parsed.priority;
    els.composerPreview.appendChild(b);
  }
  if (parsed.due) {
    const b = document.createElement('span');
    b.className = 'badge badge-due';
    b.textContent = parsed.due;
    els.composerPreview.appendChild(b);
  }
  for (const tag of parsed.tags) {
    const b = document.createElement('span');
    b.className = 'badge badge-tag';
    b.textContent = `#${tag}`;
    els.composerPreview.appendChild(b);
  }
}

function render() {
  renderSidebar();
  renderHeader();
  renderBoard();
}

function openMobileSidebar() {
  els.sidebar.classList.add('open');
  els.sidebarBackdrop.classList.add('open');
}

function closeMobileSidebar() {
  els.sidebar.classList.remove('open');
  els.sidebarBackdrop.classList.remove('open');
}

function openMarkdownDrawer() {
  els.mdEditor.value = state.markdown;
  els.mdDrawer.classList.add('open');
  els.mdDrawer.setAttribute('aria-hidden', 'false');
}

function closeMarkdownDrawer() {
  els.mdDrawer.classList.remove('open');
  els.mdDrawer.setAttribute('aria-hidden', 'true');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}

// Event bindings
document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.view = btn.dataset.view;
    closeMobileSidebar();
    render();
  });
});

document.querySelectorAll('.pill[data-prio]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.prioFilter = btn.dataset.prio;
    document.querySelectorAll('.pill[data-prio]').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    renderBoard();
  });
});

els.searchInput.addEventListener('input', () => {
  state.search = els.searchInput.value;
  renderHeader();
  renderBoard();
});

els.composerInput.addEventListener('input', updateComposerPreview);
els.composerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  addTaskFromComposer();
});

els.toggleMarkdownBtn.addEventListener('click', () => {
  closeMobileSidebar();
  if (els.mdDrawer.classList.contains('open')) closeMarkdownDrawer();
  else openMarkdownDrawer();
});
els.closeMdBtn.addEventListener('click', closeMarkdownDrawer);
els.saveMdBtn.addEventListener('click', () => saveRawMarkdown(els.mdEditor.value));
els.copyMdBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.mdEditor.value);
    showToast('Copied todo.md to clipboard');
  } catch {
    showToast('Copy failed');
  }
});

els.mdEditor.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveRawMarkdown(els.mdEditor.value);
  }
});

els.themeToggleBtn.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

els.mobileMenuBtn.addEventListener('click', () => {
  if (els.sidebar.classList.contains('open')) closeMobileSidebar();
  else openMobileSidebar();
});
els.sidebarBackdrop.addEventListener('click', closeMobileSidebar);

els.addSectionBtn.addEventListener('click', () => {
  els.newSectionName.value = '';
  els.sectionModal.showModal();
  els.newSectionName.focus();
});

els.cancelSectionModal.addEventListener('click', () => els.sectionModal.close());
els.sectionModalForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = els.newSectionName.value.trim();
  if (!name) return;
  const sec = getOrCreateSection(name);
  els.sectionModal.close();
  state.view = `sec:${sec.name}`;
  persistDoc(`Created list "${sec.name}"`, false, `Add section: ${sec.name}`);
});

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

  if (e.key === 'Escape') {
    if (els.mdDrawer.classList.contains('open')) closeMarkdownDrawer();
    else if (state.expandedTaskId) {
      state.expandedTaskId = null;
      renderBoard();
    }
    return;
  }

  if (inInput) return;

  if (e.key.toLowerCase() === 'n') {
    e.preventDefault();
    els.composerInput.focus();
  } else if (e.key === '/') {
    e.preventDefault();
    els.searchInput.focus();
  } else if (e.key.toLowerCase() === 'm') {
    e.preventDefault();
    if (els.mdDrawer.classList.contains('open')) closeMarkdownDrawer();
    else openMarkdownDrawer();
  } else if (e.key.toLowerCase() === 'd') {
    e.preventDefault();
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  }
});

initTheme();
bootstrap();
