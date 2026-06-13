// A tiny module-level pub/sub so chrome outside the right panel (the menu-bar pending
// chip, a tree glyph) can ask the TabbedPanel to focus a specific tab — without
// prop-drilling the panel's private activeKey up through App. Same spirit as vaultNav.
import type { TabKey } from '../types';

type Listener = (key: TabKey) => void;
const listeners = new Set<Listener>();

// Ask the right panel to switch to `key` (e.g. focusTab('memory') from the pending chip).
export function focusTab(key: TabKey): void {
  for (const fn of [...listeners]) fn(key);
}

// Subscribe (TabbedPanel). Returns an unsubscribe fn.
export function onFocusTab(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
