// Graph reader + normalizer + live-fallback. Three pure-ish functions; no Express.
//
// The Memory page consumes ONE canonical shape { nodes, edges }. Two sources map
// into it: graphify's graphify-out/graph.json (the real build), and — when that's
// absent/stale — the live web.json backlink index (the honest degraded view).
//
// ESCAPING: nothing is escaped here. Node labels are LLM/vault-derived and MAY
// contain HTML metacharacters; the API stays raw JSON (data, not markup) and the
// UI escapes at render time (it owns DOM safety). This module must not crash on a
// malicious label — it only ever treats labels as strings.
const fs = require('fs');
const path = require('path');

const GRAPH_REL = path.join('graphify-out', 'graph.json');
const COST_REL = path.join('graphify-out', 'cost.json');
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24h staleness fallback

function graphPathFor(root) { return path.join(root, GRAPH_REL); }

// Read <root>/graphify-out/graph.json. Returns the parsed object (with a non-enumerable
// _mtimeMs + sibling cost attached) or null on missing/unreadable/parse error.
function readGraphJson(root) {
  const file = graphPathFor(root);
  let raw, st;
  try { st = fs.statSync(file); raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  parsed._mtimeMs = st.mtimeMs;
  // Best-effort sibling cost.json (graphify's cumulative cost tracker), for Home.
  try {
    const cost = JSON.parse(fs.readFileSync(path.join(root, COST_REL), 'utf8'));
    parsed._cost = cost;
  } catch { parsed._cost = null; }
  return parsed;
}

// Newest note mtime in the web index (ms), or 0 if none. Uses per-note file mtimes if
// the index records them under `.files` — web.json currently does not, so this returns
// 0 (rebuild-graph's idle gate is correspondingly more eager; an acceptable tradeoff).
function newestNoteMtime(webIndex) {
  if (!webIndex) return 0;
  const files = webIndex.files || {};
  const notes = webIndex.notes || {};
  let newest = 0;
  for (const rel of Object.keys(notes)) {
    const f = files[rel];
    if (f && typeof f.mtime === 'number' && f.mtime > newest) newest = f.mtime;
  }
  return newest;
}

// Staleness: a graph is stale if its file is older than the newest note write, OR
// older than maxAgeMs. A missing graph file is stale. graphMtime may be passed in
// (from readGraphJson's _mtimeMs) to avoid a second stat.
function isStale(graphPathOrMtime, webIndex, { now = Date.now, maxAgeMs = DEFAULT_MAX_AGE_MS } = {}) {
  let mtime;
  if (typeof graphPathOrMtime === 'number') {
    mtime = graphPathOrMtime;
  } else {
    try { mtime = fs.statSync(graphPathOrMtime).mtimeMs; } catch { return true; }
  }
  if (!mtime) return true;
  if (now() - mtime > maxAgeMs) return true;
  const newest = newestNoteMtime(webIndex);
  return newest > mtime;
}

// Map a graphify graph.json into the canonical { nodes, edges }. graphify's schema
// is not contractually stable, so read each field defensively and tolerate either
// `links` or `edges` for the edge array. Unknown fields are ignored.
function normalize(input) {
  if (!input || typeof input !== 'object') return { nodes: [], edges: [] };
  const rawNodes = Array.isArray(input.nodes) ? input.nodes : [];
  const rawEdges = Array.isArray(input.edges) ? input.edges
    : Array.isArray(input.links) ? input.links : [];

  const nodes = rawNodes.map((n, i) => {
    const id = n.id != null ? String(n.id) : `n${i}`;
    return {
      id,
      label: n.label != null ? String(n.label) : (n.name != null ? String(n.name) : id),
      community: n.community != null ? n.community : (n.group != null ? n.group : null),
      isGod: Boolean(n.isGod || n.is_god || n.god),
      superseded: Boolean(n.superseded),
      supersededBy: n.supersededBy != null ? n.supersededBy : (n['superseded-by'] != null ? n['superseded-by'] : null),
      type: n.type != null ? n.type : null,
      source_location: n.source_location != null ? n.source_location : (n.sourceLocation != null ? n.sourceLocation : null),
    };
  });

  const edges = rawEdges.map((e, i) => {
    const source = e.source != null ? String(e.source) : (e.from != null ? String(e.from) : null);
    const target = e.target != null ? String(e.target) : (e.to != null ? String(e.to) : null);
    return {
      id: e.id != null ? String(e.id) : `e${i}:${source}->${target}`,
      source,
      target,
      confidence: typeof e.confidence === 'number' ? e.confidence : (e.weight != null ? Number(e.weight) : null),
      relation: e.relation != null ? String(e.relation) : (e.label != null ? String(e.label) : null),
    };
  }).filter((e) => e.source != null && e.target != null);

  return { nodes, edges };
}

// Build the SAME canonical { nodes, edges } from the live web index. web.json.notes
// maps note-path -> { title, scope, key, session, superseded, supersededBy };
// web.json.backlinks maps note-path -> ARRAY of [[target]] strings (the live link
// index — an array of target strings, not a {links,backlinks} object). One node per
// note; one edge per resolved [[target]]. Targets are resolved to a note node by
// basename/title where possible; unresolved targets are dropped ("where possible").
function liveFallbackGraph(webIndex) {
  if (!webIndex || typeof webIndex !== 'object') return { nodes: [], edges: [] };
  const notes = webIndex.notes || {};
  const backlinks = webIndex.backlinks || {};

  const nodes = [];
  // Resolution index: a [[target]] string can be the note path, its basename
  // (with/without .md), or its title — map all of those to the canonical note id.
  const byKey = new Map();
  const addKey = (k, id) => { if (k && !byKey.has(k)) byKey.set(k, id); };

  for (const rel of Object.keys(notes)) {
    const meta = notes[rel] || {};
    const community = meta.scope === 'session'
      ? `${meta.project || '?'}/${meta.feature || '?'}/${meta.session || '?'}`
      : meta.scope === 'feature'
        ? `${meta.project || '?'}/${meta.feature || '?'}`
        : meta.scope === 'project'
          ? `${meta.project || '?'}`
          : (meta.scope || 'other');
    nodes.push({
      id: rel,
      label: meta.title != null ? String(meta.title) : path.basename(rel, '.md'),
      community,
      isGod: false,
      superseded: Boolean(meta.superseded),
      supersededBy: meta.supersededBy != null ? meta.supersededBy : null,
      type: 'note',
      source_location: rel,
    });
    addKey(rel, rel);
    const base = path.basename(rel);
    addKey(base, rel);
    addKey(path.basename(rel, '.md'), rel);
    if (meta.title) addKey(String(meta.title), rel);
  }

  const edges = [];
  const seen = new Set();
  for (const rel of Object.keys(backlinks)) {
    if (!byKey.has(rel)) continue; // edge source must be a known note node
    const targets = Array.isArray(backlinks[rel]) ? backlinks[rel] : [];
    for (const t of targets) {
      const key = String(t).trim();
      // try the raw target, then its basename, then basename minus .md
      const targetId = byKey.get(key)
        || byKey.get(path.basename(key))
        || byKey.get(path.basename(key, '.md'));
      if (!targetId) continue; // unresolved [[target]] — drop (degraded view)
      const id = `${rel}->${targetId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      edges.push({ id, source: rel, target: targetId, confidence: 1, relation: 'link' });
    }
  }

  return { nodes, edges };
}

module.exports = {
  readGraphJson, isStale, normalize, liveFallbackGraph,
  graphPathFor, newestNoteMtime, GRAPH_REL, COST_REL,
};
