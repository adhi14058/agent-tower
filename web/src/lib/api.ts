// Thin typed REST helpers for the feature-first shell. Every call hits the
// 127.0.0.1 server (same-origin); shapes mirror the backend contracts (flat-vault
// v4 §0.8 resolver + Plan-1/2 routes). 204 → null; non-2xx → throw with the body.
import type {
  Feature, ImportRow, MemoryLogResult, ProjectSummary, SessionSummary, TranscriptCandidate, TranscriptGroup,
} from '../types';

export async function rest<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 ? (null as T) : res.json();
}

export async function postJSON<T = unknown>(path: string, body?: unknown): Promise<T> {
  return rest<T>(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

// --- collections -------------------------------------------------------------
export const getSessions = () => rest<SessionSummary[]>('/api/sessions');
export const getProjects = () => rest<ProjectSummary[]>('/api/projects');
export const getFeatures = () => rest<Feature[]>('/api/features');

// Create a feature; returns the allocated fid (+ name/slug).
export const createFeature = (name: string) =>
  postJSON<{ ok: true; fid: string; name: string; slug: string }>('/api/features', { name });

// --- session lifecycle -------------------------------------------------------
// Spawn a session in a project (cwd = path). `feature` is a FEATURE ID (fid), not a name —
// an unknown fid is rejected; omit it (or pass 'untracked') for the adhoc catch-all. Keying
// spawn by name used to mint a duplicate feature whenever the target had been renamed.
export const spawnSession = (body: { path: string; name?: string; feature?: string; project?: string; cmd?: string }) =>
  postJSON<SessionSummary>('/api/sessions', body);

// Move a tracked session to an EXISTING feature (body = the fid; 404 on unknown).
export const moveSession = (id: string, fid: string) =>
  postJSON<{ ok: true; feature: string }>(`/api/sessions/${id}/move`, { feature: fid });

// §5 — SET a feature's whole active project set (psegs). The server diffs vs the current set:
// adds pin + propagate add-dir to member sessions; removes un-pin + strip add-dir (removed-with-
// sessions becomes a derived "disabled" lane). Returns the new set + the diff.
export const setFeatureProjects = (fid: string, psegs: string[]) =>
  rest<{ ok: true; projects: string[]; added: string[]; removed: string[] }>(`/api/features/${fid}/projects`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ psegs }),
  });

// §8 — the board "notes" pill: every member session's USER notes.md, newest-edited first.
export interface FeatureNote { sessionId: string; name: string; project: string; content: string; mtime: number }
export const getFeatureNotes = (fid: string) =>
  rest<{ notes: FeatureNote[] }>(`/api/features/${fid}/notes`);

// Resume (focus-or-spawn) a dormant session.
export const resumeSession = (id: string, body: { transcriptId?: string | null; path?: string }) =>
  postJSON<SessionSummary & { resumed: 'spawn' | 'focus' }>(`/api/sessions/${id}/resume`, body);

export const archiveSession = (id: string) =>
  postJSON<{ ok: true }>(`/api/sessions/${id}/archive`);

export const deleteSession = (id: string) =>
  rest(`/api/sessions/${id}`, { method: 'DELETE' });

export const renameSession = (id: string, name: string) =>
  postJSON<unknown>(`/api/sessions/${id}/rename`, { name });

export const shareMemory = (id: string, value: boolean) =>
  postJSON<{ ok: true; shareMemory: boolean }>(`/api/sessions/${id}/share-memory`, { value });

// --- adopt a raw transcript (§20b) -------------------------------------------
export const listTranscripts = (pseg: string) =>
  rest<{ transcripts: TranscriptCandidate[] }>(`/api/projects/${encodeURIComponent(pseg)}/transcripts`)
    .then((r) => r.transcripts ?? []);

export const adoptTranscript = (body: { feature: string; project?: string; transcriptId: string; cwd?: string }) =>
  postJSON<SessionSummary>('/api/sessions/adopt', body);

// --- import inbox (global, cross-project) ------------------------------------
// Every ~/.claude project with un-imported conversations (cheap accordion headers).
export const listTranscriptGroups = () =>
  rest<{ groups: TranscriptGroup[] }>('/api/transcripts/groups').then((r) => r.groups ?? []);

// One project's un-imported rows, keyed by its encoded folder name (works for untracked projects).
export const listTranscriptsForDir = (dir: string) =>
  rest<{ transcripts: ImportRow[] }>(`/api/transcripts?dir=${encodeURIComponent(dir)}`).then((r) => r.transcripts ?? []);

// Bulk-import N raw transcripts into ONE feature; items may span projects (each carries its cwd).
export const adoptBulk = (body: { feature: string; items: { transcriptId: string; cwd: string }[] }) =>
  postJSON<{ created: SessionSummary[] }>('/api/sessions/adopt-bulk', body);

// --- memory ------------------------------------------------------------------
// The Plan-2 running-log feed (chronological; newest-first). `key` = fid | pseg
// (omit for preferences).
export const getMemoryLog = (scope: 'feature' | 'project' | 'preferences', key?: string) => {
  const q = key ? `?key=${encodeURIComponent(key)}` : '';
  return rest<MemoryLogResult>(`/api/memory/${scope}/log${q}`);
};
