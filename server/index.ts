import express from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer } from 'ws';

import { REPO_ROOT, PORT, HOST, DEFAULT_CMD } from './config';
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

// SECURITY: defaults to 127.0.0.1 only — UNAUTHENTICATED PTYs with --dangerously-skip-permissions.
// HOST is overridable (e.g. HOST=0.0.0.0 to reach it from a phone on a TRUSTED LAN); anyone who
// can reach the bound address gets an unauthenticated shell, so only widen it on a network you trust.
// Derive web.json from disk before serving (invariant 12) — on a fresh/empty vault this
// just stamps an empty schemaVersion-2 index. There is NO data migration: an existing
// pre-flat (nested) vault is simply ignored (scanned as flat → nothing), never converted.
// The session registry rehydrates lazily via GET /api/sessions (listPersisted) — no PTYs
// are spawned at boot (§20).
rebuildWebIndex();
try { ensureGraphifyignore(VAULT_ROOT); } catch { /* non-fatal backstop */ }

server.listen(Number(PORT), HOST, () => {
  console.log(`Claude web terminal:  http://${HOST}:${PORT}`);
  console.log(`Default command:  ${DEFAULT_CMD}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    console.warn(`\n⚠️  SECURITY: bound to ${HOST} — UNAUTHENTICATED terminals with`);
    console.warn(`   --dangerously-skip-permissions are now reachable from the network.`);
    console.warn(`   Anyone who can reach ${HOST}:${PORT} gets a shell. Trusted networks only.\n`);
  }
});
