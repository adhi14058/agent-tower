import express from 'express';
import type { Deps } from '../types';

// lib (CommonJS, allowJs → any)
const { writeDigest, rebuildScopeDigest } = require('../../lib/vault/digest');
const { listConflicts, resolveConflict, scopeKeyOfNote } = require('../../lib/conflicts');
const { reindexScope } = require('../../lib/vault/webindex');
const { VAULT_ROOT } = require('../../lib/vault/paths');

export function makeOpsRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/ops -> { running, queue, recent } (the orchestrator's grouped view).
  r.get('/api/ops', (_req: express.Request, res: express.Response) => {
    res.json(deps.orchestrator.list());
  });

  // POST /api/ops { name, scope, args?, triggeredBy? } -> enqueue. 400 on unknown op.
  r.post('/api/ops', (req: express.Request, res: express.Response) => {
    const { name, scope, args, triggeredBy } = (req.body || {}) as any;
    if (!name) return res.status(400).json({ error: 'name is required' });
    try {
      const op = deps.orchestrator.enqueue({ name, scope, args: args || {}, triggeredBy });
      res.status(201).json(deps.orchestrator._public(op));
    } catch (e) {
      res.status(400).json({ error: (e as any).message });
    }
  });

  // POST /api/ops/:id/retry -> re-run a needs-you/failed op.
  r.post('/api/ops/:id/retry', (req: express.Request, res: express.Response) => {
    const op = deps.orchestrator.retry(req.params.id);
    if (!op) return res.status(404).json({ error: 'no such op (or not retryable)' });
    res.json(deps.orchestrator._public(op));
  });

  // POST /api/ops/:id/complete (local-bus callback the /tower-* skills curl when done).
  // { ok, error?, digest?, scope?, key? }. When ok + a digest is posted, the SERVER
  // writes it under the op's still-held scope lock (the server is the sole digest
  // writer). FLAT vault: the digest is addressed by scope-as-data ({scope,key}).
  r.post('/api/ops/:id/complete', (req: express.Request, res: express.Response) => {
    const { ok, error, digest, scope, key } = (req.body || {}) as any;
    const op = deps.orchestrator.get(req.params.id);
    if (!op) return res.status(404).json({ error: 'no such op' });
    if (ok && digest && scope != null) {
      try { writeDigest(scope, key == null ? '' : key, digest); } catch { /* derived; non-fatal */ }
    }
    if (ok === false) deps.orchestrator.fail(req.params.id, error || 'op failed');
    else deps.orchestrator.complete(req.params.id);
    res.status(204).end();
  });

  // POST /api/ops/:id/log { line } -> append a log line (the skill can stream progress).
  r.post('/api/ops/:id/log', (req: express.Request, res: express.Response) => {
    const op = deps.orchestrator.get(req.params.id);
    if (!op) return res.status(404).json({ error: 'no such op' });
    const { line } = (req.body || {}) as any;
    if (line) deps.orchestrator.appendLog(req.params.id, line);
    res.status(204).end();
  });

  // GET /api/conflicts -> the conflict list (each { id, scope, winner, loser, ... }).
  r.get('/api/conflicts', (_req: express.Request, res: express.Response) => {
    res.json(listConflicts(VAULT_ROOT));
  });

  // POST /api/conflicts/:id/resolve { choice, text?, title? }.
  // keep-winner/keep-loser/write-your-own do the mechanical superseded-by annotation
  // (never deletes — invariant 9); reconcile enqueues an agent op. After a mechanical
  // annotation the affected memory subtree is reindexed and the SESSION digest rebuilt
  // (it excludes superseded notes), so the digest measurably changes.
  r.post('/api/conflicts/:id/resolve', (req: express.Request, res: express.Response) => {
    const { choice, text, title } = (req.body || {}) as any;
    let result: any;
    try {
      result = resolveConflict(VAULT_ROOT, req.params.id, { choice, text, title });
    } catch (e) {
      return res.status((e as any).code || 400).json({ error: (e as any).message });
    }
    if (result.spawnReconcile) {
      const op = deps.orchestrator.enqueue({
        name: 'reconcile', scope: result.scope,
        args: { conflictId: result.conflictId, winner: result.winner, loser: result.loser },
        triggeredBy: 'you:reconcile',
      });
      return res.status(202).json({ reconcile: deps.orchestrator._public(op) });
    }
    // Mechanical annotation happened: refresh the web.json slice for the affected
    // scope. FLAT vault: scope/key come from the note path (scopeKeyOfNote). The
    // feature/project digests are owned by the semantic `tower-summarize` generator
    // (rebuilding them mechanically here would clobber the synthesized prose with a
    // bullet list — ownership boundary), so re-derive them by enqueuing `summarize`.
    // Only `preferences` (which no semantic summarizer owns) is rebuilt mechanically.
    const annotatedAbs = result.annotatedAbs || result.newNoteAbs;
    try {
      if (annotatedAbs) {
        const { scope, key } = scopeKeyOfNote(annotatedAbs);
        if (scope) {
          reindexScope({ scope, key: key == null ? '' : key });
          if (scope === 'preferences') {
            rebuildScopeDigest(scope, key == null ? '' : key); // excludes superseded notes
          } else {
            // Feature/project: let the semantic generator re-derive the digest.
            deps.orchestrator.enqueue({
              name: 'summarize', scope: result.scope,
              args: { scope, key, level: scope },
              triggeredBy: 'system:resolve',
            });
          }
        }
      }
    } catch { /* derived/digest — non-fatal */ }
    res.json({ ok: true, ...result });
  });

  return r;
}
