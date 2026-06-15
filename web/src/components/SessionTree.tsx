// SessionTree (v6 §5a) — FOLDED INTO SessionColumn. The per-feature, project-grouped
// session list (the feature header, ★ Starred cluster, collapsible project groups, drag
// reorder, dormant rows, star toggle, and the standardized row context menu) now all
// live in `SessionColumn.tsx`, which is the single column component the shell renders.
//
// This module is kept as a thin compatibility re-export so existing imports of
// `SessionTree` resolve to the same component and the same testids (`session-tree`,
// `tree-session-*`, `tree-feature-name`, `tree-add-session`, `session-dot-*`, …). New
// code should import `SessionColumn` directly.
import SessionColumn from './SessionColumn';
export type { SessionColumnProps as SessionTreeProps } from './SessionColumn';
export default SessionColumn;
