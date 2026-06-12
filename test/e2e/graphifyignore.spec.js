// Plan 2 Task 1: ensureGraphifyignore idempotency + the committed
// vault/.graphifyignore byte-matches the generator output + policy constants.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const policy = require('../../lib/vault/policy');
const { ensureGraphifyignore, GRAPHIFYIGNORE_TEXT } = require('../../lib/vault/graphifyignore');

test('ensureGraphifyignore: writes the 8 lines, idempotent, never overwrites a custom one', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-'));
  try {
    ensureGraphifyignore(d);
    const written = fs.readFileSync(path.join(d, '.graphifyignore'), 'utf8');
    expect(written).toBe('digest.md\nnotes.md\n*.index.html\nindex.html\nmanifest.json\nmeta.json\nartifacts/\n_archive/\n');
    expect(written).toBe(GRAPHIFYIGNORE_TEXT);

    // A custom file is left untouched.
    fs.writeFileSync(path.join(d, '.graphifyignore'), 'CUSTOM\n');
    ensureGraphifyignore(d);
    expect(fs.readFileSync(path.join(d, '.graphifyignore'), 'utf8')).toBe('CUSTOM\n');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('policy constants: N=40 (env override), ARCHIVE_DIRNAME=_archive', () => {
  expect(policy.CONSOLIDATE_THRESHOLD_N).toBe(40);
  expect(policy.ARCHIVE_DIRNAME).toBe('_archive');
  expect(policy.GRAPHIFYIGNORE_LINES).toEqual([
    'digest.md', 'notes.md', '*.index.html', 'index.html',
    'manifest.json', 'meta.json', 'artifacts/', '_archive/',
  ]);
});

test('committed vault/.graphifyignore byte-matches the generator output', () => {
  const committed = fs.readFileSync(path.join(__dirname, '..', '..', 'vault', '.graphifyignore'), 'utf8');
  expect(committed).toBe(GRAPHIFYIGNORE_TEXT);
});
