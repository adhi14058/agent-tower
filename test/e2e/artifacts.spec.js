// Plan 3 Artifacts — server pipeline. Fixture-based: the real html-over-md skill
// needs a live agent, so we NEVER invoke it. Instead we drop a fixture artifact on
// disk under the session's FLEET_ARTIFACTS_DIR/<slug>/ (computed from the harness
// vault dir), then exercise POST /api/artifacts and assert: the manifest is updated
// (artifact key present, no leftover *.tmp), the four roll-up index.html files are
// regenerated (session/feature/project + root), an agent-derived title with HTML
// metacharacters is ESCAPED in the roll-up, and a {type:'artifact'} WS frame fires.
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'artifacts multi-type + gallery — Plan 4'));
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const { connect, sleep } = require('../helpers/ws');

const CWD = process.cwd();
const HOOKS = path.join(__dirname, '..', '..', 'hooks');

// Run the PostToolUse artifact hook with synthesized Claude stdin + the in-PTY env.
function runArtifactHook(stdinObj, env) {
  return execFileSync('bash', [path.join(HOOKS, 'post-tool-use-artifact.sh')], {
    input: JSON.stringify(stdinObj), env: { ...process.env, ...env }, encoding: 'utf8',
  });
}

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

// FLEET_ARTIFACTS_DIR for a session = .../sessions/<id>/artifacts (server-derived).
const artifactsDir = (srv, s) =>
  path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature || 'Unfiled', 'sessions', s.id, 'artifacts');

// Drop a fixture artifact (slug/index.html) on disk and return its dir.
function seedArtifact(srv, s, slug, html) {
  const dir = path.join(artifactsDir(srv, s), slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), html);
  return dir;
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

test('POST /api/artifacts: manifest updated, 4 roll-ups regenerated, escaped title, WS broadcast', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });

    // Fixture artifact already on disk (the skill's role; never run here).
    seedArtifact(srv, s, 'demo', '<h1>fixture</h1>');

    const r = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo',
    });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    expect(r.json.slug).toBe('demo');

    // Manifest: artifact keyed "<session>/<slug>" present.
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.status).toBe(200);
    const slugs = m.json.artifacts.map((a) => a.slug);
    expect(slugs).toContain('demo');

    // The four roll-ups exist.
    const sessDir = path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature, 'sessions', s.id);
    const featDir = path.join(srv.vaultDir, 'projects', s.project, 'features', s.feature);
    const projDir = path.join(srv.vaultDir, 'projects', s.project);
    expect(fs.existsSync(path.join(sessDir, 'session.index.html'))).toBe(true);
    expect(fs.existsSync(path.join(featDir, 'feature.index.html'))).toBe(true);
    expect(fs.existsSync(path.join(projDir, 'project.index.html'))).toBe(true);
    expect(fs.existsSync(path.join(srv.vaultDir, 'index.html'))).toBe(true);

    // Each roll-up links to the artifact + frames it with a 2px-bordered iframe.
    for (const f of ['index.html', path.join(projDir, 'project.index.html'),
      path.join(featDir, 'feature.index.html'), path.join(sessDir, 'session.index.html')]) {
      const abs = path.isAbsolute(f) ? f : path.join(srv.vaultDir, f);
      const html = fs.readFileSync(abs, 'utf8');
      expect(html).toContain('artifacts/demo/index.html'); // a resolvable relative link
      expect(html).toMatch(/<iframe[^>]*name="art"/);
      expect(html).toMatch(/border:\s*2px/);
    }

    // No leftover *.tmp anywhere in the vault (atomicWrite renames).
    expect(strayTmp(srv.vaultDir)).toEqual([]);

    // Exactly one {type:'artifact'} WS frame for this session.
    const frame = await c.waitFor((x) => x.type === 'artifact' && x.sessionId === s.id && x.slug === 'demo');
    expect(frame.title).toBe('Demo');
    expect(frame.entry).toBe('index.html');
    const artFrames = c.messages.filter((x) => x.type === 'artifact' && x.slug === 'demo');
    expect(artFrames.length).toBe(1);

    await c.close();
  } finally { await srv.stop(); }
});

