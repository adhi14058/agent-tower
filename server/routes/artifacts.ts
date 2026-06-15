import express from 'express';
import type { Deps } from '../types';

const { registerArtifact } = require('../../lib/artifacts');
const { artifactsRouter } = require('../../lib/artifacts/serve');
const { renderThumbnail } = require('../../lib/artifacts/thumbnail');
// §5d — keep the fuzzy search index's artifact slice current after a promotion. Best-effort,
// one-line (the index is derived; a refresh failure never affects the registration).
const { refresh: refreshSearch } = require('../../lib/search');

export function makeArtifactsRouter(deps: Deps): express.Router {
  const r = express.Router();

  r.post('/api/artifacts', (req: express.Request, res: express.Response) => {
    const body = req.body || {};
    const result = registerArtifact(body);
    if (!result.ok) {
      // Diagnostic: a rejected artifact notify is otherwise invisible (the html-over-md
      // skill's `curl -f` just reports a non-2xx). Log the code, reason, and the exact
      // body so a failing notify is debuggable. 127.0.0.1-only; the body carries no
      // secrets (project/feature/session/slug/title only).
      console.warn(`[artifacts] reject ${result.code || 400}: ${result.error} :: ${JSON.stringify(body)}`);
      return res.status(result.code || 400).json({ error: result.error });
    }

    const { id } = result;
    const { project, feature, session, slug, title, entry, type } = result.record;
    const msg = { type: 'artifact', sessionId: session, id, project, feature, slug, title, entry, artifactType: type };
    // Address the live session's clients if present; otherwise (tab open without an
    // attached PTY) fall back to every connected socket.
    const live = deps.sessions.get(session);
    if (live) deps.broadcast(live, msg as any);
    else deps.broadcastAll(msg as any);

    // Render the type-aware thumbnail (Plan 4 §3) — fire-and-forget so it NEVER blocks
    // the 201. Gated + degrade-safe inside renderThumbnail (TOWER_DISABLE_THUMBNAILS /
    // Playwright availability); a failure leaves thumb:null and the UI shows a type card.
    renderThumbnail(id).catch(() => { /* degrade — never throw into the request */ });

    try { refreshSearch('artifact'); } catch { /* derived — non-fatal */ }
    res.json({ ok: true, id, slug, scope: result.scope });
  });

  // Meta-only `url` artifact (Artifacts v2 live-server): a session's localhost server is
  // promoted to a first-class artifact rendered live via the /api/live reverse proxy.
  r.post('/api/artifacts/url', (req: express.Request, res: express.Response) => {
    const { registerUrlArtifact } = require('../../lib/artifacts/url');
    const result = registerUrlArtifact(req.body || {});
    if (!result.ok) return res.status(result.code || 400).json({ error: result.error });
    const { id } = result;
    const { session, slug, url, type, title, feature, project } = result.record;
    const msg = { type: 'artifact', sessionId: session, id, project, feature, slug, title, entry: null, artifactType: type, url };
    const live = deps.sessions.get(session);
    if (live) deps.broadcast(live, msg as any); else deps.broadcastAll(msg as any);
    try { refreshSearch('artifact'); } catch { /* derived — non-fatal */ }
    res.json({ ok: true, id, slug });
  });

  // POST /api/artifacts/:id/ref — sharing (#18): append a session (+ its feature) or a
  // bare feature to an existing artifact's refs/features (human-curated; createdBy is kept
  // forever). 4-segment path — coexists with the 3-segment POST /api/artifacts/url and the
  // base POST /api/artifacts.
  r.post('/api/artifacts/:id/ref', (req: express.Request, res: express.Response) => {
    const { addRef } = require('../../lib/artifacts/meta');
    const out = addRef(req.params.id, req.body || {});
    if (!out.ok) return res.status(out.code || 400).json({ error: out.error });
    deps.broadcastAll({ type: 'artifact', sessionId: out.meta.createdBy, id: out.meta.id, slug: out.meta.slug, title: out.meta.title, entry: out.meta.entry, artifactType: out.meta.type } as any);
    try { refreshSearch('artifact'); } catch { /* derived — non-fatal */ }
    res.json({ ok: true, id: out.meta.id, refs: out.meta.refs });
  });

  r.use(artifactsRouter());

  return r;
}
