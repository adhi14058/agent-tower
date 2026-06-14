// A tiny module-level pub/sub for the artifact "preview homes" (spec §1.5): open ONE
// artifact in the MAIN pane (over the live terminals) and request the right panel to
// EXPAND. Mirrors artifactDrawer.ts — App subscribes, renders the single overlay, and
// no prop-drilling crosses the viewer/page boundary.
import type { Artifact } from '../types';

type MainListener = (a: Artifact | null) => void;
type ExpandListener = () => void;
const mainL = new Set<MainListener>();
const expandL = new Set<ExpandListener>();

export function openInMain(a: Artifact): void { for (const fn of [...mainL]) fn(a); }
export function closeMain(): void { for (const fn of [...mainL]) fn(null); }
export function onMainArtifact(fn: MainListener): () => void { mainL.add(fn); return () => mainL.delete(fn); }

export function requestExpandPanel(): void { for (const fn of [...expandL]) fn(); }
export function onExpandPanel(fn: ExpandListener): () => void { expandL.add(fn); return () => expandL.delete(fn); }
