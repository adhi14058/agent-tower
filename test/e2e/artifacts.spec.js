// Plan 4 Artifacts — server pipeline, FLAT + MULTI-TYPE. Fixture-based: the real
// html-over-md skill needs a live agent, so we NEVER invoke it; we drop a fixture file on
// disk under the session's flat artifacts dir (sessions/<id>/artifacts/<slug>/<entry>) and
// exercise POST /api/artifacts. Thumbnails are disabled by the harness default
// (FLEET_DISABLE_THUMBNAILS=1) — the suite never headless-renders; the degrade path +
// seeded-fixture serving are asserted deterministically.
//
// Covers Plan-4 §7: 1 multi-type registration · 2 entry default/cold-pick · 3 flat serving
// + multi-file resolution · 4 gallery feed · 5 thumbnail degrade + fixture serving ·
// 8 flat roll-ups · 8b rebuild idempotency · 9 broadcast carries type. (§6/§7 gallery UI +
// drawer reuse live in gallery.spec.js; the per-session pill UI in artifacts-ui.spec.js.)
const { test, expect } = require('@playwright/test');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');

// Mirror the server's deterministic artifact id (Artifacts v2): sha1(createdBy:slug)[:12].
const aidFor = (createdBy, slug) =>
  crypto.createHash('sha1').update(`${createdBy}:${slug}`).digest('hex').slice(0, 12);

const CWD = process.cwd();
const HOOKS = path.join(__dirname, '..', '..', 'hooks');

