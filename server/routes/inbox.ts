import express from 'express';
import fs from 'fs';
import path from 'path';
import type { Deps } from '../types';

const { listConflicts } = require('../../lib/conflicts');
const { buildInbox } = require('../../lib/inbox');
const { VAULT_ROOT } = require('../../lib/vault/paths');

export function makeInboxRouter(deps: Deps): express.Router {
  const r = express.Router();

  // GET /api/inbox -> { items, count } — the cross-project needs-you queue.
  r.get('/api/inbox', (_req: express.Request, res: express.Response) => {
    let proposed: any[] = [];
    try {
      const dir = path.join(VAULT_ROOT, 'preferences', 'proposed');
      proposed = fs.readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => {
          const abs = path.join(dir, e.name);
          let body = '', created = null;
          try {
            const text = fs.readFileSync(abs, 'utf8');
            const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
            if (fm) {
              body = fm[2].trim();
              const cm = /\bcreated:\s*(.+)$/m.exec(fm[1]);
              if (cm) created = cm[1].trim().replace(/^["']|["']$/g, '');
            } else { body = text.trim(); }
          } catch { /* ignore */ }
          return { id: path.basename(e.name, '.md'), text: body, created };
        });
    } catch { /* no proposed dir yet */ }
    let conflicts: any[] = [];
    try { conflicts = listConflicts(VAULT_ROOT); } catch { /* none */ }
    res.json(buildInbox({
      sessions: [...deps.sessions.values()],
      ops: deps.orchestrator.list(),
      conflicts,
      proposed,
    }));
  });

  return r;
}
