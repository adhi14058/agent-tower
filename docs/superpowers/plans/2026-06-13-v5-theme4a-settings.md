# Theme 4a — Settings Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A real Settings page backed by a persisted `vault/settings.json` (read at boot + merged over env defaults), replacing today's ⚙→Home no-op (#13).

**Architecture:** A new `lib/vault/settings.js` reads `VAULT_ROOT/settings.json` and exposes `getSetting(key, envFallback)` + `patchSettings(partial)` (atomic). `GET/PATCH /api/settings` expose it. A `SettingsPage` (category nav + knobs) reads/writes the API; the Rail ⚙ opens a new `settings` global view. Live knobs apply on read at their consumer (wired here for `perTurnCapture` as the representative — the SessionStart context omits the remember preamble when off); `⟳` knobs (CMD, ops cap) are persisted and take effect next spawn/boot.

**Tech Stack:** CJS (`lib/vault/settings.js`), TS (`server/routes/settings.ts`, `lib/vault/context.js` gate), React+TS (`web/src/pages/SettingsPage.tsx`, `App.tsx`, `Rail.tsx`), Playwright e2e.

**Green gate:** `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`

---

## File Structure

**Create:**
- `lib/vault/settings.js` — `getSetting`/`getAllSettings`/`patchSettings` over `vault/settings.json`.
- `server/routes/settings.ts` — `GET/PATCH /api/settings`.
- `web/src/pages/SettingsPage.tsx` — the page.

**Modify:**
- `server/index.ts` — mount `makeSettingsRouter`.
- `lib/vault/context.js` — gate the remember preamble on `perTurnCapture`.
- `web/src/App.tsx` — `settings` global view + `onSettings` → `setView({kind:'global',key:'settings'})`.
- Tests: `test/e2e/settings.spec.js` (new).

---

## Task 1: Settings store + REST + a live knob

**Files:**
- Create: `lib/vault/settings.js`, `server/routes/settings.ts`
- Modify: `server/index.ts`, `lib/vault/context.js`
- Test: `test/e2e/settings.spec.js`

- [ ] **Step 1: Write the failing test** (new `test/e2e/settings.spec.js`)

```javascript
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { startServer } = require('../helpers/server');
const CWD = process.cwd();
async function post(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function patch(b, p, body) { const r = await fetch(`${b}${p}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; }
async function get(b, p) { const r = await fetch(`${b}${p}`); return { status: r.status, json: await r.json().catch(() => null) }; }

