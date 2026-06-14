// A tiny module-level pub/sub so the per-session Memory tab can ask the global
// Vault page to open a specific note (a `[[link]]` backlink click). App subscribes,
// switches to the ▤ Vault global view, and hands the target path to <VaultPage>.
// Module-singleton in the same spirit as useTowerSocket — no prop-drilling across
// the panel/global-view boundary.
type Listener = (vaultRelPath: string) => void;

const listeners = new Set<Listener>();

// Ask the app to open this vault-root-relative note path in the Vault page.
export function openInVault(vaultRelPath: string): void {
  for (const fn of [...listeners]) fn(vaultRelPath);
}

// Subscribe to open-in-vault requests. Returns an unsubscribe fn.
export function onOpenInVault(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
