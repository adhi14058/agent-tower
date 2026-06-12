// digest.md is written ONLY through writeDigest (atomic, server-only — invariant 12).
// Flat, scope-as-data: writeDigest(scope,key,text) / rebuildScopeDigest(scope,key)
// resolve the digest FILE via digestPath(scope,key) and count/concatenate the live
// notes from memoryDir(scope,key) — which are DIFFERENT dirs for features (digest in
// features/<fid>/, notes in memory/feature/<fid>/), per spec §0.1.
//
// A note whose frontmatter carries `superseded-by` is EXCLUDED from the digest.
// rebuildScopeDigest SKIPS a pinned digest (first line `<!-- pinned -->`) so a user
// edit (Plan 3) survives the next mechanical rebuild while the server stays the writer.
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./atomic');
const { readNote } = require('./notes');
const { memoryDir, digestPath } = require('./layout');
const { ARCHIVE_DIRNAME } = require('./policy');

function stampedDigest(text, n) {
  return `as of ${new Date().toISOString()} · ${n} notes\n\n${text}`;
}

// Live, non-_archive .md note files directly under a memory dir.
function liveNoteFiles(memDir) {
  let entries;
  try { entries = fs.readdirSync(memDir, { withFileTypes: true }); }
  catch { return []; }
  const out = [];
  for (const e of entries) {
    if (e.isDirectory()) continue;      // _archive/ and any subdirs
    if (!e.name.endsWith('.md')) continue;
    if (e.name === 'digest.md') continue; // never count the digest itself
    out.push(path.join(memDir, e.name));
  }
  return out;
}

function countLiveNotes(memDir) {
  let n = 0;
  for (const abs of liveNoteFiles(memDir)) {
    const parsed = readNote(abs);
    if (parsed && parsed.fm && parsed.fm['superseded-by']) continue;
    n++;
  }
  return n;
}

function isPinned(absDigestPath) {
  try {
    const head = fs.readFileSync(absDigestPath, 'utf8').slice(0, 64);
    return head.startsWith('<!-- pinned -->');
  } catch { return false; }
}

// Atomic, sole writer of any digest.md. N counted from the scope's live notes.
function writeDigest(scope, key, text) {
  const n = countLiveNotes(memoryDir(scope, key));
  atomicWrite(digestPath(scope, key), stampedDigest(text, n));
}

// Rebuild a scope's digest.md mechanically from its live notes (skips a pinned digest).
function rebuildScopeDigest(scope, key) {
  if (isPinned(digestPath(scope, key))) return; // user-pinned — leave it (Plan 3)
  const memDir = memoryDir(scope, key);
  const blocks = [];
  for (const abs of liveNoteFiles(memDir)) {
    const parsed = readNote(abs);
    if (!parsed) continue;
    if (parsed.fm && parsed.fm['superseded-by']) continue;
    const title = parsed.fm.title || path.basename(abs, '.md');
    const summary = parsed.fm.summary || '';
    blocks.push(summary ? `- ${title} — ${summary}` : `- ${title}`);
  }
  writeDigest(scope, key, blocks.length ? blocks.join('\n') : '(no notes yet)');
}

module.exports = {
  writeDigest, rebuildScopeDigest, isPinned,
  ARCHIVE_DIRNAME, liveNoteFiles, countLiveNotes,
};
