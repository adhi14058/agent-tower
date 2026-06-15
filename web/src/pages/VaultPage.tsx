// §8e — the ▤ Vault global view: a THREE-PANE SCOPE BROWSER.
//   [ scope rail ] | [ adaptive tree ] | [ universal file viewer ]
//
// The far-left VaultScopeRail picks a SCOPE (Sessions · Features · Memory · Projects ·
// Preferences · Archived); the middle VaultTree shows that scope's entries — flat when
// shallow, expandable when nested — with readable names (§3c UUID→name), per-type icons
// (§8f), and plumbing hidden by default (§8a). The right pane is the universal
// type-aware <VaultFileViewer> (§8d, built by P9): it renders the selected FILE no matter
// the extension. Selecting a FOLDER clears the viewer (§3b).
//
// This page is the SHELL: it owns navigation/selection and resolves [[wikilinks]]
// (onLink); the viewer owns rendering/editing. The two meet only at the frozen
// VaultFileViewerProps contract (web/src/types.ts).
import { useCallback, useEffect, useMemo, useState } from 'react';
import VaultScopeRail from '../components/VaultScopeRail';
import type { VaultScope } from '../components/VaultScopeRail';
import VaultTree from '../components/VaultTree';
import VaultFileViewer from '../components/VaultFileViewer';

// Infer which scope owns a vault-rel path (so a deep-link / [[link]] selects the right
// rail tab). Most specific first; an unrecognized root falls back to `memory`.
function scopeForPath(rel: string): VaultScope {
  if (rel.startsWith('features/_archive')) return 'archived';
  if (rel.startsWith('features')) return 'features';
  if (rel.startsWith('memory/project')) return 'projects';
  if (rel.startsWith('memory')) return 'memory';
  if (rel.startsWith('preferences')) return 'preferences';
  if (rel.startsWith('artifacts')) return 'artifacts';
  if (rel.startsWith('sessions')) return 'sessions';
  return 'memory';
}

export default function VaultPage({ openPath }: { openPath?: string | null }) {
  const [scope, setScope] = useState<VaultScope>('preferences');
  const [selected, setSelected] = useState<string | null>(null);   // selected FILE
  const [selectedDir, setSelectedDir] = useState<string>('');      // selected FOLDER
  const [reloadKey, setReloadKey] = useState(0);

  const bumpReload = useCallback(() => setReloadKey((n) => n + 1), []);

  // Select a FILE → the viewer renders it.
  const selectFile = useCallback((rel: string) => {
    setSelected(rel);
    setSelectedDir('');
  }, []);

  // §3b — Select a FOLDER → clear the selected file so the viewer empties (don't leave
  // the previously-opened file rendered on the right). EXCEPTION: an artifact BUNDLE
  // (`artifacts/<id>`) is a folder, but selecting it means "open the artifact" (like the
  // gallery) — so auto-open its entry file (from the bundle's meta.json) in the viewer.
  const selectDir = useCallback((rel: string) => {
    setSelectedDir(rel);
    setSelected(null);
    const m = rel.match(/^artifacts\/([^/]+)$/);
    if (!m) return;
    fetch(`/api/vault/${rel}/meta.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        let entry = 'index.html';
        try { entry = JSON.parse(d?.content || '{}').entry || 'index.html'; } catch { /* default */ }
        setSelected(`${rel}/${entry}`);
      })
      .catch(() => { /* leave the viewer empty if the bundle has no readable meta */ });
  }, []);

  // Switching scope clears the current selection (the tree shows a different root).
  const onScope = useCallback((s: VaultScope) => {
    setScope(s);
    setSelected(null);
    setSelectedDir('');
  }, []);

  // §8b/§8d — the viewer saved a file; refresh the tree (a new/renamed file may appear).
  const onSaved = useCallback((_rel: string) => { bumpReload(); }, [bumpReload]);

  // onLink — resolve a [[wikilink]] target to a vault-rel path and open it. The shell
  // knows the current file's dir, so it resolves same-dir-first then a basename fallback
  // (ports the prior resolvePreviewLink logic). The viewer only *calls* onLink(target).
  const onLink = useCallback((target: string) => {
    const resolved = resolveLink(target, selected);
    if (!resolved) return;
    setScope(scopeForPath(resolved));
    selectFile(resolved);
  }, [selected, selectFile]);

  // External open request (Memory-tab `[[link]]` / "reveal in vault" → openInVault bus,
  // routed by App as `openPath`). A FILE path opens in the viewer; a FOLDER path (e.g.
  // `sessions/<id>` from the session ⋯ "reveal") selects the folder in its scope.
  useEffect(() => {
    if (!openPath) return;
    const target = openPath;
    setScope(scopeForPath(target));
    // A path with a file extension → open as a file; otherwise treat as a folder.
    if (/\.[a-z0-9]+$/i.test(target)) selectFile(target);
    else selectDir(target);
  }, [openPath, selectFile, selectDir]);

  const viewerProps = useMemo(() => ({ relPath: selected, onLink, onSaved }), [selected, onLink, onSaved]);

  return (
    <div className="h-full w-full flex bg-bg-0 font-mono" data-testid="vault-page">
      <VaultScopeRail scope={scope} onScope={onScope} />
      <VaultTree
        scope={scope}
        selected={selected}
        selectedDir={selectedDir}
        onSelectFile={selectFile}
        onSelectDir={selectDir}
        reloadKey={reloadKey}
        onMutated={bumpReload}
      />
      <div data-testid="vault-pane-viewer" className="flex-1 min-w-0 h-full flex flex-col bg-bg-1">
        <VaultFileViewer {...viewerProps} />
      </div>
    </div>
  );
}

// --- helpers ------------------------------------------------------------------

// Resolve a `[[target]]` to a vault-rel path. An explicit slash path is honored as-is
// (adding .md if it has no extension); a bare name resolves relative to the current
// file's dir first, then as a vault-root basename. Mirrors the prior resolvePreviewLink.
function resolveLink(target: string, current: string | null): string | null {
  const t = target.trim();
  if (!t) return null;
  const hasExt = /\.[a-z0-9]+$/i.test(t);
  if (t.includes('/')) return hasExt ? t : `${t}.md`;
  const name = hasExt ? t : `${t}.md`;
  if (current) {
    const dir = current.split('/').slice(0, -1).join('/');
    return dir ? `${dir}/${name}` : name;
  }
  return name;
}
