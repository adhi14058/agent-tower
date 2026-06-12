/// <reference types="vite/client" />

// Ambient declarations for non-TS assets imported for side effects (CSS) and as
// modules (fonts), so the strict type-checker accepts the Vite import graph.
declare module '*.css';
declare module '*.woff2';
declare module '*.woff';

// @toast-ui/editor ships full types under ./types/index.d.ts, but its package.json
// `exports` map doesn't expose them, so `moduleResolution: bundler` can't resolve
// them automatically. Re-point the bare specifier at the shipped declarations.
declare module '@toast-ui/editor' {
  export * from '@toast-ui/editor/types/index';
  export { default } from '@toast-ui/editor/types/index';
}

// cytoscape-fcose ships no type declarations — declare the layout extension as a
// module so `cytoscape.use(fcose)` type-checks under strict mode.
declare module 'cytoscape-fcose' {
  import type { Ext } from 'cytoscape';
  const fcose: Ext;
  export default fcose;
}
