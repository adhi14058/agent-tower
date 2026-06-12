// recall() is the LIVE source of truth (invariant 7): a BOUNDED read of a scope's
// note subtree through the web-index backlink slice — never an unbounded fs walk,
// never the graph. Flat, scope-as-data: recall(scope, key, query, opts). Skips
// _archive/. webindex.backlinks[rel] is a FLAT array of raw [[..]] target strings.
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { memoryDir } = require('./layout');
const { getWebIndex } = require('./webindex');
const { readNote } = require('./notes');
const { ARCHIVE_DIRNAME } = require('./policy');

const toAbs = (rel) => path.join(VAULT_ROOT, rel.split('/').join(path.sep));

// A vault-rel note path is "in this scope subtree" if it sits under the scope's
// memory dir and is NOT inside an _archive/ folder.
function inScope(rel, scopeMemDir) {
  const abs = toAbs(rel);
  const prefix = scopeMemDir.endsWith(path.sep) ? scopeMemDir : scopeMemDir + path.sep;
  if (!abs.startsWith(prefix)) return false;
  if (rel.split('/').includes(ARCHIVE_DIRNAME)) return false;
  return true;
}

const idOf = (rel) => path.basename(rel, '.md');

function scoreNote(query, fm, body) {
  if (!query) return 1;
  const q = query.toLowerCase();
  let score = 0;
  if (fm.title && String(fm.title).toLowerCase().includes(q)) score += 3;
  if (fm.summary && String(fm.summary).toLowerCase().includes(q)) score += 2;
  if (body && body.toLowerCase().includes(q)) score += 1;
  return score;
}

function snippetOf(query, fm, body) {
  if (!query) return fm.summary || '';
  const lines = String(body || '').split('\n');
  const q = query.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(q)) {
      return [lines[i - 1], lines[i], lines[i + 1]].filter((x) => x != null && x.trim()).join(' ').trim();
    }
  }
  return fm.summary || '';
}

// recall(scope, key, query, {depth, limit}) → { notes, truncated }.
function recall(scope, key, query, { depth = 1, limit = 20 } = {}) {
  const scopeMemDir = memoryDir(scope, key);
  const m = getWebIndex();
  const notes = m.notes || {};
  const backlinks = m.backlinks || {};

  const candidates = Object.keys(notes).filter((rel) => inScope(rel, scopeMemDir));

  const loaded = new Map();
  const load = (rel) => {
    if (loaded.has(rel)) return loaded.get(rel);
    const parsed = readNote(toAbs(rel)) || { fm: {}, body: '' };
    loaded.set(rel, parsed);
    return parsed;
  };

  const seedScores = new Map();
  for (const rel of candidates) {
    const { fm, body } = load(rel);
    const s = scoreNote(query, fm, body);
    if (s > 0) seedScores.set(rel, s);
  }

  const result = new Map(seedScores);
  let frontier = new Set(seedScores.keys());
  for (let d = 0; d < depth; d++) {
    const next = new Set();
    const frontierIds = new Set([...frontier].map(idOf));
    for (const rel of candidates) {
      if (result.has(rel)) continue;
      const linkIds = (backlinks[rel] || []).map((l) => idOf(String(l)));
      const frontierLinksHere = [...frontier].some((f) =>
        (backlinks[f] || []).map((l) => idOf(String(l))).includes(idOf(rel)));
      const linksToFrontier = linkIds.some((lid) => frontierIds.has(lid));
      if (frontierLinksHere || linksToFrontier) { result.set(rel, 0.5); next.add(rel); }
    }
    frontier = next;
    if (!frontier.size) break;
  }

  let rows = [...result.keys()].map((rel) => {
    const { fm, body } = load(rel);
    const slice = notes[rel] || {};
    return {
      path: rel,
      title: fm.title || slice.title || idOf(rel),
      summary: fm.summary || '',
      snippet: snippetOf(query, fm, body),
      score: result.get(rel),
      superseded: !!(fm['superseded-by'] || slice.superseded),
      created: fm.created || null,
    };
  });
  rows.sort((a, b) => (b.score - a.score) || String(b.created || '').localeCompare(String(a.created || '')));
  const truncated = rows.length > limit;
  rows = rows.slice(0, limit);
  return { notes: rows, truncated };
}

module.exports = { recall };
