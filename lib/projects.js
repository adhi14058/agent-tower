const fs = require('fs');
const os = require('os');
const path = require('path');

// Claude Code keeps one folder per project under ~/.claude/projects, named by the
// project's absolute path with "/" replaced by "-". That encoding is LOSSY (a
// real directory like "claude-over-web" also contains dashes), so the folder name
// can't be decoded reliably. Each folder holds .jsonl transcripts whose every
// line carries a "cwd" field with the true absolute path — that's our source.
const CLAUDE_PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const PROJECTS_JSON = path.join(__dirname, '..', 'projects.json');
const SCAN_TTL_MS = 10_000;

let scanCache = { at: 0, list: [] };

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
    dirs = fs.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const cwd = cwdFromProjectDir(path.join(CLAUDE_PROJECTS_DIR, d.name));
    if (!cwd) continue;
    out.push({ name: path.basename(cwd) || cwd, path: cwd });
  }
  return out;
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

module.exports = { listProjects };
