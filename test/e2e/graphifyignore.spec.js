// Phase 1: ensureGraphifyignore idempotency + the committed vault/.graphifyignore
// byte-matches the generator output + policy constants. Lines are the FLAT-layout
// patterns (spec v4 §3 Task 3 Step 4) — Plan 4 later broadens the artifact line.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const policy = require('../../lib/vault/policy');
const { ensureGraphifyignore, GRAPHIFYIGNORE_TEXT } = require('../../lib/vault/graphifyignore');

const FLAT_LINES = [
  'memory/**/_archive/', 'features/*/digest.md', 'memory/project/*/digest.md',
  'preferences/digest.md', 'sessions/*/pending.md', 'sessions/*/artifacts/**',
  'assets/rollups/**', '*.index.html', 'index.html', 'web.json', 'meta.json', '_archive/',
];

test('ensureGraphifyignore: writes the flat lines, idempotent, never overwrites a custom one', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-'));
  try {
    ensureGraphifyignore(d);
    const written = fs.readFileSync(path.join(d, '.graphifyignore'), 'utf8');
    expect(written).toBe(FLAT_LINES.join('\n') + '\n');
    expect(written).toBe(GRAPHIFYIGNORE_TEXT);
    // covers the flat homes: per-session delta buffer, all artifact bytes, web.json, archives
    expect(written).toContain('sessions/*/pending.md');
    expect(written).toContain('sessions/*/artifacts/**');
    expect(written).toContain('web.json');

    // A custom file is left untouched.
    fs.writeFileSync(path.join(d, '.graphifyignore'), 'CUSTOM\n');
    ensureGraphifyignore(d);
    expect(fs.readFileSync(path.join(d, '.graphifyignore'), 'utf8')).toBe('CUSTOM\n');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('policy constants: N=40 (env override), ARCHIVE_DIRNAME=_archive, flat ignore lines', () => {
  expect(policy.CONSOLIDATE_THRESHOLD_N).toBe(40);
  expect(policy.ARCHIVE_DIRNAME).toBe('_archive');
  expect(policy.GRAPHIFYIGNORE_LINES).toEqual(FLAT_LINES);
});

test('committed vault/.graphifyignore byte-matches the generator output', () => {
  const committed = fs.readFileSync(path.join(__dirname, '..', '..', 'vault', '.graphifyignore'), 'utf8');
  expect(committed).toBe(GRAPHIFYIGNORE_TEXT);
});
