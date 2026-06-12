// Server-owned roll-up index.html generator (Plan 3, Task 2 / invariant 4).
//
// THREE DISTINCT KINDS of index.html, never conflated:
//   1. the skill-owned artifact-internal index.html  (artifacts/<slug>/index.html)
//   2. the server-owned per-level roll-ups            (session.index.html / feature.index.html / project.index.html)
//   3. the server-owned vault-root roll-up            (VAULT_ROOT/index.html)
// This file emits ONLY kinds 2 + 3 — never the skill's artifact-internal page.
//
// Each roll-up is a standalone, file://-openable Phosphor-chrome page: a left-nav
// tree of the artifacts at/under its level + a right <iframe name="art"> (framed
// with a 2px border per Appendix A) showing the selected artifact. ALL agent-derived
// text (titles/slugs/labels) is HTML-escaped (spec §12). Both `*.index.html` and the
// bare `index.html` are in .graphifyignore so the graph never ingests them.
const path = require('path');
const { VAULT_ROOT, scopePath } = require('../vault/paths');
const { atomicWrite } = require('../vault/atomic');
const { getManifest } = require('../vault/manifest');

// HTML-escape every interpolated string (& < > " ').
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// The manifest artifact registry is an OBJECT keyed "<session>/<slug>" -> { path }
// (vault-relative path to the artifact's index.html). Re-derive richer records by
// parsing that vault-relative path back into scope segments. We layer the title/entry
// the handler passed in (kept in a side map) on top so the roll-up can show a human
// title without re-reading the file. titleFor(): key -> { title, entry }.
function records(titleFor = {}) {
  const m = getManifest();
  const out = [];
  for (const [key, a] of Object.entries(m.artifacts || {})) {
    const rel = a && a.path;
    if (!rel) continue;
    const parts = rel.split('/'); // projects/<p>/features/<f>/sessions/<s>/artifacts/<slug>/<entry...>
    const pi = parts.indexOf('projects');
    const fi = parts.indexOf('features');
    const si = parts.indexOf('sessions');
    const ai = parts.indexOf('artifacts');
    if (pi < 0 || fi < 0 || si < 0 || ai < 0) continue;
    const project = parts[pi + 1];
    const feature = parts[fi + 1];
    const session = parts[si + 1];
    const slug = parts[ai + 1];
    const entry = parts.slice(ai + 2).join('/') || 'index.html';
    const meta = titleFor[key] || {};
    out.push({
      key, project, feature, session, slug,
      entry: meta.entry || entry,
      title: meta.title || slug,
      // absolute path to the artifact's entry file, for relative-href computation
      abs: path.join(VAULT_ROOT, rel.split('/').slice(0, ai + 2).join('/'), meta.entry || entry),
    });
  }
  return out;
}

// Build a nested tree (project -> feature -> session -> [artifacts]) for a set of
// records, then render it as a left-nav <ul>. `depth` controls how much of the
// hierarchy is shown: the session page is a flat list; broader pages group.
function navHtml(recs, fromDir, depth) {
  if (recs.length === 0) {
    return '<div class="empty"># no artifacts yet</div>';
  }
  // Sort for deterministic output.
  const sorted = [...recs].sort((a, b) =>
    (a.project + a.feature + a.session + a.slug).localeCompare(b.project + b.feature + b.session + b.slug));

  const link = (r, isFirst) => {
    // Relative href from the roll-up's own dir to the artifact's entry file, so the
    // page is portable / openable via file://.
    let href = path.relative(fromDir, r.abs);
    if (path.sep === '\\') href = href.split('\\').join('/');
    return `<a class="leaf${isFirst ? ' first' : ''}" href="${esc(href)}" target="art" data-slug="${esc(r.slug)}">`
      + `<span class="tick">▸</span><span class="ttl">${esc(r.title)}</span>`
      + `<span class="slug">${esc(r.slug)}</span></a>`;
  };

  if (depth === 'session') {
    // Flat list of this session's artifacts.
    return '<ul class="tree">' + sorted.map((r, i) => `<li>${link(r, i === 0)}</li>`).join('') + '</ul>';
  }

  // Grouped tree. Group keys depend on the level: feature page groups by session;
  // project page groups by feature ▸ session; root page groups by project ▸ feature ▸ session.
  const levels = depth === 'feature' ? ['session']
    : depth === 'project' ? ['feature', 'session']
    : ['project', 'feature', 'session'];

  let first = true;
  const render = (items, li) => {
    if (li >= levels.length) {
      return items.map((r) => {
        const html = `<li>${link(r, first)}</li>`;
        first = false;
        return html;
      }).join('');
    }
    const field = levels[li];
    const groups = new Map();
    for (const r of items) {
      const g = r[field];
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(r);
    }
    let html = '';
    for (const [g, sub] of groups) {
      html += `<li class="group"><span class="ghead"># ${esc(g)}</span>`
        + `<ul class="tree">${render(sub, li + 1)}</ul></li>`;
    }
    return html;
  };
  return `<ul class="tree">${render(sorted, 0)}</ul>`;
}