test('settings: PATCH persists to vault/settings.json; GET returns merged; perTurnCapture gates the preamble', async () => {
  const srv = await startServer();
  try {
    // defaults present
    const d = await get(srv.baseURL, '/api/settings');
    expect(d.json.perTurnCapture).toBe(true);
    // patch + persist
    const r = await patch(srv.baseURL, '/api/settings', { perTurnCapture: false });
    expect(r.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(path.join(srv.vaultDir, 'settings.json'), 'utf8')).perTurnCapture).toBe(false);
    expect((await get(srv.baseURL, '/api/settings')).json.perTurnCapture).toBe(false);

    // the live knob takes effect: SessionStart context omits the remember preamble
    const s = (await post(srv.baseURL, '/api/sessions', { path: CWD, cmd: 'cat', feature: 'Auth' })).json;
    const ctx = await post(srv.baseURL, `/api/sessions/${s.id}/transcript`, { source: 'startup' });
    const blob = JSON.stringify(ctx.json || {});
    expect(blob.toLowerCase()).not.toContain('remember(scope');
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/settings.spec.js -g "PATCH persists"`
Expected: FAIL — `/api/settings` is 404; no settings store.

- [ ] **Step 3: Create `lib/vault/settings.js`**

```javascript
const fs = require('fs');
const path = require('path');
const { VAULT_ROOT } = require('./paths');
const { atomicWrite } = require('./atomic');

// Env-derived defaults — the floor. settings.json overrides these.
function defaults() {
  return {
    cmd: process.env.CMD || 'claude --dangerously-skip-permissions --ide',     // ⟳ restart
    autoTrackAddedDirs: true,
    aiAutoRename: true,
    railHoverExpand: true,
    perTurnCapture: true,
    crossProjectSharing: false,
    consolidateThreshold: Number(process.env.FLEET_CONSOLIDATE_N || 40),
    nightlyConsolidate: true,
    opsCap: Number(process.env.FLEET_OPS_CAP || 3),                             // ⟳ restart
    failedOpsToNeedsYou: true,
    nightlyRebuildGraph: true,
    thumbnails: process.env.FLEET_DISABLE_THUMBNAILS !== '1',
    liveServer: true,
    newArtifactAutoOpen: 'inline',                                             // pill | inline | main
    theme: 'slate-dark',
    terminalFontSize: 14,
    density: 'comfortable',
  };
}

function settingsPath() { return path.join(VAULT_ROOT, 'settings.json'); }
function readFile() { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } }

function getAllSettings() { return { ...defaults(), ...readFile() }; }
function getSetting(key, fallback) { const v = getAllSettings()[key]; return v === undefined ? fallback : v; }
function patchSettings(partial) {
  const merged = { ...readFile(), ...(partial || {}) };
  atomicWrite(settingsPath(), JSON.stringify(merged, null, 2));
  return getAllSettings();
}

module.exports = { getAllSettings, getSetting, patchSettings, defaults };
```

- [ ] **Step 4: Create `server/routes/settings.ts`**

```typescript
import express from 'express';
import type { Deps } from '../types';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getAllSettings, patchSettings } = require('../../lib/vault/settings');

export function makeSettingsRouter(_deps: Deps): express.Router {
  const r = express.Router();
  r.get('/api/settings', (_req, res) => res.json(getAllSettings()));
  r.patch('/api/settings', (req, res) => {
    if (!req.body || typeof req.body !== 'object') return res.status(400).json({ error: 'object body required' });
    res.json(patchSettings(req.body));
  });
  return r;
}
```
Mount in `server/index.ts`: `app.use(makeSettingsRouter(deps));`.

- [ ] **Step 5: Gate the remember preamble** in `lib/vault/context.js` — where `PREAMBLE` is added to the context (the build function, ~line 52), wrap it:

```javascript
const { getSetting } = require('./settings');
// when assembling parts:
if (getSetting('perTurnCapture', true)) parts.push(PREAMBLE);
// (previously parts started with [PREAMBLE]; make it conditional.)
```

- [ ] **Step 6: Run the test — passes**

Run: `npx playwright test test/e2e/settings.spec.js -g "PATCH persists" && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add lib/vault/settings.js server/routes/settings.ts server/index.ts lib/vault/context.js test/e2e/settings.spec.js
git commit -m "feat(settings): vault/settings.json store + GET/PATCH /api/settings; perTurnCapture gates the preamble (#13)"
```

---

## Task 2: Settings page + Rail wiring

**Files:**
- Create: `web/src/pages/SettingsPage.tsx`
- Modify: `web/src/App.tsx`
- Test: `test/e2e/settings.spec.js`

- [ ] **Step 1: Write the failing test** (append)

```javascript
test('settings page: ⚙ opens it; toggling a knob PATCHes the server', async ({ page }) => {
  const srv = await startServer();
  try {
    await page.goto(`${srv.baseURL}/`);
    await page.getByTestId('rail-settings').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.getByTestId('knob-aiAutoRename').click();        // toggle off
    await expect.poll(async () => (await (await fetch(`${srv.baseURL}/api/settings`)).json()).aiAutoRename).toBe(false);
  } finally { await srv.stop(); }
});
```

- [ ] **Step 2: Run it to confirm it fails**

Run: `npx playwright test test/e2e/settings.spec.js -g "⚙ opens it"`
Expected: FAIL — ⚙ goes to Home; no settings page.

- [ ] **Step 3: Create `web/src/pages/SettingsPage.tsx`**

```typescript
import { useEffect, useState } from 'react';

