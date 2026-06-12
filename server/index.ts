import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer } from 'ws';

import { REPO_ROOT, PORT, DEFAULT_CMD } from './config';
import { sessions, transcripts, spawnSession, summarize, setStatus, startIdleReaper } from './registry';
import { broadcast, broadcastAll } from './broadcast';
import { orchestrator } from './ops/register';
import { attachWebSocket } from './ws';
import type { Deps } from './types';

import { makeProjectsRouter } from './routes/projects';
import { makeSessionsRouter } from './routes/sessions';
import { makeFeaturesRouter } from './routes/features';
import { makeArtifactsRouter } from './routes/artifacts';
import { makeOpsRouter } from './routes/ops';
import { makeGraphRouter } from './routes/graph';
import { makeDiffRouter } from './routes/diff';
import { makeCostRouter } from './routes/cost';
import { makeInboxRouter } from './routes/inbox';
import { makeFilesRouter } from './routes/files';

// lib (CommonJS, allowJs)
const { migrateIfNeeded } = require('../lib/vault/migrate');
const { rebuildWebIndex } = require('../lib/vault/webindex');
const { ensureGraphifyignore } = require('../lib/vault/graphifyignore');
const { VAULT_ROOT } = require('../lib/vault/paths');

const app = express();
app.use(express.json());
// server.js used path.join(__dirname,'public') where __dirname was repo root; here use REPO_ROOT.
app.use(express.static(path.join(REPO_ROOT, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const deps: Deps = {
  sessions, transcripts, spawnSession, summarize, setStatus,
  broadcast, broadcastAll, orchestrator,
};

// Route modules. The lib router mounts (memory/sessionBus/files, artifacts GET) live INSIDE
// makeFilesRouter/makeArtifactsRouter. All paths are disjoint, so mount order is non-critical.
app.use(makeProjectsRouter(deps));
app.use(makeSessionsRouter(deps));
app.use(makeFeaturesRouter(deps));
app.use(makeArtifactsRouter(deps));
app.use(makeOpsRouter(deps));
app.use(makeGraphRouter(deps));
app.use(makeDiffRouter(deps));
app.use(makeCostRouter(deps));
app.use(makeInboxRouter(deps));
app.use(makeFilesRouter(deps));

attachWebSocket(wss, deps);
startIdleReaper();

// SECURITY: bind to 127.0.0.1 only — UNAUTHENTICATED PTYs with --dangerously-skip-permissions.
// Migrate a pre-schema nested vault to the flat layout (gated, one-time), THEN derive
// web.json from disk before serving (invariant 12). The session registry rehydrates
// lazily via GET /api/sessions (listPersisted) — no PTYs are spawned at boot (§20).
try { migrateIfNeeded(); } catch (e) { console.error('migrate failed:', (e as any)?.message); }
rebuildWebIndex();
try { ensureGraphifyignore(VAULT_ROOT); } catch { /* non-fatal backstop */ }

server.listen(Number(PORT), '127.0.0.1', () => {
  console.log(`Claude web terminal:  http://127.0.0.1:${PORT}`);
  console.log(`Default command:  ${DEFAULT_CMD}`);
});
