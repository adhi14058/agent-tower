// Git diff / stage / unstage / commit over a session's cwd. ALL git runs via
// execFile('git', ['-C', cwd, ...]) — never a shell string and never path
// interpolation — so a path or commit message can't inject a shell command. Paths
// always come after a `--` separator. Degrades gracefully ({ isRepo:false }) when
// cwd isn't a git work tree.
const { execFile } = require('child_process');

const MAX_BUFFER = 8 * 1024 * 1024; // 8 MB cap on diff text; truncate flag if exceeded

function git(cwd, args, { maxBuffer = 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, code: err.code, stdout: stdout || '', stderr: stderr || err.message, truncated: err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
      } else {
        resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' });
      }
    });
  });
}

async function isRepo(cwd) {
  if (!cwd) return false;
  const r = await git(cwd, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.stdout.trim() === 'true';
}

async function currentBranch(cwd) {
  const r = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return r.ok ? r.stdout.trim() : null;
}

// Parse `git status --porcelain=v1 -z` into structured entries. The -z format is
// NUL-separated; a rename record carries TWO NUL-separated paths (new\0old).
async function status(cwd) {
  const r = await git(cwd, ['status', '--porcelain=v1', '-z']);
  if (!r.ok) return [];
  const out = [];
  const parts = r.stdout.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const index = entry[0];
    const worktree = entry[1];
    let filePath = entry.slice(3);
    const untracked = index === '?' && worktree === '?';
    // Rename/copy entries (index R or C) consume the following NUL-separated path.
    if (index === 'R' || index === 'C') { i++; /* skip the old-path token */ }
    out.push({
      path: filePath,
      status: entry.slice(0, 2),  // the porcelain XY code (contract field {path,status,staged})
      index,
      worktree,
      staged: !untracked && index !== ' ' && index !== '?',
      untracked,
    });
  }
  return out;
}

// `git diff` (worktree) or `git diff --cached` (staged) text + a parsed file list.
async function diff(cwd, { staged = false } = {}) {
  const args = ['diff'];
  if (staged) args.push('--cached');
  const r = await git(cwd, args, { maxBuffer: MAX_BUFFER });
  const text = r.stdout || '';
  const files = [];
  for (const line of text.split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) files.push(m[2]);
  }
  return { text, files, truncated: Boolean(r.truncated) };
}

// Full read snapshot for GET /api/sessions/:id/diff.
async function diffSnapshot(cwd) {
  if (!(await isRepo(cwd))) return { isRepo: false };
  const [branch, files, stagedDiff, unstagedDiff] = await Promise.all([
    currentBranch(cwd),
    status(cwd),
    diff(cwd, { staged: true }),
    diff(cwd, { staged: false }),
  ]);
  return {
    isRepo: true,
    branch,
    files,
    staged: stagedDiff,
    unstaged: unstagedDiff,
  };
}

// --- mutating ops -----------------------------------------------------------

async function stage(cwd, paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean).map(String);
  if (!list.length) return { ok: false, error: 'no paths' };
  const r = await git(cwd, ['add', '--', ...list]);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr.trim() || 'git add failed' };
}

async function unstage(cwd, paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean).map(String);
  if (!list.length) return { ok: false, error: 'no paths' };
  // Prefer `git restore --staged`; fall back to `git reset` on older gits / no HEAD.
  let r = await git(cwd, ['restore', '--staged', '--', ...list]);
  if (!r.ok) r = await git(cwd, ['reset', '-q', 'HEAD', '--', ...list]);
  return r.ok ? { ok: true } : { ok: false, error: r.stderr.trim() || 'unstage failed' };
}

async function commit(cwd, message) {
  if (!message || !String(message).trim()) return { ok: false, code: 400, error: 'empty commit message' };
  // Refuse when nothing is staged (avoids an empty/confusing commit).
  const st = await status(cwd);
  if (!st.some((e) => e.staged)) return { ok: false, error: 'nothing staged' };
  const r = await git(cwd, ['commit', '-m', String(message)]);
  if (!r.ok) return { ok: false, error: r.stderr.trim() || r.stdout.trim() || 'commit failed' };
  const sha = await git(cwd, ['rev-parse', 'HEAD']);
  const summary = await git(cwd, ['log', '-1', '--oneline']);
  return {
    ok: true,
    sha: sha.ok ? sha.stdout.trim() : null,
    shortSha: sha.ok ? sha.stdout.trim().slice(0, 7) : null,
    summary: summary.ok ? summary.stdout.trim() : null,
  };
}

module.exports = { isRepo, status, diff, diffSnapshot, stage, unstage, commit, currentBranch };
