import fs from 'fs';
import type { SessionSummary } from './types';

// lib (CommonJS, allowJs → any) — match the require-style used in registry.ts / routes/sessions.ts.
const { getManifest } = require('../lib/vault/manifest');
const { listProjects } = require('../lib/projects');

const INTERNAL_PROJECT_SEG = 'internal'; // reserved ops project — never user-visible

// A persisted session is "empty"/non-resumable when it has no transcript, or its transcript file
// (transcriptId is stored as an absolute .jsonl path) is gone or has no real content. Showing such
// rows is pointless clutter — they can't be resumed — so we hide them from the tree.
function hasUsableTranscript(transcriptId: unknown): boolean {
  if (!transcriptId || typeof transcriptId !== 'string') return false;
  if (transcriptId.endsWith('.jsonl')) {
    try { return fs.statSync(transcriptId).size >= 200; } catch { return false; }
  }
  return true; // a non-path transcript id (e.g. a bare UUID) — assume usable
}

// Persisted (on-disk, not-live) sessions as stopped SessionSummary rows. Reserved and archived
// sessions are excluded. status is forced to 'stopped' (the meta's last status is stale once the
// PTY is gone). Caller dedups against live transcripts.
export function listPersisted(): SessionSummary[] {
  const manifest = getManifest() as { sessions?: Record<string, { project: string; feature: string; meta: any }> };
  const projects = (listProjects() as Array<{ name: string; path: string }>) || [];
  const byPath = new Map(projects.map((p) => [p.path, p.name]));
  const out: SessionSummary[] = [];
  for (const [id, rec] of Object.entries(manifest.sessions || {})) {
    if (rec.project === INTERNAL_PROJECT_SEG) continue;
    const meta = rec.meta || {};
    if (meta.archived) continue;
    if (!hasUsableTranscript(meta.transcriptId)) continue; // hide empty/orphaned (non-resumable) rows
    const cwd = meta.cwd || '';
    out.push({
      id,
      projectPath: cwd,
      projectName: byPath.get(cwd) || rec.project,
      label: meta.name || id,
      project: rec.project,
      feature: rec.feature,
      session: id,
      name: meta.name || id,
      name_source: meta.name_source || 'default',
      status: 'stopped',
      cost: meta.cost ?? null,
      cwd,
      transcriptId: meta.transcriptId ?? null,
      cmd: '',
      tags: meta.tags || [],
      running: false,
    });
  }
  return out;
}
