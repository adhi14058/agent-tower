// Server-owned per-layer roll-up index.html generator (invariant 4, Plan 4 §4).
//
// The FLAT vault keys artifacts by session/slug and carries project/feature as session
// META fields, so the roll-ups are derived from web.json + each session's scope fields
// (not from path ancestors). Three `file://`-openable Slate-chrome pages — a left-nav
// tree of artifact links + a right `<iframe name="art">` (2px --border-2 frame) — with
// counts / recency / grouping:
//   - feature → features/<fid>/feature.index.html      (the feature's sessions' artifacts)
//   - project → assets/rollups/project-<pseg>.index.html (the repo's artifacts)
//   - root    → vault/index.html                        (everything: project→feature→session)
// Root keeps its existing location (already graphify-ignored as `index.html`); the
// project page lives in assets/rollups/ (no projects/<pseg>/ dir exists in the flat
// layout). ALL agent-derived text (titles/slugs) is HTML-escaped (spec §16). EVERYTHING
// is wrapped in try/catch so artifact registration (the sole caller) never fails on a
// roll-up error.
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT, featureDir, rollupsDir } = require('../vault/layout');
const { sanitizeSeg } = require('../vault/paths');
const { atomicWrite } = require('../vault/atomic');
const { getWebIndex } = require('../vault/webindex');

// HTML-escape every interpolated string (& < > " ').
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Relative file:// href from a roll-up file's dir to an artifact entry (vault-relative
// a.path). Each segment is encoded so spaces/unicode in a slug resolve when opened.
function relHref(rollupAbs, artifactRelPath) {
  const rel = path.relative(path.dirname(rollupAbs), path.join(VAULT_ROOT, artifactRelPath));
  return rel.split(path.sep).map(encodeURIComponent).join('/');
}

// The Slate-chrome page shell: left nav (escaped tree) + right framed iframe.
function page(title, count, nav) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<style>
:root{
  --bg-0:#0f1419; --bg-1:#151b23; --text-1:#c7d1db; --text-2:#8a97a6; --text-3:#5b6675;
  --border-1:#1f2731; --border-2:#cdd6e0; --accent:#62a8ea; --radius-sm:4px;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
}
*{box-sizing:border-box;}
html,body{height:100%;margin:0;}
body{background:var(--bg-0);color:var(--text-1);font-family:var(--font-mono);font-size:13px;
  display:flex;height:100vh;}
nav{width:300px;flex:0 0 300px;overflow:auto;border-right:1px solid var(--border-1);padding:16px;}
main{flex:1;min-width:0;padding:14px;display:flex;}
h1{font-size:12px;font-weight:500;color:var(--text-3);margin:0 0 12px;letter-spacing:.04em;}
.grp{margin:10px 0 4px;color:var(--text-2);font-size:11px;letter-spacing:.03em;}
.grp.sub{margin-left:10px;color:var(--text-3);}
ul{list-style:none;margin:0;padding:0;}
li{margin:2px 0;}
a.leaf{display:block;text-decoration:none;color:var(--text-2);padding:4px 8px;
  border:1px solid var(--border-1);border-radius:var(--radius-sm);transition:border-color .12s,color .12s;}
a.leaf:hover{border-color:var(--accent);color:var(--text-1);}
a.leaf .slug{color:var(--text-3);font-size:10px;display:block;}
.empty{color:var(--text-3);font-size:12px;}
iframe{flex:1;width:100%;height:100%;background:#fff;border:2px solid var(--border-2);border-radius:var(--radius-sm);}
</style>
</head>
<body>
<nav>
<h1># ${esc(title)} · ${count}</h1>
${nav || '<div class="empty"># no artifacts yet</div>'}
</nav>
<main><iframe name="art" title="artifact"></iframe></main>
</body>
</html>
`;
}

// One artifact link (opens in the right iframe). title decorated from titleFor.
function leaf(rollupAbs, a, titleFor) {
  const meta = titleFor[a.id] || titleFor[`${a.session}/${a.slug}`] || {};
  const title = meta.title || a.title || a.slug;
  const href = relHref(rollupAbs, a.path);
  return `<li><a class="leaf" href="${esc(href)}" target="art">`
    + `<span class="ttl">${esc(title)}</span>`
    + `<span class="slug">${esc(a.type || 'html')} · ${esc(a.slug)}</span></a></li>`;
}

// Sort newest-first with a stable key tiebreak (mtimes can collide on fast writes).
function byRecency(a, b) { return (b.created - a.created) || a.key.localeCompare(b.key); }

// Group a flat artifact list by a sequence of key-extractor fns, rendering escaped group
// headers + the leaves. labelFor maps a raw key to its display label.
function groupedNav(rollupAbs, arts, titleFor, levels, labelFor) {
  if (!arts.length) return '';
  const out = [];
  const recurse = (items, depth) => {
    if (depth >= levels.length) {
      out.push('<ul>' + items.slice().sort(byRecency).map((a) => leaf(rollupAbs, a, titleFor)).join('') + '</ul>');
      return;
    }
    const keyOf = levels[depth];
    const groups = new Map();
    for (const a of items) {
      const k = keyOf(a) || '(none)';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(a);
    }
    for (const k of [...groups.keys()].sort()) {
      out.push(`<div class="grp${depth ? ' sub' : ''}">${esc(labelFor(k))}</div>`);
      recurse(groups.get(k), depth + 1);
    }
  };
  recurse(arts, 0);
  return out.join('');
}

// Regenerate root + the registered artifact's feature + project roll-ups. Best-effort.
function regenerateRollups(target = {}, titleFor = {}) {
  let idx;
  try { idx = getWebIndex(); } catch { return; }
  const arts = Object.values(idx.artifacts || {});
  const sessFeature = (a) => (idx.sessions[a.session] || {}).feature || null;
  const sessProject = (a) => (idx.sessions[a.session] || {}).project || null;
  const featLabel = (fid) => (idx.features[fid] || {}).name || fid;

  // root → vault/index.html (everything, grouped project → feature → session)
  try {
    const abs = path.join(VAULT_ROOT, 'index.html');
    const nav = groupedNav(abs, arts, titleFor,
      [sessProject, sessFeature, (a) => a.session],
      (k) => idx.features[k] ? featLabel(k) : k);
    atomicWrite(abs, page('artifacts · all', arts.length, nav));
  } catch { /* derived — never break registration */ }

  // feature → features/<fid>/feature.index.html (grouped by session)
  if (target.feature) {
    try {
      const fid = target.feature;
      const abs = path.join(featureDir(fid), 'feature.index.html');
      const own = arts.filter((a) => sessFeature(a) === fid);
      const nav = groupedNav(abs, own, titleFor, [(a) => a.session], (k) => k);
      atomicWrite(abs, page(`feature · ${featLabel(fid)}`, own.length, nav));
    } catch { /* ignore */ }
  }

  // project → assets/rollups/project-<pseg>.index.html (grouped feature → session)
  if (target.project) {
    try {
      const pseg = target.project;
      const abs = path.join(rollupsDir(), `project-${sanitizeSeg(pseg)}.index.html`);
      const own = arts.filter((a) => sessProject(a) === pseg);
      const nav = groupedNav(abs, own, titleFor, [sessFeature, (a) => a.session],
        (k) => idx.features[k] ? featLabel(k) : k);
      atomicWrite(abs, page(`project · ${pseg}`, own.length, nav));
    } catch { /* ignore */ }
  }
}

module.exports = { regenerateRollups, esc };
