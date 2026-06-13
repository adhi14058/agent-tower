// Per-session pending-delta buffer + memCursor (spec v4 §7). When a session writes a
// memory note, the server appends a one-line delta to every OTHER running session's
// `sessions/<id>/pending.md` (clear-on-read by the UserPromptSubmit /prompt seam). The
// memCursor (in session meta, keyed by `<scope>:<key>`) makes enqueue idempotent: a
// note is appended to a target only if its id is newer than the cursor, then the cursor
// advances — so a session never re-sees an already-delivered delta. All writes atomic.
const fs = require('fs');
const path = require('path');
const { pendingPath } = require('./layout');
const { atomicWrite } = require('./atomic');
const { readSessionMeta, writeSessionMeta } = require('./meta');

function readPending(id) {
  try { return fs.readFileSync(pendingPath(id), 'utf8'); } catch { return ''; }
}

// Append one delta block (a markdown line) to a session's pending buffer.
function appendDelta(id, block) {
  fs.mkdirSync(path.dirname(pendingPath(id)), { recursive: true });
  const cur = readPending(id);
  atomicWrite(pendingPath(id), cur + block + '\n');
}

// Read + clear the pending buffer (the UserPromptSubmit /prompt seam). Returns the text.
function readAndClearPending(id) {
  const text = readPending(id);
  if (text) atomicWrite(pendingPath(id), '');
  return text;
}

// Count of delta blocks currently pending (one per `- ` line).
function pendingCount(id) {
  return (readPending(id).match(/^- /gm) || []).length;
}

function scopeKeyStr({ scope, key }) { return `${scope}:${key}`; }

function cursorFor(meta, scopeKeyString) {
  return (meta && meta.memCursor && meta.memCursor[scopeKeyString]) || '';
}

// Advance a session's cursor for a scope key to noteId (only if strictly newer).
function advanceCursor(id, scopeKeyString, noteId) {
  const meta = readSessionMeta(id);
  if (!meta) return;
  meta.memCursor = meta.memCursor || {};
  if (!meta.memCursor[scopeKeyString] || noteId > meta.memCursor[scopeKeyString]) {
    meta.memCursor[scopeKeyString] = noteId;
    writeSessionMeta(id, meta);
  }
}

module.exports = { readPending, appendDelta, readAndClearPending, pendingCount, cursorFor, advanceCursor, scopeKeyStr };
