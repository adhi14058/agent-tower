// recall() is the LIVE source of truth (invariant 7): a BOUNDED read of a scope's
// note subtree through the manifest backlink index — never an unbounded fs walk,
// never the graph. Bound both depth and result count. Skips _archive/.
//
// manifest.backlinks[rel] is a FLAT array of raw [[..]] target strings (frozen by
// Module 1's manifest schema). To traverse from a seed we invert at query time:
// resolve a note's id (basename) and scan in-scope notes whose backlink array
// contains it. We do not mutate the manifest shape.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { memoryDir, scopeDir } = require('./layout');
const { getManifest } = require('./manifest');
const { readNote } = require('./notes');
const { ARCHIVE_DIRNAME } = require('./policy');

const toRel = (abs) => path.relative(VAULT_ROOT, abs).split(path.sep).join('/');
const toAbs = (rel) => path.join(VAULT_ROOT, rel.split('/').join(path.sep));

// A vault-rel note path counts as "in this scope subtree" if it sits under the
// scope directory and is NOT inside an _archive/ folder. This one predicate gives
// both cross-session/scope bounding AND archive exclusion.
function inScope(rel, scopeAbsDir) {
  const abs = toAbs(rel);
  const prefix = scopeAbsDir.endsWith(path.sep) ? scopeAbsDir : scopeAbsDir + path.sep;
  if (!abs.startsWith(prefix)) return false;
  if (rel.split('/').includes(ARCHIVE_DIRNAME)) return false;
  return true;
}

// id (basename without .md) of a note rel path.
const idOf = (rel) => path.basename(rel, '.md');

// Score a note against a keyword query (case-insensitive). 0 = no match.
function scoreNote(query, fm, body) {
  if (!query) return 1; // list mode: every note "matches"
  const q = query.toLowerCase();
  let score = 0;
  if (fm.title && String(fm.title).toLowerCase().includes(q)) score += 3;
  if (fm.summary && String(fm.summary).toLowerCase().includes(q)) score += 2;
  if (body && body.toLowerCase().includes(q)) score += 1;
  return score;
}

// Snippet = the first matched line (±1 line) of body, or the summary in list mode.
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

// recall(scope keyword, scopeDesc, query, {depth, limit}). Returns { notes, truncated }.
function recall(scope, scopeDesc, query, { depth = 1, limit = 20 } = {}) {
  const scopeAbsDir = scopeDir(scope, scopeDesc);
  const m = getManifest();
  const notes = m.notes || {};
  const backlinks = m.backlinks || {};

  // Candidate universe: all manifest notes inside this scope subtree (non-archive).
  const candidates = Object.keys(notes).filter((rel) => inScope(rel, scopeAbsDir));

  // Load + score each candidate's content once.
  const loaded = new Map(); // rel -> { fm, body }
  const load = (rel) => {
    if (loaded.has(rel)) return loaded.get(rel);
    const parsed = readNote(toAbs(rel)) || { fm: {}, body: '' };
    loaded.set(rel, parsed);
    return parsed;
  };

  // Seed = keyword matches (or, in list mode, every candidate).
  const seedScores = new Map();
  for (const rel of candidates) {
    const { fm, body } = load(rel);
    const s = scoreNote(query, fm, body);
    if (s > 0) seedScores.set(rel, s);
  }

  // Expand along backlink edges up to `depth`. The frozen backlink array holds the
  // raw [[id]] targets a note links TO; we invert (who links to the seed) AND
  // follow forward (what the seed links to), both within scope.
  const result = new Map(seedScores); // rel -> score
  let frontier = new Set(seedScores.keys());
  for (let d = 0; d < depth; d++) {
    const next = new Set();
    const frontierIds = new Set([...frontier].map(idOf));
    for (const rel of candidates) {
      if (result.has(rel)) continue;
      const links = backlinks[rel] || [];
      const linkIds = links.map((l) => idOf(String(l)));
      // forward: a frontier note links to this candidate
      const frontierLinksHere = [...frontier].some((f) => {
        const fl = (backlinks[f] || []).map((l) => idOf(String(l)));
        return fl.includes(idOf(rel));
      });
      // backward: this candidate links to a frontier note
      const linksToFrontier = linkIds.some((lid) => frontierIds.has(lid));
      if (frontierLinksHere || linksToFrontier) {
        result.set(rel, 0.5); // edge-reached, lower than a keyword hit
        next.add(rel);
      }
    }
    frontier = next;
    if (!frontier.size) break;
  }

  // Build, sort by score desc then newest first, cap at limit.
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
