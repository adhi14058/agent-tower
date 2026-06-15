// v6 §5d — fuzzy search across EVERYTHING. A boot-built, in-memory text index over the
// derived web.json entities (features, sessions, projects, artifacts) PLUS note/memory
// bodies (the markdown under memory/** and preferences/). Queried by GET /api/search?q=,
// refreshed incrementally on note/artifact writes.
//
// Entries are type-tagged `{ type, id, title, snippet, route }` so the client can route a
// hit (open feature / activate session / open project / open the artifact drawer / open the
// note in the Vault). `score()` reuses the same subsequence ranker the ⌘K palette uses
// (lower = better; Infinity = no match), so search ordering is consistent with the palette.
//
// Cost note (REVIEW-ME): the boot index reads each live note file once (already cheap — the
// vault is small and notes are short). web.json is already in memory (getWebIndex), so the
// entity half is free. If a vault ever grew huge this could become a query-time scan; today
// the eager index is the simpler, faster choice and is documented as such in the progress file.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./vault/paths');
const { getWebIndex } = require('./vault/webindex');
const { readNote } = require('./vault/notes');

// Subsequence fuzzy match + score (lower = better; Infinity = no match). Verbatim port of
// the ⌘K palette's fuzzyScore so the two surfaces rank identically. A perfectly adjacent
// match can score negative (adjacency reward), so only Infinity means "no match".
function fuzzyScore(needle, hay) {
  const n = String(needle || '').toLowerCase();
  const h = String(hay || '').toLowerCase();
  if (!n) return 0;
  let hi = 0; let score = 0; let lastHit = -1;
  for (let ni = 0; ni < n.length; ni++) {
    const c = n[ni];
    const found = h.indexOf(c, hi);
    if (found === -1) return Infinity;
    score += found - hi;
    if (lastHit !== -1 && found === lastHit + 1) score -= 1;
    lastHit = found;
    hi = found + 1;
  }
  return score;
}

// type weights bias the merged ranking when scores tie across kinds — exact entity matches
// (feature/session/project) should beat a body-text note hit at the same fuzzy score.
const TYPE_WEIGHT = { feature: 0, session: 0, project: 0, artifact: 1, note: 2 };

// The live index — an array of entries rebuilt at boot and patched incrementally.
let entries = [];

const toRel = (abs) => path.relative(VAULT_ROOT, abs).split(path.sep).join('/');

// A one-line, length-bounded snippet of arbitrary text (newlines collapsed).
function snippetOf(text, max = 120) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

// ── per-kind index builders ────────────────────────────────────────────────────
// Each returns a flat array of entries. Kept small + independent so refresh(kind) can
// rebuild just one slice. `body` (search-only haystack, never returned) holds the extra
// text we match against beyond the title.

function indexEntities(idx) {
  const out = [];
  for (const f of Object.values(idx.features || {})) {
    if (f.archived) continue; // archived features are off the active surfaces (§9b)
    out.push({ type: 'feature', id: f.id, title: f.name || f.slug || f.id,
      snippet: `feature · ${(f.projects || []).length} repo${(f.projects || []).length === 1 ? '' : 's'}`,
      route: { kind: 'feature', fid: f.id }, body: '' });
  }
  for (const s of Object.values(idx.sessions || {})) {
    if (s.reserved || s.archived) continue;
    const title = s.name || s.label || s.id;
    out.push({ type: 'session', id: s.id, title,
      snippet: snippetOf(s.snippet || s.project || ''),
      route: { kind: 'session', id: s.id }, body: `${s.label || ''} ${s.project || ''}` });
  }
  for (const p of Object.values(idx.projects || {})) {
    out.push({ type: 'project', id: p.pseg, title: p.name || p.pseg,
      snippet: snippetOf(p.path || ''),
      route: { kind: 'project', pseg: p.pseg }, body: p.path || '' });
  }
  return out;
}

function indexArtifacts(idx) {
  const out = [];
  for (const a of Object.values(idx.artifacts || {})) {
    out.push({ type: 'artifact', id: a.id, title: a.title || a.slug || a.id,
      snippet: snippetOf(`${a.type || 'artifact'} · ${a.slug || ''}`),
      route: { kind: 'artifact', id: a.id }, body: a.slug || '' });
  }
  return out;
}

// Note bodies live as markdown under memory/feature/<fid>/, memory/project/<pseg>/, and
// preferences/. We reuse web.json.notes (already keyed by vault-rel path with scope/key)
// to know WHICH files to read, then read each body for the match haystack. A note routes
// to the Vault page at its rel path.
function indexNotes(idx) {
  const out = [];
  for (const [rel, note] of Object.entries(idx.notes || {})) {
    if (note.superseded) continue; // superseded notes are off the live surface
    const abs = path.join(VAULT_ROOT, rel.split('/').join(path.sep));
    let body = '';
    try { const parsed = readNote(abs); if (parsed) body = parsed.body || ''; } catch { /* gone — skip body */ }
    out.push({ type: 'note', id: rel, title: note.title || rel.split('/').pop(),
      snippet: snippetOf(note.summary || body),
      route: { kind: 'note', path: rel },
      body: `${note.summary || ''} ${body}` });
  }
  return out;
}

// ── public API ────────────────────────────────────────────────────────────────

// Build the full in-memory index from the current web.json + note files.
function buildIndex() {
  let idx;
  try { idx = getWebIndex(); } catch { idx = { features: {}, sessions: {}, projects: {}, artifacts: {}, notes: {} }; }
  entries = [
    ...indexEntities(idx),
    ...indexArtifacts(idx),
    ...indexNotes(idx),
  ];
  return entries.length;
}

// Incrementally rebuild one slice. `note` and `artifact` are the cheap hooks called after a
// note/artifact write; `entity`/`all` rebuild more. Best-effort: a refresh never throws into
// its caller (the write path stays the source of truth; the index is derived).
function refresh(kind) {
  try {
    const idx = getWebIndex();
    if (kind === 'note') {
      entries = entries.filter((e) => e.type !== 'note').concat(indexNotes(idx));
    } else if (kind === 'artifact') {
      entries = entries.filter((e) => e.type !== 'artifact').concat(indexArtifacts(idx));
    } else if (kind === 'entity') {
      entries = entries.filter((e) => e.type === 'note' || e.type === 'artifact').concat(indexEntities(idx));
    } else {
      buildIndex();
    }
  } catch { /* derived — a failed refresh leaves the prior index (rebuilt next boot) */ }
  return entries.length;
}

// Query the index. Returns ranked, type-tagged `{ type, id, title, snippet, route }` (the
// internal `body`/`score` are stripped). Empty query → []. `limit` bounds the result set.
function search(q, { limit = 30 } = {}) {
  const needle = String(q || '').trim();
  if (!needle) return [];
  const scored = [];
  for (const e of entries) {
    // match against title first, then the body haystack; take the better (lower) score.
    const s = Math.min(fuzzyScore(needle, e.title), fuzzyScore(needle, e.body || ''));
    if (s === Infinity) continue;
    scored.push({ e, s });
  }
  scored.sort((a, b) => (a.s - b.s) || ((TYPE_WEIGHT[a.e.type] || 0) - (TYPE_WEIGHT[b.e.type] || 0)));
  return scored.slice(0, limit).map(({ e }) => ({
    type: e.type, id: e.id, title: e.title, snippet: e.snippet, route: e.route,
  }));
}

module.exports = { buildIndex, refresh, search, fuzzyScore, _entries: () => entries };
