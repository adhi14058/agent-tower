// Type-aware, headless, degrade-safe artifact thumbnails (Plan 4 §3, spec §17 backstop).
//
// On POST /api/artifacts the route calls renderThumbnail(session, slug) fire-and-forget.
// It renders the artifact through the SAME type-aware shape the pill viewer uses (html →
// the page itself; md/json/code → a minimal light render page; svg/image → inline in a
// light frame), screenshots it headless with Playwright, and caches `thumb.png` beside
// the entry (atomic temp+rename). ONE render per registration.
//
// EVERYTHING is gated + degrade-safe (the spec's assumption-to-verify is that Playwright
// can render self-contained artifacts headless in this environment):
//   - FLEET_DISABLE_THUMBNAILS=1 → skip entirely (the e2e suite sets this; it must never
//     launch a browser). Returns {ok:false, reason:'disabled'}.
//   - Playwright absent (optionalRequire) or launch throws → {ok:false}, thumb stays null.
//   - ANY failure → logged once, never thrown into the request path. The gallery/pills
//     then render a type-badge metadata card (no thumbnail).
const fs = require('fs');
const path = require('path');
const { artifactStoreDir } = require('../vault/layout');
const { atomicWrite } = require('../vault/atomic');
const { getWebIndex, writeWebIndex } = require('../vault/webindex');

// require('playwright') without crashing if it isn't installed (it's an OPTIONAL runtime
// dep — gated here so a missing browser engine degrades gracefully, never errors).
function optionalRequire(name) {
  try { return require(name); } catch { return null; }
}

// HTML-escape for the minimal render pages (artifact bytes are LLM/skill-authored).
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// The light render page for a NON-html entry. Mirrors the viewer's type-aware modes; kept
// minimal + self-contained (no external fonts so the headless render is deterministic).
function renderPageFor(type, bytes) {
  const text = bytes.toString('utf8');
  let inner;
  if (type === 'md') {
    inner = `<pre class="doc">${esc(text)}</pre>`;
  } else if (type === 'json' || type === 'code') {
    inner = `<pre class="code">${esc(text)}</pre>`;
  } else if (type === 'svg') {
    inner = text; // trusted into the headless render only (never served to a user)
  } else {
    inner = `<pre class="code">${esc(text)}</pre>`;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;background:#fff;color:#1c2530;font-family:-apple-system,Segoe UI,Roboto,sans-serif;}
    .doc{padding:24px;white-space:pre-wrap;word-break:break-word;font-size:15px;line-height:1.5;}
    .code{padding:20px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,Menlo,monospace;font-size:13px;}
    svg{max-width:100%;max-height:100%;display:block;margin:auto;}
  </style></head><body>${inner}</body></html>`;
}

// Render + cache the thumbnail. Returns { ok, reason? }. Never throws.
// aid = the first-class artifact id (Artifacts v2); renders from the id-keyed store.
async function renderThumbnail(aid) {
  if (process.env.FLEET_DISABLE_THUMBNAILS === '1') return { ok: false, reason: 'disabled' };

  const idx = getWebIndex();
  const rec = idx.artifacts[aid];
  if (!rec) return { ok: false, reason: 'not-indexed' };

  const dir = artifactStoreDir(aid);
  const entryAbs = path.join(dir, rec.entry);
  if (!fs.existsSync(entryAbs)) return { ok: false, reason: 'entry-missing' };

  const playwright = optionalRequire('playwright');
  if (!playwright || !playwright.chromium) return { ok: false, reason: 'playwright-unavailable' };

  let browser = null;
  try {
    browser = await playwright.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
    if (rec.type === 'html') {
      await page.goto('file://' + entryAbs, { waitUntil: 'load', timeout: 8000 });
    } else {
      const bytes = fs.readFileSync(entryAbs);
      await page.setContent(renderPageFor(rec.type, bytes), { waitUntil: 'load', timeout: 8000 });
    }
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 1000, height: 700 } });
    atomicWrite(path.join(dir, 'thumb.png'), png);

    // Patch the live index (server is the sole web.json mutator — invariant 4).
    const live = getWebIndex();
    if (live.artifacts[aid]) { live.artifacts[aid].thumb = 'thumb.png'; writeWebIndex(live); }
    return { ok: true };
  } catch (e) {
    // Degrade backstop (spec §17): log once, leave thumb:null, never throw.
    console.warn(`[thumbnail] render failed for ${aid}: ${e && e.message ? e.message : e}`);
    return { ok: false, reason: 'render-failed' };
  } finally {
    if (browser) { try { await browser.close(); } catch { /* ignore */ } }
  }
}

module.exports = { renderThumbnail, renderPageFor };
