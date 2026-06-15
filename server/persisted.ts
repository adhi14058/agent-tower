import type { SessionSummary } from './types';

// lib (CommonJS, allowJs → any).
const { getWebIndex } = require('../lib/vault/webindex');
const { listProjects } = require('../lib/projects');

const INTERNAL_PROJECT_SEG = 'internal'; // reserved ops project — never user-visible

// Persisted (on-disk, not-live) sessions as DORMANT SessionSummary rows, rehydrated from
// web.json (spec §20/§2a). Only `archived:true` and reserved sessions are excluded — a
// thin/absent transcript is NO LONGER dropped (the old 200-byte filter is gone): such a
// row shows dormant and opens as a fresh PTY in the same home if it can't resume. The
// dormant status is read from meta.status: a crash (`error`) stays sticky/visible at a
// glance; everything else normalizes to `inactive` (a clean dormant / boot-rehydrated row,
// since a hard server kill never ran onExit so a stale live status may sit on disk).
// Caller dedups against live sessions by id + transcriptId.
export function listPersisted(): SessionSummary[] {
  const idx = getWebIndex() as { sessions?: Record<string, any> };
  const projects = (listProjects() as Array<{ name: string; path: string }>) || [];
  const byPath = new Map(projects.map((p) => [p.path, p.name]));
  const out: SessionSummary[] = [];
  for (const [id, meta] of Object.entries(idx.sessions || {})) {
    if (!meta) continue;
    if (meta.project === INTERNAL_PROJECT_SEG || meta.reserved) continue;
    if (meta.archived) continue;
    const cwd = meta.cwd || '';
    const status = meta.status === 'error' ? 'error' : 'inactive';
    out.push({
      id,
      projectPath: cwd,
      projectName: byPath.get(cwd) || meta.project,
      label: meta.name || id,
      project: meta.project,
      feature: meta.feature,
      session: id,
      name: meta.name || id,
      name_source: meta.name_source || 'default',
      status,
      cost: meta.cost ?? null,
      cwd,
      transcriptId: meta.transcriptId ?? null,
      cmd: '',
      tags: meta.tags || [],
      running: false,
      pendingMemory: false,
      pendingCount: 0,
      // Dormant rows have no live buffer; surface a persisted lastActive if meta carries
      // one (it usually won't — meta isn't rewritten on every keystroke), else null.
      lastActive: meta.lastActive ?? null,
      snippet: '',
      // v6 §2e/§5c/§4e — the star + override + durable ports survive a restart (web.json's
      // {...meta} dormant row carries them, so a reopened session keeps its state).
      statusOverride: (meta.statusOverride ?? null) as SessionSummary['statusOverride'],
      starred: !!meta.starred,
      livePorts: meta.livePorts || [],
    } as SessionSummary);
  }
  return out;
}
