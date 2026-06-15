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
import { makeLiveRouter, liveProxy, isLivePort } from './routes/live';
import { makeUiRouter } from './routes/ui';
import { makeSettingsRouter } from './routes/settings';
import { makeVaultRouter } from './routes/vault';
import { makeSearchRouter } from './routes/search';
import { makeFsRouter } from './routes/fs';

// lib (CommonJS, allowJs)
const { rebuildWebIndex } = require('../lib/vault/webindex');
const { ensureGraphifyignore } = require('../lib/vault/graphifyignore');
const { VAULT_ROOT } = require('../lib/vault/paths');
const { buildIndex: buildSearchIndex } = require('../lib/search'); // §5d fuzzy index

const app = express();
app.use(express.json());
// server.js used path.join(__dirname,'public') where __dirname was repo root; here use REPO_ROOT.
app.use(express.static(path.join(REPO_ROOT, 'public')));

const server = http.createServer(app);
// noServer: the single HTTP server multiplexes BOTH the main session ws (root upgrades)
// and the /api/live reverse-proxy ws upgrades — server.on('upgrade') below routes them.
const wss = new WebSocketServer({ noServer: true });

const deps: Deps = {
  sessions, transcripts, spawnSession, summarize, setStatus,
  broadcast, broadcastAll, orchestrator,
};

// Route modules. The lib router mounts (memory/sessionBus/files, artifacts GET) live INSIDE
// makeFilesRouter/makeArtifactsRouter. Paths are mostly disjoint, but ORDER IS LOAD-BEARING in
// one spot: the vault router's EXACT `POST /api/vault/clear` must be registered BEFORE the
// files router's `POST /api/vault/*` mkdir WILDCARD, or the wildcard would intercept clear and
// `mkdir vault/clear` instead. Express matches in registration order, so the specific route
// wins by being mounted first.
app.use(makeProjectsRouter(deps));
app.use(makeSessionsRouter(deps));
app.use(makeFeaturesRouter(deps));
app.use(makeArtifactsRouter(deps));
app.use(makeOpsRouter(deps));
app.use(makeGraphRouter(deps));
app.use(makeDiffRouter(deps));
app.use(makeCostRouter(deps));
app.use(makeInboxRouter(deps));
app.use(makeVaultRouter(deps));   // BEFORE makeFilesRouter — see note above
app.use(makeFilesRouter(deps));
app.use(makeLiveRouter(deps));
app.use(makeUiRouter(deps));
app.use(makeSettingsRouter(deps));
app.use(makeSearchRouter(deps));   // §5d GET /api/search
app.use(makeFsRouter(deps));       // folder chooser GET /api/fs/list

// attachWebSocket only binds wss.on('connection') (verified — it does NOT touch
// server.on('upgrade')), so under noServer we drive handleUpgrade ourselves below.
attachWebSocket(wss, deps);

// Upgrade router: a /api/live/<port>/ upgrade tunnels through to the allowlisted
// upstream's ws; every OTHER (root) upgrade is the main session socket — handed to wss
// EXACTLY as the {server} binding did, so the attach-once/replay/resume invariant is
// untouched.
server.on('upgrade', (req, socket, head) => {
  const url = req.url || '/';
  const m = url.match(/^\/api\/live\/(\d+)\//);
  if (m) {
    const port = Number(m[1]);
    if (!isLivePort(port)) { socket.destroy(); return; }
    req.url = url.replace(/^\/api\/live\/\d+/, '') || '/';
    liveProxy.ws(req, socket, head, { target: `http://127.0.0.1:${port}` });
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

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
// §5d — build the in-memory fuzzy search index from the freshly-derived web.json + note
// bodies. Best-effort: a failed index build must never block boot (search just returns []).
try { buildSearchIndex(); } catch { /* derived — rebuilt on next note/artifact write */ }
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
