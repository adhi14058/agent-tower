// A tiny module-level pub/sub so any surface (the Gallery grid, the feature/project
// Artifacts tabs) can ask the app to open ONE shared artifact drawer — the same overlay,
// the same <ArtifactViewer> renderer, reused everywhere (spec §10.1). App subscribes,
// renders a single <ArtifactDrawer>, and wires "open in session ↗" with its own activate.
// Module-singleton in the same spirit as vaultNav — no prop-drilling across the
// page/overlay boundary, and exactly ONE drawer in the DOM (Plan 4 §7 test 7).
import type { Artifact } from '../types';

type Listener = (a: Artifact) => void;

const listeners = new Set<Listener>();

// Ask the app to open this artifact in the shared overlay drawer.
export function openArtifactDrawer(a: Artifact): void {
  for (const fn of [...listeners]) fn(a);
}

// Subscribe to open-drawer requests. Returns an unsubscribe fn.
export function onOpenArtifactDrawer(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
