// Pure mapper: the canonical { nodes, edges } (from GET /api/graph) → Cytoscape
// `elements` + a Phosphor-keyed stylesheet. No DOM, no Cytoscape import here.
//
// ESCAPING: node labels are LLM/vault-derived and may contain HTML metacharacters.
// They are placed in the `label` DATA field and rendered by Cytoscape onto a
// <canvas> via the `label` mapper — canvas text is drawn as glyphs, never parsed
// as HTML, so it cannot execute. We NEVER inject a label into innerHTML. The
// inspector panel (in the page) renders the same label as a React text node, which
// React escapes. This is the whole XSS story for graph labels (spec §12).
import type cytoscape from 'cytoscape';
import type { GraphEdge, GraphNode } from '../types';

// Phosphor cluster palette: derived off --accent + the --text-* ramp. Communities
// cycle through these; the colors stay on the green→teal phosphor band so the graph
// reads as one organism, not a rainbow. Resolved from CSS so a theme change flows
// through automatically (falls back to the literal token values headless).
// Aurora Solid token values (the default theme) — the headless fallback when getComputedStyle
// can't resolve the var (the live path reads the active theme's vars, so a theme swap flows
// through automatically).
const FALLBACKS: Record<string, string> = {
  '--accent': '#8a9bff',
  '--text-1': '#e9ecff',
  '--text-2': '#aab0d8',
  '--text-3': '#868cba',
  '--bg-0': '#10142a',
  '--bg-2': '#1d2247',
  '--border-2': '#3a4170',
};

function token(name: string): string {
  if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (v) return v;
  }
  return FALLBACKS[name] || '#62a8ea';
}

// A small, stable community palette keyed off the active theme ramp (cluster colors off
// --accent / --text-*, low-sat so they read as one family — the Aurora accent→cyan band by
// default). Literals lean on the Aurora token values so headless renders stay on-family.
export function communityPalette(): string[] {
  return [
    token('--accent'),   // accent (Aurora indigo)
    token('--text-2'),   // muted ramp
    '#5ad6ff',           // accent-soft (cyan) lean
    '#73ffc6',           // status-new (mint) lean
    token('--text-3'),   // dim ramp
    '#8a9bff',           // accent lean
  ];
}

// Map a node's community (number | string | null) to a stable palette index.
function communityIndex(community: number | string | null): number {
  if (community == null) return 0;
  if (typeof community === 'number') return Math.abs(Math.trunc(community));
  // string community (live fallback synthesizes scope-strings): hash it.
  let h = 0;
  for (let i = 0; i < community.length; i++) h = (h * 31 + community.charCodeAt(i)) >>> 0;
  return h;
}

export interface ElementData {
  nodes: cytoscape.ElementDefinition[];
  edges: cytoscape.ElementDefinition[];
}

// Build Cytoscape elements. `label` is carried RAW in data (rendered to canvas, see
// header). `community` is collapsed to a string class for styling stability.
export function graphElements(nodes: GraphNode[], edges: GraphEdge[]): ElementData {
  const palette = communityPalette();
  const ids = new Set(nodes.map((n) => n.id));

  const nodeEls: cytoscape.ElementDefinition[] = nodes.map((n) => {
    const idx = communityIndex(n.community) % palette.length;
    return {
      group: 'nodes',
      data: {
        id: n.id,
        label: n.label, // RAW — drawn to canvas, never innerHTML
        community: n.community == null ? '' : String(n.community),
        communityColor: palette[idx],
        isGod: n.isGod,
        superseded: n.superseded,
        supersededBy: n.supersededBy,
        type: n.type,
        source_location: n.source_location,
      },
      classes: [n.isGod ? 'god' : '', n.superseded ? 'superseded' : ''].filter(Boolean).join(' '),
    };
  });

  // Drop dangling edges (a target/source may be filtered out upstream).
  const edgeEls: cytoscape.ElementDefinition[] = edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({
      group: 'edges',
      data: {
        id: e.id,
        source: e.source,
        target: e.target,
        confidence: e.confidence == null ? 0.5 : e.confidence,
        relation: e.relation,
      },
    }));

  return { nodes: nodeEls, edges: edgeEls };
}

// The Phosphor stylesheet. God nodes are larger with an accent border; superseded
// nodes are faded (low opacity, --text-3) so a deprecated memory reads as ghosted
// without being deleted (invariant 9). Edge width/opacity track confidence.
export function graphStylesheet(): cytoscape.StylesheetJson {
  const accent = token('--accent');
  const text1 = token('--text-1');
  const text3 = token('--text-3');
  const border2 = token('--border-2');
  const bg0 = token('--bg-0');

  return [
    {
      selector: 'node',
      style: {
        'background-color': 'data(communityColor)',
        'border-width': 1,
        'border-color': border2,
        label: 'data(label)',
        color: text1,
        'font-family': 'JetBrains Mono, ui-monospace, monospace',
        'font-size': 9,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 3,
        'text-max-width': '90px',
        'text-wrap': 'ellipsis',
        width: 14,
        height: 14,
      },
    },
    {
      selector: 'node.god',
      style: {
        width: 26,
        height: 26,
        'border-width': 2,
        'border-color': accent,
        'font-size': 10,
        color: accent,
        'z-index': 10,
      },
    },
    {
      // Faded superseded nodes — ghosted, --text-3 label, no border emphasis.
      selector: 'node.superseded',
      style: {
        opacity: 0.32,
        color: text3,
        'border-color': text3,
        'background-color': text3,
      },
    },
    {
      selector: 'node:selected',
      style: {
        'border-width': 2,
        'border-color': accent,
        'overlay-color': accent,
        'overlay-opacity': 0.12,
      },
    },
    {
      selector: 'edge',
      style: {
        'curve-style': 'haystack',
        'line-color': border2,
        // width 1..3 by confidence; opacity 0.25..0.9 by confidence. Cytoscape's
        // `mapData` string mappers are valid at runtime but the typings expect a
        // number for these props, so cast through the documented escape hatch.
        width: 'mapData(confidence, 0, 1, 1, 3)' as unknown as number,
        opacity: 'mapData(confidence, 0, 1, 0.25, 0.9)' as unknown as number,
      },
    },
    {
      selector: 'edge:selected',
      style: { 'line-color': accent, opacity: 1 },
    },
    {
      // Dim everything not in the focused neighborhood (inspector "focus" affordance).
      selector: '.faded',
      style: { opacity: 0.12 },
    },
    {
      selector: 'node.background',
      style: { 'background-color': bg0 },
    },
  ];
}

// fcose layout options — a force-directed organic layout that settles communities
// into clusters. The page listens for `layoutstop` to flip window.__graphReady.
// fcose is an external extension (no bundled types for its options), so the object
// is cast to LayoutOptions for the typed `cy.layout()` call.
export function fcoseOptions(): cytoscape.LayoutOptions {
  return {
    name: 'fcose',
    quality: 'default',
    randomize: true,
    animate: false,        // headless determinism + a clean settle signal
    fit: true,
    padding: 30,
    nodeRepulsion: 6000,
    idealEdgeLength: 70,
    nodeSeparation: 90,
  } as unknown as cytoscape.LayoutOptions;
}