test('roll-up escapes agent-derived titles (spec §12)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    seedArtifact(srv, s, 'x', '<h1>x</h1>');
    const r = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: 'x',
      title: '<img src=x onerror=alert(1)>',
    });
    expect(r.status).toBe(200);

    const root = fs.readFileSync(path.join(srv.vaultDir, 'index.html'), 'utf8');
    expect(root).toContain('&lt;img');                         // escaped
    expect(root).not.toContain('<img src=x onerror');          // not raw
  } finally { await srv.stop(); }
});

test('validation + idempotency: traversal 400, missing dir 404, re-post is single record', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    seedArtifact(srv, s, 'demo', '<h1>fixture</h1>');

    // slug escaping the artifacts dir → 400.
    const esc = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: '../escape',
    });
    expect(esc.status).toBe(400);

    // slug with no on-disk dir → 404.
    const missing = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: 'nope',
    });
    expect(missing.status).toBe(404);

    // Valid post twice → still a single manifest record (idempotent).
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo' });
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo' });
    await sleep(50);
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const demoCount = m.json.artifacts.filter((a) => a.slug === 'demo').length;
    expect(demoCount).toBe(1);
  } finally { await srv.stop(); }
});

// Build the path-based file URL the iframe uses (scope + entry in the PATH).
function fileUrl(srv, s, slug, entry) {
  const seg = (x) => encodeURIComponent(x);
  const e = (entry || 'index.html').split('/').map(seg).join('/');
  return `${srv.baseURL}/api/artifacts/file/${seg(s.project)}/${seg(s.feature)}/${seg(s.id)}/${seg(slug)}/${e}`;
}

test('GET /api/artifacts/file serves the artifact as text/html for the iframe', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    seedArtifact(srv, s, 'demo', '<h1>fixture-body</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'demo', title: 'Demo' });

    const res = await fetch(fileUrl(srv, s, 'demo', 'index.html'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    expect(await res.text()).toContain('fixture-body');

    // Traversal is rejected by the handler's own scope guard. Encoded slashes (`%2f`)
    // keep the `..` segments inside ONE splat segment so it reaches this route (rather
    // than being shadowed by express.static's own `..` rejection) — proving the guard.
    const bad = await fetch(`${srv.baseURL}/api/artifacts/file/${encodeURIComponent(s.project)}`
      + `/${encodeURIComponent(s.feature)}/${encodeURIComponent(s.id)}/demo/..%2f..%2f..%2fetc%2fpasswd`);
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain('root:');
  } finally { await srv.stop(); }
});

test('multi-file artifact: a relative <link> sub-resource resolves against the entry URL', async () => {
  // The html-over-md handbook keeps its CSS/JS in external files and links sibling
  // pages — all RELATIVE. The iframe loads index.html; the browser resolves those refs
  // against the document URL. With the path scheme that URL ends at the real nested
  // file, so `assets/atlas.css` reaches the artifact's own assets dir (regression test
  // for the query-string scheme that dropped the scope and left the page unstyled).
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'demo 1' }); // a feature name with a space
    const dir = seedArtifact(srv, s, 'handbook',
      '<!doctype html><link rel="stylesheet" href="assets/atlas.css"><a href="pages/x.html">x</a>');
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'assets', 'atlas.css'), 'body{color:#bada55}');
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pages', 'x.html'), '<h1>page x</h1>');
    await post(srv.baseURL, '/api/artifacts', { project: s.project, feature: s.feature, session: s.id, slug: 'handbook' });

    // The entry the iframe loads.
    const indexUrl = fileUrl(srv, s, 'handbook', 'index.html');
    const index = await fetch(indexUrl);
    expect(index.status).toBe(200);

    // Resolve the relative stylesheet ref exactly as the browser would, then fetch it.
    const cssUrl = new URL('assets/atlas.css', indexUrl).toString();
    const css = await fetch(cssUrl);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toMatch(/text\/css/);
    expect(await css.text()).toContain('#bada55');

    // A relative sibling-page link resolves too (served as html).
    const pageUrl = new URL('pages/x.html', indexUrl).toString();
    const page = await fetch(pageUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(await page.text()).toContain('page x');
  } finally { await srv.stop(); }
});

