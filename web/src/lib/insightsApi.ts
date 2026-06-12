// Typed fetch wrappers for the Module 5 insight surfaces (graph · conflicts ·
// proposed preferences · inbox · per-session diff/cost). Plain `fetch('/api/...')`
// per the app convention; every response shape mirrors server.js / lib/* verbatim.
//
// IMPORTANT: these return RAW data. Node labels, conflict note titles, and diff
// paths are LLM/vault-derived and may contain HTML metacharacters — callers MUST
// escape at render (React text nodes / Cytoscape canvas labels are both safe;
// never dangerouslySetInnerHTML).
import type {
  CommitResult,
  Conflict,
  ConflictChoice,
  CostResponse,
  DiffResponse,
  GraphResponse,
  InboxResponse,
  ProposedPreference,
} from '../types';

async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${res.status} ${await res.text().catch(() => '')}`);
  return res.json() as Promise<T>;
}

async function postJSON<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok && res.status !== 202) {
    throw new Error(`${res.status} ${await res.text().catch(() => '')}`);
  }
  return (res.status === 204 ? null : await res.json().catch(() => null)) as T;
}

// --- graph -------------------------------------------------------------------
export function getGraph(): Promise<GraphResponse> {
  return getJSON<GraphResponse>('/api/graph');
}

// Manual "Rebuild graph" — enqueues the global rebuild-graph op (Plan 4 owns the
// scope:'global' lock; this only fires the enqueue, never resolves anything).
export function rebuildGraph(): Promise<unknown> {
  return postJSON('/api/ops', { name: 'rebuild-graph', scope: 'global' });
}

// --- conflicts (render-only; Plan 4 owns the mechanics) ----------------------
export function getConflicts(): Promise<Conflict[]> {
  return getJSON<Conflict[]>('/api/conflicts');
}

export interface ResolveBody {
  choice: ConflictChoice;
  text?: string;
  title?: string;
}
// Resolving is HUMAN-GATED: only ever called from an explicit click handler, never
// auto-fired. The literal choice strings match the server contract exactly
// (write-your-own, NOT custom).
export function resolveConflict(id: string, body: ResolveBody): Promise<unknown> {
  return postJSON(`/api/conflicts/${encodeURIComponent(id)}/resolve`, body);
}

// --- proposed preferences (render-only; Plan 2 promotes) ---------------------
export async function getProposedPreferences(): Promise<ProposedPreference[]> {
  const r = await getJSON<{ proposed: ProposedPreference[] }>('/api/preferences/proposed');
  return Array.isArray(r?.proposed) ? r.proposed : [];
}
export function approvePreference(id: string): Promise<unknown> {
  return postJSON(`/api/preferences/proposed/${encodeURIComponent(id)}/approve`);
}
export function dismissPreference(id: string): Promise<unknown> {
  return postJSON(`/api/preferences/proposed/${encodeURIComponent(id)}/dismiss`);
}

// --- inbox -------------------------------------------------------------------
export function getInbox(): Promise<InboxResponse> {
  return getJSON<InboxResponse>('/api/inbox');
}

// --- per-session diff / stage / commit / cost --------------------------------
export function getDiff(sessionId: string): Promise<DiffResponse> {
  return getJSON<DiffResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/diff`);
}
export function stagePath(sessionId: string, path: string, unstage = false): Promise<unknown> {
  return postJSON(`/api/sessions/${encodeURIComponent(sessionId)}/stage`, { path, unstage });
}
export function commit(sessionId: string, message: string): Promise<CommitResult> {
  return postJSON<CommitResult>(`/api/sessions/${encodeURIComponent(sessionId)}/commit`, { message });
}
export function getCost(sessionId: string): Promise<CostResponse> {
  return getJSON<CostResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/cost`);
}
