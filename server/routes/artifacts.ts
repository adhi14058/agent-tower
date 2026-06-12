import express from 'express';
import type { Deps } from '../types';

const { registerArtifact } = require('../../lib/artifacts');
const { artifactsRouter } = require('../../lib/artifacts/serve');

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

    const { project, feature, session, slug, title, entry } = result.record;
    const msg = { type: 'artifact', sessionId: session, project, feature, slug, title, entry };
    // Address the live session's clients if present; otherwise (tab open without an
    // attached PTY) fall back to every connected socket.
    const live = deps.sessions.get(session);
    if (live) deps.broadcast(live, msg as any);
    else deps.broadcastAll(msg as any);

    res.json({ ok: true, slug, scope: result.scope });
  });

  r.use(artifactsRouter());

  return r;
}