test('PostToolUse backup hook posts /api/artifacts for an *.html under FLEET_ARTIFACTS_DIR', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL, { feature: 'Auth' });
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });

    const fleetArtDir = artifactsDir(srv, s);
    seedArtifact(srv, s, 'demo3', '<h1>fixture3</h1>');
    const env = {
      FLEET_PROJECT: s.project, FLEET_FEATURE: s.feature, FLEET_SESSION: s.id,
      FLEET_ARTIFACTS_DIR: fleetArtDir, FLEET_NOTIFY_URL: srv.baseURL,
    };

    runArtifactHook({
      tool_name: 'Write',
      tool_input: { file_path: path.join(fleetArtDir, 'demo3', 'index.html') },
    }, env);

    // The hook curled the endpoint → manifest record + broadcast for demo3.
    const frame = await c.waitFor((x) => x.type === 'artifact' && x.sessionId === s.id && x.slug === 'demo3');
    expect(frame.slug).toBe('demo3');
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    expect(m.json.artifacts.map((a) => a.slug)).toContain('demo3');
    // Roll-ups regenerated.
    expect(fs.existsSync(path.join(srv.vaultDir, 'index.html'))).toBe(true);

    await c.close();
  } finally { await srv.stop(); }
});

test('PostToolUse backup hook: negative guards (non-html, outside dir, unset NOTIFY_URL)', async () => {
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });

    const fleetArtDir = artifactsDir(srv, s);
    const env = {
      FLEET_PROJECT: s.project, FLEET_FEATURE: s.feature, FLEET_SESSION: s.id,
      FLEET_ARTIFACTS_DIR: fleetArtDir, FLEET_NOTIFY_URL: srv.baseURL,
    };

    // .txt → no curl.
    seedArtifact(srv, s, 'notes', '<h1>x</h1>');
    fs.writeFileSync(path.join(fleetArtDir, 'notes', 'readme.txt'), 'plain');
    runArtifactHook({ tool_name: 'Write', tool_input: { file_path: path.join(fleetArtDir, 'notes', 'readme.txt') } }, env);

    // html OUTSIDE the artifacts dir → no curl.
    const outside = path.join(srv.vaultDir, 'stray.html');
    fs.writeFileSync(outside, '<h1>stray</h1>');
    runArtifactHook({ tool_name: 'Write', tool_input: { file_path: outside } }, env);

    // FLEET_NOTIFY_URL unset → no curl, exit 0.
    seedArtifact(srv, s, 'demoX', '<h1>x</h1>');
    const out = runArtifactHook(
      { tool_name: 'Write', tool_input: { file_path: path.join(fleetArtDir, 'demoX', 'index.html') } },
      { ...env, FLEET_NOTIFY_URL: '' });
    expect(out).toBe('');

    await sleep(150);
    // No artifact broadcast and no manifest records from the guarded cases.
    const m = await get(srv.baseURL, '/api/artifacts?session=' + s.id);
    const slugs = m.json.artifacts.map((a) => a.slug);
    expect(slugs).not.toContain('notes');
    expect(slugs).not.toContain('demoX');
    expect(c.messages.filter((x) => x.type === 'artifact').length).toBe(0);

    await c.close();
  } finally { await srv.stop(); }
});

test('skill announcement: the body the skill would curl indexes + broadcasts', async () => {
  // Simulates Task 3 announcement (NOT the skill itself — that needs an agent).
  const srv = await startServer();
  try {
    const s = await newSession(srv.baseURL);
    const c = connect(srv.wsURL); await c.open();
    c.send({ type: 'attach', sessionId: s.id });
    seedArtifact(srv, s, 'demo2', '<h1>fixture2</h1>');
    // Exactly the shape the touched SKILL.md curls.
    const r = await post(srv.baseURL, '/api/artifacts', {
      project: s.project, feature: s.feature, session: s.id, slug: 'demo2', title: 'Demo Two',
    });
    expect(r.status).toBe(200);
    const frame = await c.waitFor((x) => x.type === 'artifact' && x.slug === 'demo2');
    expect(frame.title).toBe('Demo Two');
    await c.close();
  } finally { await srv.stop(); }
});