type Settings = Record<string, any>;
const CATEGORIES: { title: string; keys: { key: string; label: string; type: 'bool' | 'number' | 'text' | 'select'; opts?: string[]; restart?: boolean }[] }[] = [
  { title: 'General', keys: [
    { key: 'cmd', label: 'Default command (CMD)', type: 'text', restart: true },
    { key: 'autoTrackAddedDirs', label: 'Auto-track added dirs as projects', type: 'bool' },
    { key: 'aiAutoRename', label: 'AI auto-rename sessions', type: 'bool' },
    { key: 'railHoverExpand', label: 'Rail expand on hover', type: 'bool' },
  ] },
  { title: 'Memory', keys: [
    { key: 'perTurnCapture', label: 'Per-turn capture', type: 'bool' },
    { key: 'crossProjectSharing', label: 'Cross-project sharing (default)', type: 'bool' },
    { key: 'consolidateThreshold', label: 'Consolidate threshold', type: 'number' },
    { key: 'nightlyConsolidate', label: 'Nightly consolidate', type: 'bool' },
  ] },
  { title: 'Ops', keys: [
    { key: 'opsCap', label: 'Concurrency cap', type: 'number', restart: true },
    { key: 'failedOpsToNeedsYou', label: 'Failed ops → needs-you', type: 'bool' },
    { key: 'nightlyRebuildGraph', label: 'Nightly rebuild-graph', type: 'bool' },
  ] },
  { title: 'Artifacts', keys: [
    { key: 'thumbnails', label: 'Thumbnails', type: 'bool' },
    { key: 'liveServer', label: 'Live-server detect + proxy', type: 'bool' },
    { key: 'newArtifactAutoOpen', label: 'New-artifact auto-open', type: 'select', opts: ['pill', 'inline', 'main'] },
  ] },
  { title: 'Appearance', keys: [
    { key: 'theme', label: 'Theme', type: 'select', opts: ['slate-dark'] },
    { key: 'terminalFontSize', label: 'Terminal font size', type: 'number' },
    { key: 'density', label: 'Density', type: 'select', opts: ['comfortable', 'compact'] },
  ] },
];

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [cat, setCat] = useState(0);
  useEffect(() => { fetch('/api/settings').then((r) => r.json()).then(setS).catch(() => {}); }, []);
  const save = (key: string, value: any) => {
    setS((prev) => ({ ...(prev || {}), [key]: value }));
    fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ [key]: value }) }).catch(() => {});
  };
  if (!s) return <div className="p-4 font-mono text-text-3 text-xs"># loading settings…</div>;
  const c = CATEGORIES[cat];
  return (
    <div data-testid="settings-page" className="h-full flex bg-bg-0 text-xs">
      <div className="w-48 shrink-0 border-r border-border-1 py-2">
        {CATEGORIES.map((g, i) => (
          <button key={g.title} type="button" onClick={() => setCat(i)}
            className={'w-full text-left px-3 py-1.5 font-mono ' + (i === cat ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:text-text-1')}>{g.title}</button>
        ))}
      </div>
      <div className="flex-1 overflow-auto p-4 space-y-2">
        <h2 className="font-mono text-accent text-[11px] uppercase tracking-wide mb-2">{c.title}</h2>
        {c.keys.map((k) => (
          <div key={k.key} className="flex items-center justify-between py-1 border-b border-border-1/40">
            <span className="text-text-2">{k.label}{k.restart && <span className="text-warn ml-1" title="needs restart">⟳</span>}</span>
            {k.type === 'bool' && (
              <button type="button" data-testid={`knob-${k.key}`} onClick={() => save(k.key, !s[k.key])}
                className={'font-mono ' + (s[k.key] ? 'text-ok' : 'text-text-3')}>{s[k.key] ? '● ON' : '○ OFF'}</button>
            )}
            {k.type === 'number' && (
              <input data-testid={`knob-${k.key}`} type="number" value={s[k.key]} onChange={(e) => save(k.key, Number(e.target.value))}
                className="w-20 bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1" />
            )}
            {k.type === 'text' && (
              <input data-testid={`knob-${k.key}`} value={s[k.key]} onChange={(e) => save(k.key, e.target.value)}
                className="w-56 bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1" />
            )}
            {k.type === 'select' && (
              <select data-testid={`knob-${k.key}`} value={s[k.key]} onChange={(e) => save(k.key, e.target.value)}
                className="bg-bg-1 border border-border-2 rounded-sm px-1 text-text-1">{k.opts!.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 3b: Don't ship dead toggles** — only `perTurnCapture` is wired to a consumer in this plan. Add a `wired?: boolean` to each knob entry and set it `true` for the knobs actually consumed somewhere (this plan: `perTurnCapture`; plus any wired by other merged themes — `thumbnails` once a consumer reads `getSetting('thumbnails')`, `railHoverExpand` once Theme 5 reads it, `newArtifactAutoOpen`/`aiAutoRename` once their consumers read the store). Render **un-wired** knobs **disabled** with a muted `soon` badge instead of an interactive control, so a saved-but-inert toggle never looks functional:

```tsx
// in the row render, gate the control on k.wired:
{k.wired ? (/* the bool/number/text/select control as written */) : (
  <span data-testid={`knob-${k.key}-soon`} className="font-mono text-text-3 text-[10px]">soon</span>
)}
```
Wiring the remaining knobs to their consumers (e.g. `thumbnail.js` reading `getSetting('thumbnails')`, `ops/register.ts` reading `getSetting('opsCap')`) is a follow-on; until then they read `soon`. This keeps #13 honest — every visible toggle does something.

- [ ] **Step 4: Add the `settings` view + Rail wiring** in `web/src/App.tsx` — change the Rail prop `onSettings={() => setView({ kind: 'global', key: 'settings' })}`, and add a case to `renderOverlay()`: `if (view.key === 'settings') return <SettingsPage />;`. Add `'settings'` to the `AppView` global-key union in `web/src/types.ts` if it's a closed union. Import `SettingsPage`. (`knob-*` toggles drive PATCH; `aiAutoRename` boolean is the one the test flips.)

- [ ] **Step 5: Run the test + full gate**

Run: `npm run typecheck && (cd web && npx tsc -p tsconfig.json --noEmit) && npm run build && npm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/SettingsPage.tsx web/src/App.tsx web/src/types.ts test/e2e/settings.spec.js
git commit -m "feat(web): Settings page (categorized knobs) + ⚙ opens it instead of Home (#13)"
```

---

## Self-Review

**Spec coverage (§4.1):**
- Real Settings page (replaces ⚙→Home) → Task 2. ✓
- `vault/settings.json`, merged over env defaults, atomic → Task 1. ✓
- Knob set by category (General/Memory/Ops/Artifacts/Appearance) incl. rail-hover (#17) → Task 2 `CATEGORIES`. ✓
- Live vs `⟳` restart → Task 2 marks `restart` knobs; Task 1 wires `perTurnCapture` as the live representative. ✓
- GET/PATCH /api/settings → Task 1. ✓

**Placeholder scan:** none. Execution-time confirmations: the exact place `context.js` assembles `parts` (to gate `PREAMBLE`), and whether `AppView`'s global key is a closed union needing `'settings'` added.

**Type consistency:** `getSetting(key, fallback)`/`getAllSettings()` used by the route + `context.js`; knob keys in `CATEGORIES` match the store's `defaults()` keys exactly; PATCH body shape (`{ key: value }`) matches the route. Remaining knobs (`thumbnails`, `opsCap`, etc.) read from the same store at their consumers as a follow-on (the store + API are the contract).
