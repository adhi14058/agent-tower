// Danger-zone vault routes (spec §8c). One action: POST /api/vault/clear — a deliberate
// "fresh start" that HARD-deletes the vault's content and restamps an empty web.json. This
// is the explicit inv-9 EXCEPTION (invariant 9 governs the AUTOMATED memory/ops lifecycle,
// not a user reset); single-session delete + the memory/ops lifecycle stay archival.
import express from 'express';
import type { Deps } from '../types';
import { killAllLiveSessions } from './sessions';

// lib (CommonJS, allowJs → any). clearVault() removes a FIXED literal allow-list of the
// vault's own top-level content dirs (sessions/features/memory/archived/preferences/assets/
// artifacts + web.json) via layout.js resolvers — never an unbounded `rm -rf` — then
// rebuilds an empty web.json. App config (settings.json, projects.json) is preserved.
const { clearVault } = require('../../lib/vault/webindex');

export function makeVaultRouter(deps: Deps): express.Router {
  const r = express.Router();

  // POST /api/vault/clear — fresh-start the vault. Kill all live PTYs + clear the registry
  // (reuse the shared danger-zone teardown), wipe the vault content to empty, restamp an
  // empty web.json, then broadcast a tree refresh.
  r.post('/api/vault/clear', (_req: express.Request, res: express.Response) => {
    killAllLiveSessions(deps);
    try {
      clearVault();
    } catch (e) {
      return res.status(500).json({ error: `clear failed: ${(e as any).message}` });
    }
    deps.broadcastAll({ type: 'tree', sessionId: '*' } as any);
    res.json({ ok: true });
  });

  return r;
}
