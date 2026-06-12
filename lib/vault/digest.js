// digest.md is written ONLY through writeDigest (the atomic, server-only digest
// writer — invariant 12). rebuildSessionDigest mechanically concatenates a scope's
// live notes (title + summary) — no LLM. It takes an ABSOLUTE scope directory so
// Plan 4 can call rebuildSessionDigest(sessionScopeDir) after a conflict resolve.
//
// CRITICAL: any note whose frontmatter carries a `superseded-by` field is EXCLUDED
// from the digest (a superseded note never appears). This reads the note FILE
// frontmatter (hyphenated `superseded-by`), distinct from the manifest's
// `superseded`/`supersededBy` slice fields.
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./atomic');
const { readNote } = require('./notes');
const { ARCHIVE_DIRNAME } = require('./policy');

// Stamp a freshness header `as of <ISO time> · N notes` then the body.
function stampedDigest(text, n) {
  const header = `as of ${new Date().toISOString()} · ${n} notes`;
  return `${header}\n\n${text}`;
}

// Atomic, sole writer of any digest.md. absScopePath = the scope-level directory
// (digest.md is written at <absScopePath>/digest.md). N is counted from the live
// memory/ folder beside it (excluding _archive/ + superseded notes).
function writeDigest(absScopePath, text) {
  const memDir = path.join(absScopePath, 'memory');
  const n = countLiveNotes(memDir);
  atomicWrite(path.join(absScopePath, 'digest.md'), stampedDigest(text, n));
}

// Live, non-superseded note files directly under a memory/ dir (skips _archive/).
function liveNoteFiles(memDir) {
  let entries;
  try { entries = fs.readdirSync(memDir, { withFileTypes: true }); }
  catch { return []; }
  const out = [];
  for (const e of entries) {
    if (e.isDirectory()) continue; // _archive/ and any subdirs
    if (!e.name.endsWith('.md')) continue;
    out.push(path.join(memDir, e.name));
  }
  return out;
}

function countLiveNotes(memDir) {
  let n = 0;
  for (const abs of liveNoteFiles(memDir)) {
    const parsed = readNote(abs);
    if (parsed && parsed.fm && parsed.fm['superseded-by']) continue; // excluded
    n++;
  }
  return n;
}

// Rebuild a scope's digest.md mechanically from its live memory/*.md notes.
// absScopeDir = the ABSOLUTE scope directory (its memory/ holds the notes).
function rebuildSessionDigest(absScopeDir) {
  const memDir = path.join(absScopeDir, 'memory');
  const blocks = [];
  for (const abs of liveNoteFiles(memDir)) {
    const parsed = readNote(abs);
    if (!parsed) continue;
    if (parsed.fm && parsed.fm['superseded-by']) continue; // exclude superseded
    const title = parsed.fm.title || path.basename(abs, '.md');
    const summary = parsed.fm.summary || '';
    blocks.push(summary ? `- ${title} — ${summary}` : `- ${title}`);
  }
  const body = blocks.length ? blocks.join('\n') : '(no notes yet)';
  // writeDigest recomputes N from the same live set, so the stamp matches the body.
  writeDigest(absScopeDir, body);
}

module.exports = { writeDigest, rebuildSessionDigest, ARCHIVE_DIRNAME, liveNoteFiles, countLiveNotes };
