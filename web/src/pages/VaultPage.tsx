// The ▤ Vault global view (Plan 2, Task 11): a file tree of the vault + a
// Toast-UI-Editor markdown surface, themed to the Phosphor tokens (dark, mono).
//
// Layout (matches the v2/v3 brainstorm mockups):
//   [ file tree ] | [ file header: title · saved/dirty · Save · Delete ]
//                   [ Google-Docs-style toolbar (Toast UI) + ✎ Edit / 👁 Preview ]
//                   [ slim frontmatter chip strip ]
//                   [ editor (markdown WYSIWYG) ⇄ preview (rendered) ]
//
// The Save/Delete and the Edit/Preview toggle are our OWN Phosphor buttons (1px
// border, accent on hover, mono) — not theme-painted Toast internals — so the
// Phosphor contract is assertable regardless of the third-party chrome. Toast UI's
// own toolbar is themed via vault-editor.css to read as part of the dark surface.
//
// `[[link]]` navigation: clicking a backlink in the rendered preview (or via the
// openInVault bus from the Memory tab) selects + opens the target note in the tree.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import Editor from '@toast-ui/editor';
import '@toast-ui/editor/dist/toastui-editor.css';
import '@toast-ui/editor/dist/theme/toastui-editor-dark.css';
import '../styles/vault-editor.css';
import type { VaultEntry } from '../types';
import Empty from '../components/states/Empty';
import { useDialog } from '../hooks/useDialog';
import { useContextMenu } from '../components/ContextMenu';
import type { MenuItem } from '../components/ContextMenu';
import { renderMarkdown } from '../lib/markdown';

// --- vault REST ---------------------------------------------------------------
async function listDir(relPath: string): Promise<VaultEntry[]> {
  const res = await fetch(`/api/vault/${relPath}`);
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data.entries) ? (data.entries as VaultEntry[]) : [];
}
async function getFile(relPath: string): Promise<string> {
  const res = await fetch(`/api/vault/${relPath}`);
  if (!res.ok) throw new Error(`GET ${relPath} → ${res.status}`);
  const data = await res.json();
  return typeof data.content === 'string' ? data.content : '';
}
async function putFile(relPath: string, content: string): Promise<void> {
  const res = await fetch(`/api/vault/${relPath}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) throw new Error(`PUT ${relPath} → ${res.status}`);
}
async function deleteFile(relPath: string): Promise<void> {
  const res = await fetch(`/api/vault/${relPath}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`DELETE ${relPath} → ${res.status}`);
}

// --- frontmatter parse (display-only chips) -----------------------------------
function parseFrontmatter(md: string): { fm: Record<string, string>; body: string } {
  const m = md.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: md };
  const fm: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { fm, body: m[2] };
}

// --- file glyph ---------------------------------------------------------------
function fileGlyph(name: string): string {
  if (name.endsWith('.md')) return '📄';
  if (name.endsWith('.html')) return '🌐';
  return '·';
}

// --- folders pane (dirs-only tree) --------------------------------------------
// A dirs-only fork of TreeNode for the three-pane layout: it lists ONLY child dirs
// (files live in the separate files pane). Clicking a row SELECTS the folder and
// ensures it is expanded (expand-on-select) — it never toggle-collapses, so drilling
// into memory/project/demo stays reachable. A separate caret toggles expansion.
interface FolderNodeProps {
  name: string;
  relPath: string;
  depth: number;
  selectedDir: string;
  onSelectDir: (relPath: string) => void;
  reloadKey: number;
  onMenu?: (e: ReactMouseEvent, relPath: string) => void;
  onDropPath?: (src: string, destDir: string) => void;
}

