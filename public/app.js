'use strict';

const $ = (sel) => document.querySelector(sel);
const sessionListEl = $('#session-list');
const terminalsEl = $('#terminals');
const emptyStateEl = $('#empty-state');

// sessionId -> { summary, term, fit, el }
const local = new Map();
let activeId = null;

// --- WebSocket (one per page, session-tagged) ------------------------------

const proto = location.protocol === 'https:' ? 'wss' : 'ws';
const ws = new WebSocket(`${proto}://${location.host}`);
let wsReady = false;
const pendingAttach = []; // session ids queued until the socket opens

function send(obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

ws.onopen = () => {
  wsReady = true;
  for (const id of pendingAttach.splice(0)) send({ type: 'attach', sessionId: id });
  // Re-fit + resize the active session so the PTY repaints at the real width
  // (the resize-nudge that keeps Claude's TUI from rendering garbled after replay).
  if (activeId) activate(activeId);
};

ws.onmessage = (e) => {
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  const entry = local.get(msg.sessionId);
  if (!entry) return;
  if (msg.type === 'output') entry.term.write(msg.data);
  else if (msg.type === 'exit') removeSession(msg.sessionId);
};

ws.onclose = () => {
  for (const { term } of local.values()) {
    term.write('\r\n\x1b[31m[ disconnected — reload to reattach ]\x1b[0m\r\n');
  }
};

// Attach once per session per page-load: server replays scrollback once, then
// streams live output for the life of the socket. Switching is show/hide only.
function attach(id) {
  if (wsReady) send({ type: 'attach', sessionId: id });
  else pendingAttach.push(id);
}

// --- terminals -------------------------------------------------------------

function createTerminal(summary) {
  const el = document.createElement('div');
  el.className = 'term hidden';
  terminalsEl.appendChild(el);

  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    fontSize: 14,
    theme: { background: '#1e1e1e' },
    scrollback: 10000,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(el);
  fit.fit(); // hidden terms keep layout size (visibility, not display:none), so this is safe

  // Shift+Enter -> insert a newline instead of submitting. Claude reads plain
  // "\r" as submit and ESC+CR ("\x1b\r") as newline. preventDefault stops the
  // hidden textarea from also emitting a submitting "\r". Tagged per session.
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type === 'keydown' && ev.key === 'Enter' && ev.shiftKey) {
      ev.preventDefault();
      send({ type: 'input', sessionId: summary.id, data: '\x1b\r' });
      return false;
    }
    return true;
  });
  term.onData((data) => send({ type: 'input', sessionId: summary.id, data }));

  const entry = { summary, term, fit, el };
  local.set(summary.id, entry);
  return entry;
}

function activate(id) {
  const entry = local.get(id);
  if (!entry) return;
  activeId = id;
  for (const [sid, e] of local) e.el.classList.toggle('hidden', sid !== id);
  updateEmpty();
  // Let the show take effect before measuring, then resize the PTY to match.
  requestAnimationFrame(() => {
    entry.fit.fit();
    entry.term.focus();
    send({ type: 'resize', sessionId: id, cols: entry.term.cols, rows: entry.term.rows });
  });
  renderRows();
}

function addSession(summary, { activateIt = false } = {}) {
  if (!local.has(summary.id)) {
    createTerminal(summary);
    attach(summary.id);
  }
  renderRows();
  updateEmpty();
  if (activateIt) activate(summary.id);
}

function removeSession(id) {
  const entry = local.get(id);
  if (!entry) return;
  entry.term.dispose();
  entry.el.remove();
  local.delete(id);
  if (activeId === id) {
    activeId = null;
    const next = local.keys().next();
    if (!next.done) activate(next.value);
  }
  renderRows();
  updateEmpty();
}

async function closeSession(id) {
  try { await fetch(`/api/sessions/${id}`, { method: 'DELETE' }); } catch { /* ignore */ }
  removeSession(id);
}

function updateEmpty() {
  emptyStateEl.classList.toggle('hidden', local.size > 0);
}

// --- sidebar ---------------------------------------------------------------

function renderRows() {
  sessionListEl.innerHTML = '';
  for (const { summary } of local.values()) {
    const li = document.createElement('li');
    li.className = 'session-row' + (summary.id === activeId ? ' active' : '');
    li.innerHTML =
      '<span class="dot"></span>' +
      `<span class="name">${escapeHtml(summary.label)}</span>` +
      '<button class="close" title="Close session">×</button>';
    li.addEventListener('click', () => activate(summary.id));
    li.querySelector('.close').addEventListener('click', (e) => {
      e.stopPropagation();
      closeSession(summary.id);
    });
    sessionListEl.appendChild(li);
  }
}

// --- project picker --------------------------------------------------------

const pickerEl = $('#picker');
const pickerListEl = $('#picker-list');
const pickerFilterEl = $('#picker-filter');
let allProjects = [];

async function openPicker() {
  pickerEl.hidden = false;
  pickerFilterEl.value = '';
  pickerFilterEl.focus();
  pickerListEl.innerHTML = '<li class="picker-empty">Loading…</li>';
  try {
    allProjects = await (await fetch('/api/projects')).json();
  } catch {
    allProjects = [];
  }
  renderPicker('');
}

function closePicker() { pickerEl.hidden = true; }

function renderPicker(filter) {
  const f = filter.toLowerCase();
  const matches = allProjects.filter(
    (p) => p.name.toLowerCase().includes(f) || p.path.toLowerCase().includes(f)
  );
  pickerListEl.innerHTML = '';
  if (matches.length === 0) {
    pickerListEl.innerHTML = '<li class="picker-empty">No matching projects.</li>';
    return;
  }
  for (const p of matches) {
    const li = document.createElement('li');
    li.className = 'picker-item';
    li.innerHTML =
      `<div class="pname">${escapeHtml(p.name)}</div>` +
      `<div class="ppath">${escapeHtml(p.path)}</div>`;
    li.addEventListener('click', () => startSession(p));
    pickerListEl.appendChild(li);
  }
}

async function startSession(project) {
  closePicker();
  try {
    const res = await fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: project.path, name: project.name, cmd: project.cmd }),
    });
    if (!res.ok) throw new Error(await res.text());
    addSession(await res.json(), { activateIt: true });
  } catch (err) {
    alert(`Failed to start session: ${err.message || err}`);
  }
}

pickerFilterEl.addEventListener('input', (e) => renderPicker(e.target.value));
$('#new-session').addEventListener('click', openPicker);
$('#empty-new').addEventListener('click', openPicker);
$('#picker-backdrop').addEventListener('click', closePicker);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !pickerEl.hidden) closePicker();
});

window.addEventListener('resize', () => {
  const entry = local.get(activeId);
  if (!entry) return;
  entry.fit.fit();
  send({ type: 'resize', sessionId: activeId, cols: entry.term.cols, rows: entry.term.rows });
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- boot: rebuild the sidebar from the server registry (survives reload) ---

(async function boot() {
  let existing = [];
  try { existing = await (await fetch('/api/sessions')).json(); } catch { /* ignore */ }
  for (const summary of existing) addSession(summary);
  const first = local.keys().next();
  if (!first.done) activate(first.value);
  updateEmpty();
})();
