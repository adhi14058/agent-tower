import path from 'path';
import fs from 'fs';

// What to run inside each PTY by default. A project in projects.json may override
// it with its own `cmd`. node-pty execs a binary directly (no shell), so the
// `clauded` alias is baked in here: `claude` + flags, ENABLE_TOOL_SEARCH in env.
const DEFAULT_CMD = process.env.CMD || 'claude --dangerously-skip-permissions --ide';
const PORT = process.env.PORT || 3000;
// Bind address. Defaults to 127.0.0.1 (loopback only) because each PTY runs an
// UNAUTHENTICATED claude --dangerously-skip-permissions shell. Override with
// HOST=0.0.0.0 to expose it on the LAN (e.g. to reach it from a phone) — ONLY do
// this on a fully trusted network; anyone who can reach the port gets a shell.
const HOST = process.env.HOST || '127.0.0.1';
// The base command used to resume a Claude transcript (focus-or-spawn, §9 / §2b).
// DERIVE it from DEFAULT_CMD rather than restating flags, so any flag added to CMD
// (e.g. --dangerously-skip-permissions --ide) flows to resume automatically and the two
// paths can never drift — single source of truth. The TOWER_RESUME_CMD env override is
// preserved so tests can substitute a deterministic command instead of launching claude.
const RESUME_BASE = process.env.TOWER_RESUME_CMD || `${DEFAULT_CMD} --resume`;

// Per-session retained output (bytes), replayed once when a browser attaches so a
// reconnecting/switching client sees scrollback. Bounded to bound memory.
const BUFFER_LIMIT = 1_500_000;

function optionalRequire(p: string) { try { return require(p); } catch { return null; } }

// Split a command string into [file, ...args], respecting single/double quotes so
// a quoted argument with spaces (e.g. bash -c "echo a; echo b") stays one token.
// node-pty execs the binary directly (no shell), so this is the whole parse.
// The default `claude --flags` cmd has no quotes and tokenizes identically to the
// old `split(' ')`, so existing behavior is unchanged.
function tokenize(cmd: string) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd)) !== null) {
    if (m[1] !== undefined) out.push(m[1].replace(/\\(.)/g, '$1'));
    else if (m[2] !== undefined) out.push(m[2]);
    else out.push(m[3]);
  }
  return out;
}

// server.js used __dirname (= repo root) for repo-root paths. This module lives at
// server/config.ts, so __dirname here is <repo>/server — anchor to repo root explicitly
// (one level up) and EXPORT it so every module that needs a repo-root path (the static
// public/ dir in index.ts, the ops plugin dir in ops/register.ts) reuses the same anchor.
const REPO_ROOT = path.join(__dirname, '..');
const TOWER_SETTINGS = path.join(REPO_ROOT, '.claude', 'settings.json');
const TOWER_MCP = path.join(REPO_ROOT, '.mcp.json');
const TOWER_USER_PLUGIN = path.join(REPO_ROOT, 'skills', 'tower-user');
function withTowerConfig(file: string, args: string[]) {
  if (path.basename(file) !== 'claude') return args;
  const extra: string[] = [];
  if (fs.existsSync(TOWER_SETTINGS)) extra.push('--settings', TOWER_SETTINGS);
  if (fs.existsSync(TOWER_MCP)) extra.push('--mcp-config', TOWER_MCP);
  if (fs.existsSync(TOWER_USER_PLUGIN)) extra.push('--plugin-dir', TOWER_USER_PLUGIN);
  return [...args, ...extra];
}

export { REPO_ROOT, DEFAULT_CMD, PORT, HOST, BUFFER_LIMIT, RESUME_BASE, tokenize, withTowerConfig, optionalRequire };
