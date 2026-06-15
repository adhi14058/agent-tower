const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectSegment } = require('./vault/paths');
const { atomicWriteJSON } = require('./vault/atomic');

// Claude Code keeps one folder per project under ~/.claude/projects, named by the
// project's absolute path with "/" replaced by "-". That encoding is LOSSY (a
// real directory like "claude-over-web" also contains dashes), so the folder name
// can't be decoded reliably. Each folder holds .jsonl transcripts whose every
// line carries a "cwd" field with the true absolute path — that's our source.
// The scan root is env-overridable (TOWER_CLAUDE_PROJECTS_DIR) so the hermetic e2e suite can
// point it at a fixture tree; default is the real ~/.claude/projects. Read through a function
// (not a frozen const) so a test that sets the env after this module loads still wins.
function claudeProjectsDir() {
  return process.env.TOWER_CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
}
// Encode an absolute repo path the lossy way ~/.claude/projects/ does ('/'→'-').
function encodeProjectDir(absPath) {
  return String(absPath).replace(/\//g, '-');
}
const PROJECTS_JSON = process.env.TOWER_PROJECTS_JSON || path.join(__dirname, '..', 'projects.json');
const SCAN_TTL_MS = 10_000;

let scanCache = { at: 0, list: [] };
let groupsCache = { at: 0, list: [] };

const CWD_RE = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/;
const CHUNK = 65536;
const MAX_SCAN = 4 * 1024 * 1024; // give up on a transcript after this many bytes

// Find the first "cwd" value in a transcript, reading in chunks and stopping as
// soon as it appears. The cwd lives on message records (not the first few meta
// lines) and can sit past 64KB behind a large SessionStart-hook attachment, so a
// single small read isn't enough — but reading the whole multi-MB file is wasteful.
function cwdFromTranscript(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(CHUNK);
    let text = '';
    let pos = 0;
    while (pos < MAX_SCAN) {
      const bytes = fs.readSync(fd, buf, 0, CHUNK, pos);
      if (bytes === 0) break;
      pos += bytes;
      text += buf.subarray(0, bytes).toString('utf8');
      const m = text.match(CWD_RE);
      if (m) {
        try { return JSON.parse(`"${m[1]}"`); } catch { return m[1]; }
      }
      // keep a tail (longer than any realistic cwd) so a token straddling the
      // chunk boundary still matches once the next chunk is appended
      if (text.length > CHUNK) text = text.slice(-4096);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

// Pull the true project cwd out of a project folder via any transcript.
function cwdFromProjectDir(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.endsWith('.jsonl')) continue;
    const cwd = cwdFromTranscript(path.join(dir, entry));
    if (cwd) return cwd;
  }
  return null;
}

function scanClaudeProjects() {
  let dirs;
  try {
    dirs = fs.readdirSync(claudeProjectsDir(), { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const cwd = cwdFromProjectDir(path.join(claudeProjectsDir(), d.name));
    if (!cwd) continue;
    out.push({ name: path.basename(cwd) || cwd, path: cwd });
  }
  return out;
}

// Walk EVERY ~/.claude/projects folder once, returning the per-project filesystem facts the
// import inbox needs — WITHOUT reading first prompts (that's the lazy per-dir step below). For
// each project: its encoded folder name, true cwd, basename, every .jsonl's id+basename+mtime,
// and the newest mtime. Cached ~10s (the cwd read per project is the costly part); the route
// re-derives "unimported" against the live web.json each call, so the cache never goes stale on
// imports. Drives GET /api/transcripts/groups.
function scanAllProjectTranscripts() {
  const now = Date.now();
  if (now - groupsCache.at < SCAN_TTL_MS) return groupsCache.list;
  const root = claudeProjectsDir();
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { dirs = []; }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dirAbs = path.join(root, d.name);
    const cwd = cwdFromProjectDir(dirAbs);
    if (!cwd) continue; // no transcript with a cwd → not a real project folder
    let files;
    try { files = fs.readdirSync(dirAbs).filter((f) => f.endsWith('.jsonl')); } catch { files = []; }
    let latestMtime = 0;
    const transcripts = files.map((f) => {
      const abs = path.join(dirAbs, f);
      let mtime = 0; try { mtime = fs.statSync(abs).mtimeMs; } catch { /* ignore */ }
      if (mtime > latestMtime) latestMtime = mtime;
      return { id: abs, basename: path.basename(f, '.jsonl'), mtime };
    });
    out.push({ dir: d.name, projectPath: cwd, projectName: path.basename(cwd) || cwd, transcripts, latestMtime });
  }
  groupsCache = { at: now, list: out };
  return out;
}

// List one project's raw transcripts by its ENCODED folder name (works for untracked projects,
// which have no pseg / web.json entry). The dir is a single path segment — reject separators and
// '..' so it can never escape the Claude projects root. Returns {transcriptId, basename, mtime}
// rows (firstPrompt + alreadyTower are layered on in the route), or null on a bad/invalid dir.
function transcriptsForDir(encodedDir) {
  if (!encodedDir || typeof encodedDir !== 'string') return null;
  if (/[/\\]/.test(encodedDir) || encodedDir.includes('..')) return null;
  const dirAbs = path.join(claudeProjectsDir(), encodedDir);
  let files;
  try { files = fs.readdirSync(dirAbs).filter((f) => f.endsWith('.jsonl')); } catch { return []; }
  return files.map((f) => {
    const abs = path.join(dirAbs, f);
    let mtime = 0; try { mtime = fs.statSync(abs).mtimeMs; } catch { /* ignore */ }
    return { transcriptId: abs, basename: path.basename(f, '.jsonl'), mtime };
  }).sort((a, b) => b.mtime - a.mtime);
}

// Optional hand-edited overrides/additions: [{ name?, path, cmd? }].
function readProjectsJson() {
  try {
    const arr = JSON.parse(fs.readFileSync(PROJECTS_JSON, 'utf8'));
    if (!Array.isArray(arr)) return [];
    return arr.filter((p) => p && typeof p.path === 'string' && p.path);
  } catch {
    return [];
  }
}

// The project list shown in the picker: the cached .claude scan, with
// projects.json entries layered on top (rename / custom cmd / extra projects).
function listProjects() {
  const now = Date.now();
  if (now - scanCache.at >= SCAN_TTL_MS) {
    scanCache = { at: now, list: scanClaudeProjects() };
  }
  const byPath = new Map();
  for (const p of scanCache.list) byPath.set(p.path, { name: p.name, path: p.path });
  for (const o of readProjectsJson()) {
    byPath.set(o.path, {
      name: o.name || path.basename(o.path) || o.path,
      path: o.path,
      ...(o.cmd ? { cmd: o.cmd } : {}),
    });
  }
  return [...byPath.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Raw projects.json contents (unfiltered) for upsert.
function readProjectsJsonRaw() {
  try {
    const arr = JSON.parse(fs.readFileSync(PROJECTS_JSON, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Auto-track a directory as a project, path-keyed, persisted to projects.json so it
// survives a restart. Used by the server's add-dir auto-track (§9).
function trackProject(absPath, { name } = {}) {
  if (!absPath || typeof absPath !== 'string') return;
  const arr = readProjectsJsonRaw();
  const idx = arr.findIndex((p) => p && p.path === absPath);
  const entry = { name: name || path.basename(absPath) || absPath, path: absPath };
  if (idx >= 0) arr[idx] = { ...arr[idx], ...entry };
  else arr.push(entry);
  atomicWriteJSON(PROJECTS_JSON, arr);
}

// Features from web.json (flat, scope-as-data). With a projectPath, filter to features
// whose projects[] includes that pseg; otherwise return all. Always includes an
// "Unfiled" entry (synthesized if no real feature exists yet). Returns Feature objects.
// Required lazily to avoid a load-order cycle (registry → projects → webindex).
function listFeatures(projectPath) {
  const { getWebIndex } = require('./vault/webindex');
  let idx = { features: {}, projects: {} };
  try { idx = getWebIndex(); } catch { /* empty */ }
  const features = idx.features || {};
  // Resolve the project's pseg through the web.json path map (honors §0.5 collision
  // suffixing); fall back to the bare basename for an untracked path.
  let seg = null;
  if (projectPath) {
    const entry = Object.values(idx.projects || {}).find((p) => p && p.path === projectPath);
    seg = entry ? entry.pseg : projectSegment(projectPath);
  }
  let list = Object.values(features);
  if (seg) list = list.filter((f) => Array.isArray(f.projects) && f.projects.includes(seg));
  // The always-present catch-all 'untracked' (adhoc sessions). Appended (last) — the rail pins it
  // at the bottom, just above "+ new feature". Replaces the old synthesized 'Unfiled'.
  if (!list.some((f) => f.id === 'untracked')) {
    list = [...list, { id: 'untracked', name: 'Untracked', slug: 'untracked', projects: [], sessionIds: [], status: 'idle', nextIndex: 1, created: 0 }];
  }
  return list;
}

module.exports = {
  listProjects, trackProject, listFeatures, cwdFromTranscript, cwdFromProjectDir,
  claudeProjectsDir, encodeProjectDir, scanAllProjectTranscripts, transcriptsForDir,
};
