// Module 5: GET /api/graph — graphify-or-live, with an HTML-metachar label that
// must round-trip as DATA (no server crash, no escaping server-side). Out-of-process
// against the real server.js; we seed the booted hermetic vault on disk then probe.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('../helpers/server');

async function get(baseURL, p) {
  const res = await fetch(`${baseURL}${p}`);
  return { status: res.status, json: await res.json().catch(() => null) };
}

const XSS_LABEL = '<img src=x onerror=alert(1)>';

// A small graphify-shaped graph: 2 communities, 1 god node, edges with confidence,
// a superseded node, and one node whose label is an HTML-metachar payload.
const FIXTURE_GRAPH = {
  nodes: [
    { id: 'auth', label: 'Auth Module', community: 0, isGod: true },
    { id: 'db', label: 'Database', community: 0 },
    { id: 'ui', label: 'UI Layer', community: 1 },
    { id: 'old', label: 'Old Note', community: 1, superseded: true, supersededBy: 'auth' },
    { id: 'xss', label: XSS_LABEL, community: 1 },
  ],
  edges: [
    { id: 'e0', source: 'auth', target: 'db', confidence: 0.9, relation: 'uses' },
    { id: 'e1', source: 'ui', target: 'auth', confidence: 0.4, relation: 'calls' },
    { id: 'e2', source: 'xss', target: 'ui', confidence: 0.7, relation: 'link' },
  ],
};

function writeGraph(vaultDir, graph) {
  const dir = path.join(vaultDir, 'graphify-out');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(graph));
}

// Seed manifest-shaped notes on disk so the server's rebuildManifest picks them up
// at boot (memory notes live under projects/<p>/features/<f>/memory/<name>.md, with a
// session segment for session scope). Returns nothing; the manifest is derived.
function seedNotes(vaultDir) {
  const mem = path.join(vaultDir, 'projects', 'api', 'features', 'Auth', 'memory');
  fs.mkdirSync(mem, { recursive: true });
  // login.md links to [[token]]; token.md is a plain note. A note titled with the
  // XSS payload proves the live fallback also round-trips a malicious label.
  fs.writeFileSync(path.join(mem, 'login.md'), '---\ntitle: Login Flow\n---\nSee [[token]] for details.');
  fs.writeFileSync(path.join(mem, 'token.md'), '---\ntitle: Token Store\n---\nHolds tokens.');
  fs.writeFileSync(path.join(mem, 'evil.md'), `---\ntitle: "${XSS_LABEL}"\n---\nmalicious title note.`);
}

test('GET /api/graph: graphify source when graph.json present & fresh, with confidence + superseded + raw HTML label', async () => {
  const srv = await startServer();
  try {
    writeGraph(srv.vaultDir, FIXTURE_GRAPH);
    const { status, json } = await get(srv.baseURL, '/api/graph');
    expect(status).toBe(200);
    expect(json.source).toBe('graphify');

    const ids = json.nodes.map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining(['auth', 'db', 'ui', 'old', 'xss']));

    const god = json.nodes.find((n) => n.id === 'auth');
    expect(god.isGod).toBe(true);

    const superseded = json.nodes.find((n) => n.id === 'old');
    expect(superseded.superseded).toBe(true);

    // The HTML-metachar label round-trips verbatim as DATA (server escapes nothing).
    const xss = json.nodes.find((n) => n.id === 'xss');
    expect(xss.label).toBe(XSS_LABEL);

    // Edges carry confidence.
    expect(json.edges.length).toBe(3);
    expect(json.edges.every((e) => typeof e.confidence === 'number')).toBe(true);
  } finally {
    await srv.stop();
  }
});

test('GET /api/graph: live fallback from the manifest when graph.json is absent', async () => {
  // Seed notes BEFORE boot — the manifest is derived at startup, so the notes must
  // exist on disk when the server boots and runs rebuildManifest. No graph.json is
  // written, so the route takes the live-fallback branch.
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-live-'));
  seedNotes(vaultDir);
  const srv = await startServer({ vaultDir });
  try {
    const { status, json } = await get(srv.baseURL, '/api/graph');
    expect(status).toBe(200);
    expect(json.source).toBe('live');
    expect(json.stale).toBe(true);

    // Node set derived from the seeded notes.
    const labels = json.nodes.map((n) => n.label);
    expect(labels).toEqual(expect.arrayContaining(['Login Flow', 'Token Store', XSS_LABEL]));

    // The [[token]] backlink from login.md resolves to the token note as an edge.
    expect(json.edges.length).toBeGreaterThanOrEqual(1);
    const loginNode = json.nodes.find((n) => n.label === 'Login Flow');
    const tokenNode = json.nodes.find((n) => n.label === 'Token Store');
    const linkEdge = json.edges.find((e) => e.source === loginNode.id && e.target === tokenNode.id);
    expect(linkEdge).toBeTruthy();
    expect(linkEdge.relation).toBe('link');

    // The malicious title round-trips as data in the live view too.
    const evil = json.nodes.find((n) => n.label === XSS_LABEL);
    expect(evil).toBeTruthy();
  } finally {
    await srv.stop();
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

test('GET /api/graph: empty source when neither graph.json nor notes exist', async () => {
  const srv = await startServer();
  try {
    const { status, json } = await get(srv.baseURL, '/api/graph');
    expect(status).toBe(200);
    expect(json.source).toBe('empty');
    expect(json.nodes).toEqual([]);
    expect(json.edges).toEqual([]);
  } finally {
    await srv.stop();
  }
});
