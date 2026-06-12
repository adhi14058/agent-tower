// Server-owned roll-up index.html generator (invariant 4).
//
// Plan 2/4 refines: the FLAT vault dropped project/feature from artifact paths, so the
// old per-level (session/feature/project) roll-up tree — which grouped on those path
// segments — no longer has a faithful flat equivalent without per-artifact meta
// lookups. Until the later plan rewrites this, regenerateRollups() is reduced to a
// minimal, safe version: it writes a single VAULT_ROOT/index.html listing every
// artifact in web.json. EVERYTHING is wrapped in try/catch so artifact registration
// (the sole caller) can never fail on a roll-up error.
//
// ALL agent-derived text (titles/slugs) is HTML-escaped (spec §12). Both `*.index.html`
// and the bare `index.html` are in .graphifyignore so the graph never ingests them.
const path = require('path');
const { VAULT_ROOT } = require('../vault/layout');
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

// The standalone Phosphor-chrome page shell (minimal list form).
function page(rows) {
  const body = rows.length
    ? `<ul class="tree">${rows}</ul>`
    : '<div class="empty"># no artifacts yet</div>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>artifacts · all sessions</title>
<style>
:root{
  --bg-0:#0a0e0c; --bg-1:#0e1411;
  --text-1:#cfe3d6; --text-2:#8aa896; --text-3:#5c7567;
  --border-1:#16241d; --accent:#4ade80;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
  --radius-sm:2px;
}
*{box-sizing:border-box;}
html,body{height:100%;margin:0;}
body{background:var(--bg-0);color:var(--text-1);font-family:var(--font-mono);
  font-size:13px;line-height:1.5;padding:20px;}
h1{font-size:11px;font-weight:500;color:var(--text-3);margin:0 0 14px;letter-spacing:.04em;}
ul.tree{list-style:none;margin:0;padding:0;}
li{margin:3px 0;}
a.leaf{display:flex;align-items:baseline;gap:8px;text-decoration:none;color:var(--text-2);
  padding:5px 8px;border:1px solid var(--border-1);border-radius:var(--radius-sm);
  transition:border-color .12s,color .12s;}
a.leaf:hover{border-color:var(--accent);color:var(--text-1);}
a.leaf .slug{color:var(--text-3);font-size:10px;}
.empty{color:var(--text-3);font-size:12px;padding:8px 0;}
</style>
</head>
<body>
<h1># artifacts</h1>
${body}
</body>
</html>
`;
}

// Regenerate the (root-only) roll-up. Signature kept for the caller (index.js); the
// {project,feature,session} target + titleFor map are accepted but, in this minimal
// form, only the global artifact list is rendered. Never throws.
function regenerateRollups(_target, titleFor = {}) {
  try {
    const idx = getWebIndex();
    const arts = Object.values(idx.artifacts || {});
    arts.sort((a, b) => `${a.session}/${a.slug}`.localeCompare(`${b.session}/${b.slug}`));
    const rows = arts.map((a) => {
      const meta = titleFor[`${a.session}/${a.slug}`] || {};
      const title = meta.title || a.title || a.slug;
      const href = esc((a.path || '').split('/').map(encodeURIComponent).join('/'));
      return `<li><a class="leaf" href="${href}" target="_blank">`
        + `<span class="ttl">${esc(title)}</span>`
        + `<span class="slug">${esc(a.session)}/${esc(a.slug)}</span></a></li>`;
    }).join('');
    atomicWrite(path.join(VAULT_ROOT, 'index.html'), page(rows));
  } catch { /* derived roll-up — a failure must never break artifact registration */ }
}

module.exports = { regenerateRollups, esc };
