// Atomic-note write path (invariant 5: the server is the only writer; every note
// is a brand-NEW uniquely-named file, never an in-place edit, so concurrent saves
// can't collide). Frontmatter uses the spec-verbatim hyphenated keys (`created-by`)
// even though the JS args are camelCase.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite } = require('./atomic');
const { memoryDir } = require('./layout');

const BACKLINK_RE = /\[\[([^\]]+)\]\]/g;

// Collision-free unique note id: sortable ms timestamp + short random suffix.
function noteId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

// Truncate text into a single-line summary (no LLM). title = first line / sentence.
function deriveTitle(text) {
  const firstLine = String(text).split('\n').map((l) => l.trim()).find((l) => l.length) || '';
  const t = firstLine.length > 80 ? firstLine.slice(0, 79).trim() + '…' : firstLine;
  return t || 'note';
}
function deriveSummary(text) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > 240 ? clean.slice(0, 239).trim() + '…' : clean;
}

// Parse the [[link]] targets from the note body (the authoritative source;
// frontmatter `links[]` is the convenience mirror per invariant 12).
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

// Build the §4 verbatim frontmatter object for a note from its text + options.
// scopeDesc = { project, feature, session } (the looked-up session's scope fields).
function frontmatterFromText(text, { title, tags, supersedes, createdBy, scopeDesc = {} } = {}) {
  const links = parseLinks(text);
  return {
    title: title && String(title).trim() ? String(title).trim() : deriveTitle(text),
    summary: deriveSummary(text),
    'created-by': createdBy || 'agent',
    feature: scopeDesc.feature || null,
    project: scopeDesc.project || null,
    created: new Date().toISOString(),
    links,
    tags: Array.isArray(tags) ? tags : [],
    ...(supersedes ? { supersedes } : {}),
  };
}

// Serialize a frontmatter object + body into a `---\n...\n---\nbody` markdown file.
function renderNote(fm, body, id) {
  const lines = ['---'];
  lines.push(`id: ${id}`);
  lines.push(`title: ${JSON.stringify(fm.title)}`);
  lines.push(`summary: ${JSON.stringify(fm.summary)}`);
  lines.push(`created-by: ${JSON.stringify(fm['created-by'])}`);
  lines.push(`feature: ${fm.feature == null ? 'null' : JSON.stringify(fm.feature)}`);
  lines.push(`project: ${fm.project == null ? 'null' : JSON.stringify(fm.project)}`);
  lines.push(`created: ${JSON.stringify(fm.created)}`);
  lines.push(`links: ${yamlList(fm.links)}`);
  lines.push(`tags: ${yamlList(fm.tags)}`);
  if (fm.supersedes) lines.push(`supersedes: ${JSON.stringify(fm.supersedes)}`);
  lines.push('---');
  return lines.join('\n') + '\n' + (body == null ? '' : body) + '\n';
}

// Write a brand-new atomic note into <scope>/memory/<id>.md. Returns { notePath, id }.
// `scope` is the level keyword; `scopeDesc` is the session's { project, feature, session }.
function writeNote(scope, scopeDesc, fields, body) {
  const id = noteId();
  const dir = memoryDir(scope, scopeDesc);
  const notePath = path.join(dir, `${id}.md`);
  const fm = fields.title !== undefined || fields['created-by'] !== undefined
    ? fields // already a frontmatter object
    : frontmatterFromText(body || '', { ...fields, scopeDesc });
  atomicWrite(notePath, renderNote(fm, body == null ? '' : body, id));
  return { notePath, id };
}

// Read + parse a note file's frontmatter (returns { fm, body } or null).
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