// A minimal valid 1x1 PNG (fixture thumbnail — never a live headless render).
const PNG_FIXTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function post(baseURL, p, body) {
  const res = await fetch(`${baseURL}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function newSession(baseURL, extra) {
  const r = await post(baseURL, '/api/sessions', { path: CWD, cmd: 'cat', ...(extra || {}) });
  expect(r.status).toBe(201);
  return r.json;
}

// FLAT artifacts dir for a session = sessions/<id>/artifacts.
const artifactsDir = (vaultDir, id) => path.join(vaultDir, 'sessions', id, 'artifacts');

// Drop a fixture artifact entry on disk; returns its slug dir.
function seedFile(vaultDir, id, slug, name, content = '<h1>fixture</h1>') {
  const dir = path.join(artifactsDir(vaultDir, id), slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

// Patch a session's meta.json tags[] on disk (the gallery feed reads meta fresh).
function setTags(vaultDir, id, tags) {
  const p = path.join(vaultDir, 'sessions', id, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(p, 'utf8'));
  meta.tags = tags;
  fs.writeFileSync(p, JSON.stringify(meta));
}

// Id-keyed file URL (Artifacts v2 — flat 2-segment store route /file/<id>/<entry...>).
function fileUrl(baseURL, aid, entry) {
  const seg = (x) => encodeURIComponent(x);
  const e = (entry || 'index.html').split('/').map(seg).join('/');
  return `${baseURL}/api/artifacts/file/${seg(aid)}/${e}`;
}

// Find any *.tmp under a dir (atomicity check).
function strayTmp(root) {
  const out = [];
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name.endsWith('.tmp')) out.push(abs);
    }
  };
  walk(root);
  return out;
}

function runArtifactHook(stdinObj, env) {
  return execFileSync('bash', [path.join(HOOKS, 'post-tool-use-artifact.sh')], {
    input: JSON.stringify(stdinObj), env: { ...process.env, ...env }, encoding: 'utf8',
  });
}

// §7.1 — every supported type registers with the right `type`; unsupported is rejected.
test('multi-type: html/md/json/svg register with the right type; .exe → 400', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const cases = [
      ['p_html', 'index.html', 'html'],
      ['p_md', 'note.md', 'md'],
      ['p_json', 'data.json', 'json'],
      ['p_svg', 'pic.svg', 'svg'],
    ];
    for (const [slug, name] of cases) seedFile(srv.vaultDir, s.id, slug, name, name.endsWith('.svg') ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : 'x');
    for (const [slug, name] of cases) {
      const r = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug, entry: name });
      expect(r.status).toBe(200);
    }
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const byslug = Object.fromEntries(m.json.artifacts.map((a) => [a.slug, a]));
    for (const [slug, , type] of cases) expect(byslug[slug].type).toBe(type);

    // Unsupported entry type → 400 (rejected before the file is even consulted).
    const bad = await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'p_html', entry: 'evil.exe' });
    expect(bad.status).toBe(400);
  } finally { await srv.stop(); }
});

// §7.2 — Artifacts v2: the entry is fixed at REGISTRATION (default index.html, or the
// explicit POST entry) and persisted in the store meta.json. A cold rebuild re-keys the
// store by id and preserves each registered entry/type — no disk entry-pick.
test('entry is registration-fixed; cold rebuild preserves it (default index.html; explicit note.md)', async () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-pick-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    // (1) default entry: a slug with index.html, POST with NO entry.
    seedFile(srv.vaultDir, s.id, 'withindex', 'index.html');
    expect((await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'withindex' })).status).toBe(200);
    // (2) a non-html bundle is registered EXPLICITLY with its entry (note.md).
    seedFile(srv.vaultDir, s.id, 'onlymd', 'note.md', '# only md');
    expect((await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'onlymd', entry: 'note.md' })).status).toBe(200);

    // Restart → cold rebuildWebIndex() scans the id-keyed store from meta.json.
    await srv.stop();
    srv = await startServer({ vaultDir });
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const byslug = Object.fromEntries(m.json.artifacts.map((a) => [a.slug, a]));
    expect(byslug.withindex.entry).toBe('index.html');
    expect(byslug.onlymd.entry).toBe('note.md');  // the registered entry survives the rebuild
    expect(byslug.onlymd.type).toBe('md');
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

// §7.3 — flat serving by content-type; the old 5-segment route is gone.
test('flat serving: file route returns bytes by type; old 5-segment route is 404', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'h', 'index.html', '<h1>flat-body</h1>');
    seedFile(srv.vaultDir, s.id, 'j', 'data.json', '{"k":1}');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'h' });
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'j', entry: 'data.json' });

    const html = await fetch(fileUrl(srv.baseURL, aidFor(s.id, 'h'), 'index.html'));
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toMatch(/text\/html/);
    expect(await html.text()).toContain('flat-body');

    const json = await fetch(fileUrl(srv.baseURL, aidFor(s.id, 'j'), 'data.json'));
    expect(json.status).toBe(200);
    expect(json.headers.get('content-type')).toMatch(/application\/json/);

    // The old session/slug 3-segment file route no longer resolves (id-keyed route → 404).
    const old = await fetch(`${srv.baseURL}/api/artifacts/file/${encodeURIComponent(s.id)}/h/index.html`);
    expect(old.status).toBe(404);
  } finally { await srv.stop(); }
});

// §7.3 — a multi-file artifact's RELATIVE sub-resources resolve against the id-keyed
// entry URL (regression guard for the path scheme; + traversal stays 400).
test('multi-file artifact: relative sub-resources resolve against the id-keyed entry URL', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'demo 1' }); // feature name with a space
    const dir = seedFile(srv.vaultDir, s.id, 'handbook',
      'index.html', '<!doctype html><link rel="stylesheet" href="assets/atlas.css"><a href="pages/x.html">x</a>');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'atlas.css'), 'body{color:#bada55}');
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pages', 'x.html'), '<h1>page x</h1>');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'handbook' });
    const hbId = aidFor(s.id, 'handbook');

    const indexUrl = fileUrl(srv.baseURL, hbId, 'index.html');
    expect((await fetch(indexUrl)).status).toBe(200);

    const css = await fetch(new URL('assets/atlas.css', indexUrl).toString());
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toMatch(/text\/css/);
    expect(await css.text()).toContain('#bada55');

    const page = await fetch(new URL('pages/x.html', indexUrl).toString());
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(await page.text()).toContain('page x');

    // Traversal stays rejected (encoded slashes keep `..` inside one splat segment).
    const bad = await fetch(`${srv.baseURL}/api/artifacts/file/${encodeURIComponent(hbId)}/..%2f..%2f..%2fetc%2fpasswd`);
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain('root:');
  } finally { await srv.stop(); }
});

// §7.4 — gallery feed lists every artifact with the full enriched shape.
test('gallery feed: GET /api/artifacts lists all with type/title/thumb/project/feature/session/tags/created', async () => {
  const srv = await startServer();
  try {
    const s1 = await newSession(srv.baseURL, { feature: 'Auth' });
    const s2 = await newSession(srv.baseURL, { feature: 'Billing' });
    seedFile(srv.vaultDir, s1.id, 'a', 'index.html');
    seedFile(srv.vaultDir, s2.id, 'b', 'note.md', '# b');
    await post(srv.baseURL, '/api/artifacts', { session: s1.id, slug: 'a', title: 'Alpha' });
    await post(srv.baseURL, '/api/artifacts', { session: s2.id, slug: 'b', entry: 'note.md', title: 'Bravo' });
    setTags(srv.vaultDir, s1.id, ['design', 'ui']);

    const feed = await get(srv.baseURL, '/api/artifacts');
    expect(feed.status).toBe(200);
    const items = feed.json.artifacts;
    expect(items.length).toBe(2);
    const a = items.find((x) => x.slug === 'a');
    const b = items.find((x) => x.slug === 'b');
    expect(a.type).toBe('html'); expect(a.title).toBe('Alpha');
    expect(a.feature).toBe(s1.feature); expect(a.project).toBe(s1.project);
    expect(a.session).toBe(s1.id); expect(a.thumb).toBeNull();
    expect(typeof a.created).toBe('number');
    expect(a.tags).toEqual(['design', 'ui']);   // sourced from the session meta
    expect(b.type).toBe('md'); expect(b.feature).toBe(s2.feature);
    // Facet counts derivable: two distinct features + two distinct types present.
    expect(new Set(items.map((x) => x.feature)).size).toBe(2);
    expect(new Set(items.map((x) => x.type))).toEqual(new Set(['html', 'md']));
  } finally { await srv.stop(); }
});

// §7.5 — thumbnails degrade (disabled), then a SEEDED fixture thumb.png in the id-keyed
// store serves (picked up by a cold rebuild of the store).
test('thumbnails: degrade to no-thumb (disabled), then a seeded fixture thumb.png serves', async () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-thumb-'));
  let srv = await startServer({ vaultDir }); // FLEET_DISABLE_THUMBNAILS=1 by harness default
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'demo', 'index.html', '<h1>x</h1>');
    expect((await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'demo' })).status).toBe(200);
    const aid = aidFor(s.id, 'demo');

    // (a) degrade: thumb null in the feed + the id-keyed thumb route 404.
    let m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.json.artifacts[0].thumb).toBeNull();
    let t = await fetch(`${srv.baseURL}/api/artifacts/thumb/${aid}`);
    expect(t.status).toBe(404);

    // (b) seed a fixture thumb.png into the STORE dir + cold rebuild → served as image/png.
    fs.writeFileSync(path.join(vaultDir, 'artifacts', aid, 'thumb.png'), PNG_FIXTURE);
    await srv.stop();
    srv = await startServer({ vaultDir });
    m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.json.artifacts[0].thumb).toBe('thumb.png');
    t = await fetch(`${srv.baseURL}/api/artifacts/thumb/${aid}`);
    expect(t.status).toBe(200);
    expect(t.headers.get('content-type')).toMatch(/image\/png/);
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

// §7.8 — flat per-layer roll-ups (feature/project/root), escaped, 2px-framed, ignored.
test('flat roll-ups: feature/project/root files, escaped title, 2px iframe, widened .graphifyignore', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'demo', 'index.html', '<h1>x</h1>');
    seedFile(srv.vaultDir, s.id, 'doc', 'note.md', '# note');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'demo', title: '<script>alert(1)</script>' });
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'doc', entry: 'note.md' });

    const root = path.join(srv.vaultDir, 'index.html');
    const feat = path.join(srv.vaultDir, 'features', s.feature, 'feature.index.html');
    const proj = path.join(srv.vaultDir, 'assets', 'rollups', `project-${s.project}.index.html`);
    expect(fs.existsSync(root)).toBe(true);
    expect(fs.existsSync(feat)).toBe(true);
    expect(fs.existsSync(proj)).toBe(true);
    // Root is the ONLY root location (no assets/rollups/root.index.html).
    expect(fs.existsSync(path.join(srv.vaultDir, 'assets', 'rollups', 'root.index.html'))).toBe(false);

    for (const f of [root, feat, proj]) {
      const html = fs.readFileSync(f, 'utf8');
      expect(html).toMatch(/<iframe[^>]*name="art"/);
      expect(html).toMatch(/2px solid/);          // 2px-framed iframe (Appendix A)
    }
    // Agent-derived title is HTML-escaped (XSS guard, §16).
    const rootHtml = fs.readFileSync(root, 'utf8');
    expect(rootHtml).toContain('&lt;script&gt;');
    expect(rootHtml).not.toContain('<script>alert(1)</script>');

    // .graphifyignore widened for multi-type entries + the project roll-ups.
    const gi = fs.readFileSync(path.join(srv.vaultDir, '.graphifyignore'), 'utf8');
    expect(gi).toContain('assets/rollups/**');
    expect(gi).toContain('sessions/*/artifacts/**');

    expect(strayTmp(srv.vaultDir)).toEqual([]); // atomicWrite renames — no leftovers
  } finally { await srv.stop(); }
});

// §7.8b — rebuild idempotency: the registered entry lives in the store meta.json, so a
// cold rebuild re-keys by id and reads the entry from meta (no disk pick) — a stray
// index.html dropped into the store dir never flips a registered report.md.
test('rebuild idempotency: a registered report.md stays the entry when a stray index.html appears', async () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-idem-'));
  let srv = await startServer({ vaultDir });
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'mix', 'report.md', '# report');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'mix', entry: 'report.md' });
    const aid = aidFor(s.id, 'mix');
    // A stray index.html lands in the promoted STORE dir (meta.json is still truth).
    fs.writeFileSync(path.join(vaultDir, 'artifacts', aid, 'index.html'), '<h1>stray</h1>');

    await srv.stop();
    srv = await startServer({ vaultDir }); // cold rebuild reads entry from the store meta.json
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const a = m.json.artifacts.find((x) => x.slug === 'mix');
    expect(a.entry).toBe('report.md'); // NOT flipped to the stray index.html
    expect(a.type).toBe('md');
  } finally { await srv.stop(); fs.rmSync(vaultDir, { recursive: true, force: true }); }
});

// §7.9 — the broadcast carries the artifact's type (named artifactType).
test('broadcast carries artifactType', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    seedFile(srv.vaultDir, s.id, 'doc', 'note.md', '# md');
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'doc', entry: 'note.md', title: 'Doc' });

    const frame = await c.waitFor((x) => x.type === 'artifact' && x.slug === 'doc');
    expect(frame.artifactType).toBe('md');
    expect(frame.entry).toBe('note.md');
    expect(frame.title).toBe('Doc');
    const artFrames = c.messages.filter((x) => x.type === 'artifact' && x.slug === 'doc');
    expect(artFrames.length).toBe(1);
    await c.close();
  } finally { await srv.stop(); }
});

// validation + idempotency (path-traversal 400, missing dir 404, re-post single record).
test('validation + idempotency: traversal 400, missing dir 404, re-post is single record', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedFile(srv.vaultDir, s.id, 'demo', 'index.html');
    expect((await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: '../escape' })).status).toBe(400);
    expect((await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'nope' })).status).toBe(404);
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'demo' });
    await post(srv.baseURL, '/api/artifacts', { session: s.id, slug: 'demo' });
    await sleep(50);
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.json.artifacts.filter((a) => a.slug === 'demo').length).toBe(1);
  } finally { await srv.stop(); }
});

// PostToolUse backup hook: an *.html under FLEET_ARTIFACTS_DIR registers + broadcasts.
test('PostToolUse backup hook posts /api/artifacts for an *.html under FLEET_ARTIFACTS_DIR', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });

    const fleetArtDir = artifactsDir(srv.vaultDir, s.id);
    seedFile(srv.vaultDir, s.id, 'demo3', 'index.html', '<h1>fixture3</h1>');
    const env = {
      FLEET_PROJECT: s.project, FLEET_FEATURE: s.feature, FLEET_SESSION: s.id,
      FLEET_ARTIFACTS_DIR: fleetArtDir, FLEET_NOTIFY_URL: srv.baseURL,
    };
    runArtifactHook({ tool_name: 'Write', tool_input: { file_path: path.join(fleetArtDir, 'demo3', 'index.html') } }, env);

    const frame = await c.waitFor((x) => x.type === 'artifact' && x.sessionId === s.id && x.slug === 'demo3');
    expect(frame.slug).toBe('demo3');
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.json.artifacts.map((a) => a.slug)).toContain('demo3');
    await c.close();
  } finally { await srv.stop(); }
});

// PostToolUse backup hook: negative guards (non-html, outside dir, unset NOTIFY_URL).
test('PostToolUse backup hook: negative guards', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });

    const fleetArtDir = artifactsDir(srv.vaultDir, s.id);
    const env = {
      FLEET_PROJECT: s.project, FLEET_FEATURE: s.feature, FLEET_SESSION: s.id,
      FLEET_ARTIFACTS_DIR: fleetArtDir, FLEET_NOTIFY_URL: srv.baseURL,
    };
    // .txt → no curl.
    seedFile(srv.vaultDir, s.id, 'notes', 'index.html');
    fs.writeFileSync(path.join(fleetArtDir, 'notes', 'readme.txt'), 'plain');
    runArtifactHook({ tool_name: 'Write', tool_input: { file_path: path.join(fleetArtDir, 'notes', 'readme.txt') } }, env);
    // html OUTSIDE the artifacts dir → no curl.
    const outside = path.join(srv.vaultDir, 'stray.html');
    fs.writeFileSync(outside, '<h1>stray</h1>');
    runArtifactHook({ tool_name: 'Write', tool_input: { file_path: outside } }, env);
    // FLEET_NOTIFY_URL unset → no curl, exit 0.
    seedFile(srv.vaultDir, s.id, 'demoX', 'index.html');
    const out = runArtifactHook(
      { tool_name: 'Write', tool_input: { file_path: path.join(fleetArtDir, 'demoX', 'index.html') } },
      { ...env, FLEET_NOTIFY_URL: '' });
    expect(out).toBe('');

    await sleep(150);
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const slugs = m.json.artifacts.map((a) => a.slug);
    expect(slugs).not.toContain('demoX');
    expect(c.messages.filter((x) => x.type === 'artifact').length).toBe(0);
    await c.close();
  } finally { await srv.stop(); }
});