// The standalone Phosphor-chrome page shell. No glow/scanlines; mono; 1px-bordered
// links, accent-on-hover; a comment-style "# artifacts" label; right iframe framed
// with a 2px border. firstHref defaults the iframe to the first artifact.
function page({ title, navInner, firstHref, count }) {
  const fh = firstHref ? esc(firstHref) : 'about:blank';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<style>
:root{
  --bg-0:#0a0e0c; --bg-1:#0e1411; --bg-2:#15201a;
  --text-1:#cfe3d6; --text-2:#8aa896; --text-3:#5c7567;
  --border-1:#16241d; --border-2:#284334;
  --accent:#4ade80;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  --radius-sm:2px;
}
*{box-sizing:border-box;}
html,body{height:100%;margin:0;}
body{background:var(--bg-0);color:var(--text-1);font-family:var(--font-mono);
  font-size:13px;line-height:1.5;display:flex;}
.nav{flex:0 0 280px;min-width:200px;max-width:42vw;height:100vh;overflow:auto;
  background:var(--bg-1);border-right:1px solid var(--border-1);padding:14px 12px;}
.nav h1{font-size:11px;font-weight:500;color:var(--text-3);margin:0 0 12px;
  letter-spacing:.04em;text-transform:none;}
.nav .meta{font-size:10px;color:var(--text-3);margin:0 0 14px;}
ul.tree{list-style:none;margin:0;padding:0;}
ul.tree ul.tree{margin-left:10px;padding-left:8px;border-left:1px solid var(--border-1);}
li{margin:2px 0;}
li.group>.ghead{display:block;color:var(--text-3);font-size:10px;margin:8px 0 3px;}
a.leaf{display:flex;align-items:baseline;gap:6px;text-decoration:none;
  color:var(--text-2);padding:5px 7px;border:1px solid var(--border-1);
  border-radius:var(--radius-sm);background:transparent;transition:border-color .12s,color .12s;}
a.leaf:hover{border-color:var(--accent);color:var(--text-1);}
a.leaf.active{border-color:var(--accent);color:var(--text-1);}
a.leaf .tick{color:var(--text-3);font-size:10px;}
a.leaf .ttl{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
a.leaf .slug{color:var(--text-3);font-size:10px;flex-shrink:0;}
.empty{color:var(--text-3);font-size:12px;padding:8px 0;}
.stage{flex:1;min-width:0;height:100vh;background:var(--bg-0);padding:14px;display:flex;}
iframe{flex:1;width:100%;height:100%;border:2px solid var(--border-2);
  border-radius:var(--radius-sm);background:#fff;}
.stage .placeholder{flex:1;display:grid;place-items:center;color:var(--text-3);
  border:2px dashed var(--border-2);border-radius:var(--radius-sm);}
</style>
</head>
<body>
<nav class="nav" aria-label="Artifacts">
  <h1># artifacts</h1>
  <div class="meta">${count} ${count === 1 ? 'artifact' : 'artifacts'}</div>
  ${navInner}
</nav>
<div class="stage">
  ${firstHref
    ? `<iframe name="art" title="artifact" src="${fh}"></iframe>`
    : '<div class="placeholder"># nothing to show yet</div>'}
</div>
<script>
// Highlight the active nav leaf; restore the iframe default on load.
(function(){
  var leaves = Array.prototype.slice.call(document.querySelectorAll('a.leaf'));
  function mark(el){ leaves.forEach(function(l){ l.classList.remove('active'); }); if(el) el.classList.add('active'); }
  var first = document.querySelector('a.leaf.first');
  if (first) mark(first);
  leaves.forEach(function(l){ l.addEventListener('click', function(){ mark(l); }); });
})();
</script>
</body>
</html>
`;
}

// Regenerate the four roll-ups bottom-up: session -> feature -> project -> root.
// `titleFor` (optional) maps "<session>/<slug>" -> { title, entry } so the human
// title survives even though the manifest only stores { path }.
function regenerateRollups({ project, feature, session }, titleFor = {}) {
  const all = records(titleFor);

  const write = (absFile, recs, depth, title) => {
    const dir = path.dirname(absFile);
    const navInner = navHtml(recs, dir, depth);
    const sorted = [...recs].sort((a, b) =>
      (a.project + a.feature + a.session + a.slug).localeCompare(b.project + b.feature + b.session + b.slug));
    let firstHref = null;
    if (sorted.length) {
      firstHref = path.relative(dir, sorted[0].abs);
      if (path.sep === '\\') firstHref = firstHref.split('\\').join('/');
    }
    atomicWrite(absFile, page({ title, navInner, firstHref, count: recs.length }));
  };

  // 1. session
  if (session) {
    const recs = all.filter((r) => r.project === project && r.feature === feature && r.session === session);
    write(path.join(scopePath({ project, feature, session }), 'session.index.html'), recs, 'session',
      `artifacts · ${session}`);
  }
  // 2. feature
  if (feature) {
    const recs = all.filter((r) => r.project === project && r.feature === feature);
    write(path.join(scopePath({ project, feature }), 'feature.index.html'), recs, 'feature',
      `artifacts · ${feature}`);
  }
  // 3. project — NOTE: scopePath({project}) appends features/Unfiled (feature
  // defaults), so the project dir is built directly: VAULT_ROOT/projects/<project>.
  if (project) {
    const recs = all.filter((r) => r.project === project);
    write(path.join(VAULT_ROOT, 'projects', project, 'project.index.html'), recs, 'project',
      `artifacts · ${project}`);
  }
  // 4. root
  write(path.join(VAULT_ROOT, 'index.html'), all, 'root', 'artifacts · all projects');
}

module.exports = { regenerateRollups, esc };
