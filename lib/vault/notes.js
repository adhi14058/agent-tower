// Atomic-note write path (invariant 5: the server is the only writer; every note is
// a brand-NEW uniquely-named file, never an in-place edit). Flat, scope-as-data:
// writeNote({scope,key}, fields, body) resolves the dir via memoryDir(scope,key).
// Frontmatter uses spec-verbatim hyphenated keys (`created-by`). The `session` field
// records the contributing session id so the running-log feed (Plan 2) and per-session
// tagging (Plan 3) can render provenance.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite } = require('./atomic');
const { memoryDir } = require('./layout');

const BACKLINK_RE = /\[\[([^\]]+)\]\]/g;

// Collision-free, time-sortable unique note id.
function noteId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function deriveTitle(text) {
  const firstLine = String(text).split('\n').map((l) => l.trim()).find((l) => l.length) || '';
  const t = firstLine.length > 80 ? firstLine.slice(0, 79).trim() + '…' : firstLine;
  return t || 'note';
}
function deriveSummary(text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 240 ? clean.slice(0, 239).trim() + '…' : clean;
}

function parseLinks(text) {
  const out = [];
  let m;
  BACKLINK_RE.lastIndex = 0;
  while ((m = BACKLINK_RE.exec(String(text))) !== null) out.push(m[1].trim());
  return out;
}

function yamlList(arr) {
  if (!arr || !arr.length) return '[]';
  return '[' + arr.map((x) => JSON.stringify(String(x))).join(', ') + ']';
}

// Build the §0.6 frontmatter from text + options. scopeKey = { scope, key } so the
// note records which feature(fid)/project(pseg) it belongs to.
function frontmatterFromText(text, { title, tags, supersedes, createdBy, session, scopeKey = {} } = {}) {
  return {
    title: title && String(title).trim() ? String(title).trim() : deriveTitle(text),
    summary: deriveSummary(text),
    'created-by': createdBy || 'agent',
    session: session || null,
    scope: scopeKey.scope || null,
    key: scopeKey.key || null,
    created: new Date().toISOString(),
    links: parseLinks(text),
    tags: Array.isArray(tags) ? tags : [],
    ...(supersedes ? { supersedes } : {}),
  };
}

function renderNote(fm, body, id) {
  const lines = ['---'];
  lines.push(`id: ${id}`);
  lines.push(`title: ${JSON.stringify(fm.title)}`);
  lines.push(`summary: ${JSON.stringify(fm.summary)}`);
  lines.push(`created-by: ${JSON.stringify(fm['created-by'])}`);
  lines.push(`session: ${fm.session == null ? 'null' : JSON.stringify(fm.session)}`);
  lines.push(`scope: ${fm.scope == null ? 'null' : JSON.stringify(fm.scope)}`);
  lines.push(`key: ${fm.key == null ? 'null' : JSON.stringify(fm.key)}`);
  lines.push(`created: ${JSON.stringify(fm.created)}`);
  lines.push(`links: ${yamlList(fm.links)}`);
  lines.push(`tags: ${yamlList(fm.tags)}`);
  if (fm.supersedes) lines.push(`supersedes: ${JSON.stringify(fm.supersedes)}`);
  if (fm['superseded-by']) lines.push(`superseded-by: ${JSON.stringify(fm['superseded-by'])}`);
  lines.push('---');
  return lines.join('\n') + '\n' + (body == null ? '' : body) + '\n';
}

// Write a brand-new atomic note into memory/<scope>/<key>/<id>.md.
// scopeKey = { scope, key }. Returns { notePath, id }.
function writeNote(scopeKey, fields, body) {
  const id = noteId();
  const dir = memoryDir(scopeKey.scope, scopeKey.key);
  const notePath = path.join(dir, `${id}.md`);
  const fm = (fields && (fields.title !== undefined && fields.summary !== undefined && fields.created !== undefined))
    ? fields // already a fully-built frontmatter object
    : frontmatterFromText(body || '', { ...(fields || {}), scopeKey });
  atomicWrite(notePath, renderNote(fm, body == null ? '' : body, id));
  return { notePath, id };
}

function readNote(absPath) {
  let raw;
  try { raw = fs.readFileSync(absPath, 'utf8'); } catch { return null; }
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: raw };
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      try { v = JSON.parse(v); } catch { v = v.slice(1, -1); }
    } else if (v === 'null') { v = null; }
    fm[kv[1]] = v;
  }
  return { fm, body: m[2] };
}

module.exports = {
  noteId, frontmatterFromText, writeNote, readNote, parseLinks,
  deriveTitle, deriveSummary, renderNote,
};