function FolderNode({ name, relPath, depth, selectedDir, onSelectDir, reloadKey, onMenu, onDropPath }: FolderNodeProps) {
  const [open, setOpen] = useState(depth === 0);
  const [children, setChildren] = useState<VaultEntry[] | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const loadChildren = useCallback(() => {
    listDir(relPath).then((entries) => {
      const dirs = entries.filter((e) => e.type === 'dir');
      dirs.sort((a, b) => a.name.localeCompare(b.name));
      setChildren(dirs);
    });
  }, [relPath]);

  useEffect(() => {
    if (open) loadChildren();
  }, [open, loadChildren, reloadKey]);

  const isSelected = selectedDir === relPath;

  return (
    <div>
      <div
        data-testid={`vault-folder-${relPath}`}
        role="button"
        tabIndex={0}
        onClick={() => { setOpen(true); onSelectDir(relPath); }}
        onContextMenu={onMenu ? (e) => { e.stopPropagation(); onMenu(e, relPath); } : undefined}
        onDragOver={onDropPath ? (e) => { e.preventDefault(); setDragOver(true); } : undefined}
        onDragLeave={onDropPath ? () => setDragOver(false) : undefined}
        onDrop={onDropPath ? (e) => {
          e.preventDefault(); e.stopPropagation(); setDragOver(false);
          const src = e.dataTransfer.getData('text/vault-path');
          if (src) onDropPath(src, relPath);
        } : undefined}
        className={
          'w-full flex items-center gap-1.5 px-1.5 py-0.5 text-left font-mono text-xs rounded-sm cursor-pointer ' +
          'transition-colors ' +
          (dragOver ? 'bg-bg-2 ring-1 ring-accent ' : '') +
          (isSelected ? 'bg-bg-2 text-text-1 border border-accent' : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border border-transparent')
        }
        style={{ paddingLeft: `${6 + depth * 12}px` }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? 'collapse' : 'expand'}
          data-testid={`vault-folder-toggle-${relPath}`}
          onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
          className="text-text-3 w-3 shrink-0 leading-none"
        >
          {open ? '▾' : '▸'}
        </button>
        <span className="truncate">{name}</span>
      </div>
      {open && children && (
        <div>
          {children.map((c) => (
            <FolderNode
              key={c.name}
              name={c.name}
              relPath={`${relPath}/${c.name}`}
              depth={depth + 1}
              selectedDir={selectedDir}
              onSelectDir={onSelectDir}
              reloadKey={reloadKey}
              onMenu={onMenu}
              onDropPath={onDropPath}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// --- file kind classifier -----------------------------------------------------
type FileKind = 'md' | 'html' | 'image' | 'text' | 'binary';
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'];
const TEXT_EXT = ['json', 'js', 'ts', 'tsx', 'css', 'txt', 'yml', 'yaml', 'sh', 'py', 'toml', 'xml', 'csv', 'log'];
function classify(rel: string): FileKind {
  const ext = (rel.split('.').pop() || '').toLowerCase();
  if (ext === 'md') return 'md';
  if (ext === 'html' || ext === 'htm') return 'html';
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (TEXT_EXT.includes(ext)) return 'text';
  return 'binary';
}

// Mirror of the server's isStructural (lib/vault/files-router.js): web.json, any
// meta.json, the scope root dirs, and memory/feature + memory/project are locked
// (no rename/move/delete; locked rows expose only Copy path). digest.md is NOT
// locked (the pinned/editable-digest feature writes it) — keep in sync with the server.
const SCOPE_ROOTS = new Set(['features', 'sessions', 'artifacts', 'memory', 'preferences', 'assets']);
function isStructuralClient(rel: string): boolean {
  const parts = String(rel || '').split('/').filter(Boolean);
  const base = parts[parts.length - 1] || '';
  if (rel === 'web.json' || base === 'meta.json') return true;
  if (parts.length === 1 && SCOPE_ROOTS.has(parts[0])) return true;
  if (parts.length === 2 && parts[0] === 'memory' && (parts[1] === 'feature' || parts[1] === 'project')) return true;
  return false;
}

// --- the page -----------------------------------------------------------------
type Mode = 'edit' | 'preview';

export default function VaultPage({ openPath }: { openPath?: string | null }) {
  const dialog = useDialog();
  const openMenu = useContextMenu();
  const [roots, setRoots] = useState<VaultEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [fileType, setFileType] = useState<FileKind | null>(null);
  const [codeText, setCodeText] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Mode>('edit');
  const [fm, setFm] = useState<Record<string, string>>({});
  const [treeReload, setTreeReload] = useState(0);
  // Three-pane state: the folder selected in the folders pane + its files (files pane).
  const [selectedDir, setSelectedDir] = useState<string>('');
  const [dirFiles, setDirFiles] = useState<VaultEntry[]>([]);

  const previewHostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const fmRef = useRef<Record<string, string>>({});
  fmRef.current = fm;
  // Markdown body queued before the editor host has mounted (a file opened while
  // the editor column was showing the empty state) — applied on editor creation.
  const pendingMdRef = useRef<string | null>(null);

  // The editor host is mounted only when a .md file is open. A CALLBACK REF creates
  // the Toast UI editor the moment the host appears and destroys it when it leaves,
  // so initialization never races the conditional mount.
  const attachEditor = useCallback((host: HTMLDivElement | null) => {
    if (host) {
      if (editorRef.current) return;
      const ed = new Editor({
        el: host,
        height: '100%',
        initialEditType: 'wysiwyg',
        previewStyle: 'vertical',
        theme: 'dark',
        usageStatistics: false,
        hideModeSwitch: true, // we drive Edit/Preview with our own Phosphor toggle
        initialValue: pendingMdRef.current ?? '',
        events: { change: () => setDirty(true) },
      });
      pendingMdRef.current = null;
      editorRef.current = ed;
      // Test seam: deterministic markdown injection for the e2e (mirrors __fleetWS).
      window.__vaultEditor = {
        setMarkdown: (md: string) => ed.setMarkdown(md),
        getMarkdown: () => ed.getMarkdown(),
      };
    } else if (editorRef.current) {
      try { editorRef.current.destroy(); } catch { /* ignore */ }
      editorRef.current = null;
      delete window.__vaultEditor;
    }
  }, []);

  // Initial vault root listing.
  const loadRoots = useCallback(() => {
    listDir('').then((entries) => {
      entries.sort((a, b) =>
        a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1);
      setRoots(entries);
    });
  }, []);
  useEffect(() => { loadRoots(); }, [loadRoots]);

  // Select a folder in the folders pane → list its files into the files pane.
  const selectDir = useCallback((rel: string) => {
    setSelectedDir(rel);
    listDir(rel).then((entries) => {
      const files = entries.filter((e) => e.type === 'file');
      files.sort((a, b) => a.name.localeCompare(b.name));
      setDirFiles(files);
    });
  }, []);

  // Re-fetch the currently-selected folder's files (after create/delete/move).
  const reloadFiles = useCallback(() => {
    if (selectedDir) selectDir(selectedDir);
  }, [selectedDir, selectDir]);

  // Open a markdown file: load contents, strip frontmatter into chips, fill editor.
  // If the editor host hasn't mounted yet (opening from the empty state), queue the
  // body so the callback ref applies it as the editor's initial value.
  const openMarkdown = useCallback(async (relPath: string) => {
    setLoadingFile(true);
    setFileError(null);
    setMode('edit');
    try {
      const raw = await getFile(relPath);
      const { fm: parsed, body } = parseFrontmatter(raw);
      setFm(parsed);
      if (editorRef.current) editorRef.current.setMarkdown(body);
      else pendingMdRef.current = body;
      setDirty(false);
    } catch (e) {
      setFileError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingFile(false);
    }
  }, []);

  const onOpen = useCallback((relPath: string, type: 'file' | 'dir') => {
    if (type !== 'file') return;
    setSelected(relPath);
    const kind = classify(relPath);
    setFileType(kind);
    if (kind === 'md') {
      openMarkdown(relPath);
    } else if (kind === 'text' || kind === 'html') {
      // Reset md-specific state; load content into codeText.
      setFm({});
      setMode('edit');
      setLoadingFile(true);
      setFileError(null);
      setDirty(false);
      getFile(relPath).then((content) => {
        setCodeText(content);
        setLoadingFile(false);
      }).catch((e) => {
        setFileError(e instanceof Error ? e.message : String(e));
        setLoadingFile(false);
      });
    } else {
      // image / binary: no content fetch needed
      setFm({});
      setMode('edit');
      setDirty(false);
      setCodeText('');
    }
  }, [openMarkdown]);

  // --- tree mutations (Task 3): context menu + drag-to-move -------------------
  // Refresh BOTH the root folder list (loadRoots — picks up new/removed top-level
  // dirs) and every expanded FolderNode's children (treeReload bump).
  const reloadTree = useCallback(() => { loadRoots(); setTreeReload((n) => n + 1); }, [loadRoots]);

  // Move src → destDir (drag-drop or rename), then refresh the affected panes.
  const moveTo = useCallback(async (src: string, to: string) => {
    if (isStructuralClient(src) || isStructuralClient(to)) return;
    await fetch(`/api/vault/${src}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to }),
    });
    reloadTree();
    reloadFiles();
  }, [reloadTree, reloadFiles]);

  // Drop a dragged file onto a folder → move it there (basename preserved).
  const onDropPath = useCallback((src: string, destDir: string) => {
    if (isStructuralClient(destDir)) return;
    const base = src.split('/').pop() || '';
    const to = destDir ? `${destDir}/${base}` : base;
    if (to !== src) void moveTo(src, to);
  }, [moveTo]);

  // Right-click menu for a folder (rel='' = the folders-pane root / vault root).
  const folderMenu = useCallback((rel: string): MenuItem[] => {
    const locked = isStructuralClient(rel);
    return [
      { label: 'New file', onClick: async () => {
        const n = await dialog.prompt('File name:', { title: 'New file', default: 'note.md' });
        if (n) {
          await fetch(`/api/vault/${rel ? rel + '/' : ''}${n}`, {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '' }),
          });
          if (rel === selectedDir) reloadFiles(); else selectDir(rel);
        }
      } },
      { label: 'New folder', onClick: async () => {
        const n = await dialog.prompt('Folder name:', { title: 'New folder' });
        if (n) { await fetch(`/api/vault/${rel ? rel + '/' : ''}${n}`, { method: 'POST' }); reloadTree(); }
      } },
      ...(locked ? [] : [
        { label: 'Rename', onClick: async () => {
          const n = await dialog.prompt('New name:', { title: 'Rename', default: rel.split('/').pop() });
          if (n) await moveTo(rel, rel.split('/').slice(0, -1).concat(n).join('/'));
        } },
        { separator: true, label: '' },
        { label: 'Delete', danger: true, onClick: async () => {
          if (await dialog.confirm(`Delete ${rel}?`, { title: 'Delete folder', danger: true, okLabel: 'Delete' })) {
            await fetch(`/api/vault/${rel}`, { method: 'DELETE' }); reloadTree();
          }
        } },
      ] as MenuItem[]),
    ];
  }, [dialog, reloadFiles, reloadTree, moveTo, selectDir, selectedDir]);

  // Right-click menu for a file row.
  const fileMenu = useCallback((rel: string): MenuItem[] => {
    const locked = isStructuralClient(rel);
    return [
      { label: 'Open', onClick: () => onOpen(rel, 'file') },
      ...(locked ? [
        { label: 'Copy path', onClick: () => navigator.clipboard?.writeText(rel) },
      ] as MenuItem[] : [
        { label: 'Rename', onClick: async () => {
          const n = await dialog.prompt('New name:', { title: 'Rename', default: rel.split('/').pop() });
          if (n) await moveTo(rel, rel.split('/').slice(0, -1).concat(n).join('/'));
        } },
        { label: 'Delete', danger: true, onClick: async () => {
          if (await dialog.confirm(`Delete ${rel}?`, { title: 'Delete file', danger: true, okLabel: 'Delete' })) {
            await fetch(`/api/vault/${rel}`, { method: 'DELETE' });
            if (selected === rel) { setSelected(null); setFileType(null); }
            reloadFiles();
          }
        } },
      ] as MenuItem[]),
    ];
  }, [dialog, moveTo, onOpen, reloadFiles, selected]);

  // External open request (Memory-tab `[[link]]` → openInVault bus, routed by App).
  useEffect(() => {
    if (openPath) onOpen(openPath, 'file');
  }, [openPath, onOpen]);

  // Re-render the preview when we flip to preview mode.
  useEffect(() => {
    if (mode === 'preview' && previewHostRef.current && editorRef.current) {
      const md = reassemble(fmRef.current, editorRef.current.getMarkdown());
      renderPreview(previewHostRef.current, md, (target) => {
        const resolved = resolvePreviewLink(target, roots, selected);
        if (resolved) onOpen(resolved, 'file');
      });
    }
  }, [mode, roots, selected, onOpen]);

  const onSave = useCallback(async () => {
    if (!selected) return;
    setSaving(true);
    setFileError(null);
    try {
      if (fileType === 'text' || fileType === 'html') {
        await putFile(selected, codeText);
      } else if (editorRef.current) {
        const md = reassemble(fmRef.current, editorRef.current.getMarkdown());
        await putFile(selected, md);
      } else {
        return;
      }
      setDirty(false);
    } catch (e) {
      setFileError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [selected, fileType, codeText]);

  const onDelete = useCallback(async () => {
    if (!selected) return;
    if (!(await dialog.confirm(`Delete ${selected}?`, { title: 'Delete note', danger: true, okLabel: 'Delete' }))) return;
    try {
      await deleteFile(selected);
      setSelected(null);
      setFileType(null);
      setFm({});
      setCodeText('');
      editorRef.current?.setMarkdown('');
      setTreeReload((n) => n + 1);
      loadRoots();
      reloadFiles();
    } catch (e) {
      setFileError(e instanceof Error ? e.message : String(e));
    }
  }, [selected, loadRoots, dialog, reloadFiles]);

  const title = fm.title || (selected ? selected.split('/').pop() : '');
  const showEditor = fileType === 'md';
  const showSave = fileType === 'md' || fileType === 'text' || fileType === 'html';
  const showModeToggle = fileType === 'md' || fileType === 'html';

  return (
    <div className="h-full w-full flex bg-bg-0 font-mono" data-testid="vault-page">
      {/* Pane 1: folders (dirs only) */}
      <div
        data-testid="vault-pane-folders"
        className="w-52 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1"
        onContextMenu={(e) => openMenu(e, folderMenu(''))}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const src = e.dataTransfer.getData('text/vault-path');
          if (src) onDropPath(src, '');
        }}
      >
        <div className="px-3 py-2 border-b border-border-1 font-mono text-text-3 text-xs"># folders</div>
        <div className="flex-1 overflow-auto py-1.5 px-1" data-testid="vault-tree">
          {roots == null && <div className="px-2 py-1 text-text-3 text-xs">loading…</div>}
          {roots != null && roots.filter((e) => e.type === 'dir').length === 0 && (
            <div className="px-2 py-1 text-text-3 text-xs italic" data-testid="vault-tree-empty">
              vault is empty
            </div>
          )}
          {roots?.filter((e) => e.type === 'dir').map((e) => (
            <FolderNode
              key={e.name}
              name={e.name}
              relPath={e.name}
              depth={0}
              selectedDir={selectedDir}
              onSelectDir={selectDir}
              reloadKey={treeReload}
              onMenu={(ev, rel) => openMenu(ev, folderMenu(rel))}
              onDropPath={onDropPath}
            />
          ))}
        </div>
      </div>

      {/* Pane 2: files in the selected folder */}
      <div
        data-testid="vault-pane-files"
        className="w-56 shrink-0 h-full flex flex-col bg-bg-1 border-r border-border-1"
        onContextMenu={(e) => { if (selectedDir) openMenu(e, folderMenu(selectedDir)); }}
      >
        <div className="px-3 py-2 border-b border-border-1 font-mono text-text-3 text-xs flex items-center justify-between">
          <span className="truncate"># {selectedDir || 'vault'}</span>
        </div>
        <div className="flex-1 overflow-auto py-1.5 px-1" data-testid="vault-files">
          {dirFiles.map((f) => {
            const rel = `${selectedDir}/${f.name}`;
            return (
              <button
                key={f.name}
                type="button"
                data-testid={`vault-file-${rel}`}
                draggable={!isStructuralClient(rel)}
                onDragStart={(e) => { e.dataTransfer.setData('text/vault-path', rel); e.dataTransfer.effectAllowed = 'move'; }}
                onClick={() => onOpen(rel, 'file')}
                onContextMenu={(e) => { e.stopPropagation(); openMenu(e, fileMenu(rel)); }}
                className={
                  'w-full flex items-center gap-1.5 px-2 py-0.5 text-left font-mono text-xs rounded-sm ' +
                  (selected === rel
                    ? 'bg-bg-2 text-text-1 border border-accent'
                    : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border border-transparent')
                }
              >
                <span className="w-3 shrink-0">{fileGlyph(f.name)}</span>
                <span className="truncate">{f.name}</span>
              </button>
            );
          })}
          {selectedDir && dirFiles.length === 0 && (
            <div className="px-2 py-1 text-text-3 text-[10px] italic" data-testid="vault-files-empty">
              no files
            </div>
          )}
          {!selectedDir && (
            <div className="px-2 py-1 text-text-3 text-[10px] italic">select a folder</div>
          )}
        </div>
      </div>

      {/* Pane 3: editor column */}
      <div data-testid="vault-pane-editor" className="flex-1 min-w-0 h-full flex flex-col bg-bg-1">
        {!selected && (
          <Empty label="# vault" hint="Select a note from the tree to view or edit it." />
        )}

        {selected && (
          <>
            {/* file header */}
            <div className="flex items-center gap-3 px-4 py-2 border-b border-border-1 bg-bg-1 shrink-0">
              <span className="font-mono text-text-1 text-sm truncate" data-testid="vault-file-title">{title}</span>
              <span
                className={'font-mono text-[11px] shrink-0 ' + (dirty ? 'text-warn' : 'text-ok')}
                data-testid="vault-save-state"
              >
                ● {dirty ? 'unsaved' : 'saved'}
              </span>
              <span className="ml-auto flex gap-2 shrink-0">
                {showSave && (
                  <button
                    type="button"
                    data-testid="vault-save"
                    onClick={onSave}
                    disabled={saving}
                    className="px-3 py-1 rounded-sm border border-border-2 font-mono text-xs text-text-1 hover:border-accent hover:text-accent transition-colors disabled:opacity-50"
                  >
                    {saving ? 'saving…' : 'Save'}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="vault-delete"
                  onClick={onDelete}
                  className="px-3 py-1 rounded-sm border border-border-2 font-mono text-xs text-text-2 hover:border-err hover:text-err transition-colors"
                >
                  Delete
                </button>
              </span>
            </div>

            {showModeToggle && (
              /* edit/preview toggle bar — Toast UI's own toolbar lives inside the
                 editor host below; this bar carries our Phosphor mode toggle. */
              <div className="flex items-center gap-2 px-4 py-1.5 border-b border-border-1 bg-bg-1 shrink-0">
                <span className="font-mono text-text-3 text-[10px]"># {fileType === 'md' ? 'markdown' : 'html'}</span>
                <span className="ml-auto inline-flex rounded-sm border border-border-2 overflow-hidden" role="group" aria-label="Edit/Preview">
                  <button
                    type="button"
                    data-testid="vault-mode-edit"
                    aria-pressed={mode === 'edit'}
                    onClick={() => setMode('edit')}
                    className={
                      'px-3 py-1 font-mono text-xs transition-colors ' +
                      (mode === 'edit' ? 'bg-bg-2 text-accent' : 'text-text-2 hover:text-text-1')
                    }
                  >
                    ✎ Edit
                  </button>
                  <button
                    type="button"
                    data-testid="vault-mode-preview"
                    aria-pressed={mode === 'preview'}
                    onClick={() => setMode('preview')}
                    className={
                      'px-3 py-1 font-mono text-xs border-l border-border-2 transition-colors ' +
                      (mode === 'preview' ? 'bg-bg-2 text-accent' : 'text-text-2 hover:text-text-1')
                    }
                  >
                    👁 Preview
                  </button>
                </span>
              </div>
            )}

            {showEditor && (
              /* frontmatter chip strip (md only) */
              <div className="flex flex-wrap items-center gap-1.5 px-4 py-1.5 border-b border-border-1 bg-bg-1 shrink-0" data-testid="vault-frontmatter">
                {Object.entries(fm)
                  .filter(([k]) => k !== 'title' && k !== 'summary')
                  .slice(0, 8)
                  .map(([k, v]) => (
                    <span key={k} className="px-2 py-0.5 rounded-full border border-border-1 bg-bg-0/40 font-mono text-[10px] text-text-2">
                      {k}: {v}
                    </span>
                  ))}
                {Object.keys(fm).length === 0 && (
                  <span className="font-mono text-[10px] text-text-3 italic">no frontmatter</span>
                )}
              </div>
            )}

            {/* body: loading / error / editor / preview / html */}
            <div className="flex-1 min-h-0 relative" data-testid="vault-body">
              {loadingFile && (
                <div className="absolute inset-0 grid place-items-center font-mono text-text-3 text-xs z-10 bg-bg-1/80">
                  loading…
                </div>
              )}
              {fileError && (
                <div className="absolute top-2 left-4 right-4 font-mono text-err text-xs z-10">{fileError}</div>
              )}

              {/* The Toast UI editor host mounts whenever a .md file is open; the
                  callback ref creates/destroys the instance with it. We hide it in
                  preview mode rather than unmount it (preserves edit state). */}
              {showEditor && (
                <div
                  ref={attachEditor}
                  data-testid="vault-editor"
                  className="h-full"
                  style={{ display: mode === 'edit' ? 'block' : 'none' }}
                />
              )}

              {showEditor && mode === 'preview' && (
                <div
                  ref={previewHostRef}
                  data-testid="vault-preview"
                  className="h-full overflow-auto px-6 py-5 text-text-1 vault-preview markdown"
                />
              )}

              {/* html: raw-source code editor (edit mode) + live iframe preview (preview mode) */}
              {fileType === 'html' && (mode === 'edit') && selected && (
                <textarea
                  data-testid="vault-code"
                  value={codeText}
                  onChange={(e) => { setCodeText(e.target.value); setDirty(true); }}
                  className="h-full w-full resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none"
                />
              )}
              {fileType === 'html' && mode === 'preview' && selected && (
                <div className="flex flex-col h-full">
                  {dirty && (
                    <div data-testid="vault-html-preview-stale" className="px-3 py-1 font-mono text-[10px] text-warn border-b border-border-1">
                      Preview shows the last saved version — Save to update.
                    </div>
                  )}
                  <iframe
                    data-testid="vault-html-iframe"
                    title={selected}
                    src={`/api/vault/${selected}?raw=1`}
                    className="w-full flex-1 bg-white"
                    style={{ border: '2px solid var(--border-2)' }}
                  />
                </div>
              )}

              {/* image: inline display via ?raw=1 */}
              {fileType === 'image' && selected && (
                <div className="h-full overflow-auto grid place-items-center bg-bg-0">
                  <img
                    data-testid="vault-image"
                    src={`/api/vault/${selected}?raw=1`}
                    alt={selected}
                    className="max-w-full max-h-full"
                  />
                </div>
              )}

              {/* text/code: editable monospace textarea */}
              {fileType === 'text' && selected && (
                <textarea
                  data-testid="vault-code"
                  value={codeText}
                  onChange={(e) => { setCodeText(e.target.value); setDirty(true); }}
                  className="h-full w-full resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none"
                />
              )}

              {/* binary: notice + download link */}
              {fileType === 'binary' && selected && (
                <div className="h-full grid place-items-center">
                  <div className="text-center font-mono">
                    <p className="text-text-2 text-sm mb-3">binary file</p>
                    <a
                      href={`/api/vault/${selected}?raw=1`}
                      download
                      className="px-3 py-1 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent hover:text-accent transition-colors"
                    >
                      ↓ download
                    </a>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// --- helpers ------------------------------------------------------------------

// Reassemble a markdown document from its frontmatter chips + edited body.
function reassemble(fm: Record<string, string>, body: string): string {
  if (!fm || Object.keys(fm).length === 0) return body;
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${/[:#]/.test(v) ? JSON.stringify(v) : v}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

// Markdown → HTML preview via the single shared sanitized renderer (markdown-it →
// DOMPurify), then re-tokenise `[[link]]` in the rendered text nodes into clickable
// buttons so backlinks stay live. We let Toast UI's WYSIWYG own editing.
function renderPreview(host: HTMLElement, md: string, onLink: (target: string) => void): void {
  const { body } = parseFrontmatter(md);
  host.innerHTML = renderMarkdown(body);          // sanitized
  // Re-tokenise [[links]] in the rendered text nodes into clickable buttons.
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (/\[\[[^\]]+\]\]/.test(n.nodeValue || '')) targets.push(n as Text);
  }
  for (const node of targets) {
    const text = node.nodeValue || '';
    const frag = document.createDocumentFragment();
    const re = /\[\[([^\]]+)\]\]/g; let last = 0; let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const a = document.createElement('button');
      a.textContent = `[[${m[1]}]]`;
      a.className = 'vault-preview-link';
      a.setAttribute('data-testid', 'vault-preview-link');
      a.onclick = () => onLink(m![1].trim());
      frag.appendChild(a);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode?.replaceChild(frag, node);
  }
}

// Resolve a preview `[[target]]` to a vault-rel path by scanning the sibling dir of
// the currently-open file (best-effort; falls back to a same-dir basename match).
function resolvePreviewLink(target: string, roots: VaultEntry[] | null, current: string | null): string | null {
  const t = target.replace(/\.md$/, '');
  if (target.includes('/')) return target.endsWith('.md') ? target : `${target}.md`;
  if (current) {
    const dir = current.split('/').slice(0, -1).join('/');
    return dir ? `${dir}/${t}.md` : `${t}.md`;
  }
  void roots;
  return `${t}.md`;
}
