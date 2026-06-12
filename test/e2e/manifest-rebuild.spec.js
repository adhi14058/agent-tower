// Targeted crash-safety check for the manifest (invariant 12). The happy path is
// covered indirectly by the server flow; this exercises the branches that are hard
// to reach there: discarding interrupted *.tmp writes and reconciling an orphaned
// artifact. NOT a per-function unit suite — one focused test of the risky logic.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
test.beforeEach(() => test.skip(true, 'manifest.json → web.json; superseded by flat-vault.spec'));

test('rebuildManifest: discards stray .tmp, indexes artifact + note + backlinks, reconciles orphans', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-mani-'));
  // Force the vault libs to bind to this temp root regardless of earlier requires.
  process.env.FLEET_VAULT_DIR = tmp;
  delete require.cache[require.resolve('../../lib/vault/paths')];
  delete require.cache[require.resolve('../../lib/vault/manifest')];
  const { rebuildManifest, getManifest } = require('../../lib/vault/manifest');

  const base = path.join(tmp, 'projects', 'p', 'features', 'F', 'sessions', 's1');
  fs.mkdirSync(path.join(base, 'artifacts', 'slug-a'), { recursive: true });
  fs.writeFileSync(path.join(base, 'artifacts', 'slug-a', 'index.html'), '<h1>hi</h1>');
  fs.mkdirSync(path.join(base, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(base, 'memory', 'foo.md'), '---\ntitle: Foo Note\n---\nsee [[bar]] and [[baz]]');
  fs.writeFileSync(path.join(tmp, 'stray.tmp'), 'interrupted-write');

  const m = rebuildManifest();
  const noteKey = path.relative(tmp, path.join(base, 'memory', 'foo.md'));

  expect(fs.existsSync(path.join(tmp, 'stray.tmp'))).toBe(false);       // crash-safety: .tmp discarded
  expect(m.artifacts['s1/slug-a']).toBeTruthy();                        // artifact indexed by <session>/<slug>
  expect(m.notes[noteKey].title).toBe('Foo Note');                     // frontmatter title
  expect(m.notes[noteKey].scope).toBe('session');
  expect(m.backlinks[noteKey]).toEqual(['bar', 'baz']);                // [[links]] derived
  expect(getManifest()).toBe(m);

  // orphan reconcile: remove the backing file, rebuild -> artifact entry dropped
  fs.rmSync(path.join(base, 'artifacts', 'slug-a', 'index.html'));
  const m2 = rebuildManifest();
  expect(m2.artifacts['s1/slug-a']).toBeUndefined();

  fs.rmSync(tmp, { recursive: true, force: true });
});
