// Server-side folder chooser (spec §6) — "Link a project". Browses the machine's filesystem via
// GET /api/fs/list (the browser can't hand the local server a real path), and links the chosen
// folder as a Project via POST /api/projects (trackProject). Click a folder to drill in; the
// breadcrumb / ↑ up / ⌂ home navigate; "Link this folder" registers the current directory. Git
// repos are flagged. Fallbacks: paste an absolute path, and show hidden dotfolders.
import { useCallback, useEffect, useState } from 'react';
import Modal from './Modal';

interface FsEntry { name: string; path: string; isGit: boolean }
interface FsList { path: string; parent: string | null; home: string; entries: FsEntry[] }
interface LinkedProject { name: string; path: string; isGit?: boolean; pseg?: string }

export default function FolderChooser({
  onClose, onLinked,
}: {
  onClose: () => void;
  onLinked: (project: LinkedProject) => void;
}) {
  const [data, setData] = useState<FsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [hidden, setHidden] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [linking, setLinking] = useState(false);

  // `path === null` means "home" (the server resolves the default). Navigating sets a concrete path.
  const [path, setPath] = useState<string | null>(null);

  const load = useCallback((p: string | null, showHidden: boolean) => {
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams();
    if (p) qs.set('path', p);
    if (showHidden) qs.set('hidden', '1');
    fetch(`/api/fs/list?${qs.toString()}`)
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `${r.status}`); return r.json() as Promise<FsList>; })
      .then((d) => { setData(d); setLoading(false); })
      .catch((e) => { setError(e instanceof Error ? e.message : String(e)); setLoading(false); });
  }, []);

  useEffect(() => { load(path, hidden); }, [load, path, hidden]);

  const cur = data?.path ?? '';
  // Breadcrumb segments from the absolute current path (POSIX-ish; the server returns absolute).
  const segments = cur.split('/').filter(Boolean);
  const segPath = (i: number) => '/' + segments.slice(0, i + 1).join('/');

  const link = useCallback(async () => {
    if (!cur) return;
    setLinking(true);
    setError(null);
    try {
      const r = await fetch('/api/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: cur }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { setError(body.error || `link failed (${r.status})`); setLinking(false); return; }
      onLinked(body as LinkedProject);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLinking(false);
    }
  }, [cur, onLinked, onClose]);

  return (
    <Modal title="Link a project — choose a folder" onCancel={onClose} testid="folder-chooser" wide>
      <div className="w-[520px] max-w-[92vw] flex flex-col" data-testid="folder-chooser-body">
        {/* breadcrumb */}
        <div className="flex items-center gap-1 flex-wrap px-3 py-2 border-b border-border-1 text-[11px] text-text-2" data-testid="fc-crumbs">
          <button type="button" className="px-1.5 rounded-sm hover:bg-bg-2 hover:text-text-1" onClick={() => setPath(data?.home ?? null)} title="Home">~</button>
          {segments.map((seg, i) => (
            <span key={i} className="flex items-center gap-1">
              <span className="text-text-3">/</span>
              <button
                type="button"
                className={'px-1 rounded-sm hover:bg-bg-2 ' + (i === segments.length - 1 ? 'text-accent' : 'hover:text-text-1')}
                onClick={() => setPath(segPath(i))}
              >{seg}</button>
            </span>
          ))}
        </div>

        {/* toolbar */}
        <div className="flex items-center gap-3 px-3 py-1.5 border-b border-border-1 text-[10px] text-text-3">
          <button type="button" data-testid="fc-up" disabled={!data?.parent} onClick={() => data?.parent && setPath(data.parent)} className="hover:text-text-1 disabled:opacity-40">↑ up</button>
          <button type="button" data-testid="fc-home" onClick={() => setPath(data?.home ?? null)} className="hover:text-text-1">⌂ home</button>
          <span className="flex-1" />
          <label className="flex items-center gap-1 cursor-pointer hover:text-text-1">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} data-testid="fc-hidden" /> show hidden
          </label>
          <button type="button" onClick={() => { setTyping((v) => !v); setTyped(cur); }} className="hover:text-text-1" data-testid="fc-typetoggle">⌨ type path</button>
        </div>

        {typing && (
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border-1">
            <input
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { setPath(typed.trim() || null); setTyping(false); } }}
              placeholder="/absolute/path or ~/folder"
              data-testid="fc-typed"
              className="flex-1 min-w-0 bg-bg-0 border border-border-2 rounded-sm px-2 py-1 text-[11px] text-text-1 font-mono outline-none focus:border-accent"
            />
            <button type="button" onClick={() => { setPath(typed.trim() || null); setTyping(false); }} className="text-[11px] text-accent border border-border-2 rounded-sm px-2 py-1 hover:border-accent">go</button>
          </div>
        )}

        {/* folder list */}
        <div className="max-h-[300px] overflow-auto p-1.5" data-testid="fc-list">
          {loading && <div className="px-2 py-3 text-text-3 text-[11px] font-mono">loading…</div>}
          {error && !loading && <div className="px-2 py-3 text-err text-[11px] font-mono" data-testid="fc-error">{error}</div>}
          {!loading && !error && data && (
            <>
              {data.parent && (
                <button type="button" onClick={() => setPath(data.parent)} className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-bg-2 text-[12px] text-text-3 font-mono">
                  <span>↩</span><span>..</span>
                </button>
              )}
              {data.entries.length === 0 && <div className="px-2.5 py-2 text-text-3 text-[11px] italic font-mono"># no sub-folders</div>}
              {data.entries.map((e) => (
                <button
                  key={e.path}
                  type="button"
                  data-testid={`fc-row-${e.name}`}
                  onClick={() => setPath(e.path)}
                  title={`Open ${e.path}`}
                  className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-bg-2 text-[12px] text-text-1 font-mono"
                >
                  <span className="text-accent">📁</span>
                  <span className="flex-1 text-left truncate">{e.name}</span>
                  {e.isGit && <span className="text-[9px] text-ok border border-ok/40 rounded-pill px-1.5">git</span>}
                  <span className="text-text-3 text-[11px]">›</span>
                </button>
              ))}
            </>
          )}
        </div>

        {/* selected-path + actions */}
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-t border-border-1 bg-bg-2/40">
          <span className="flex-1 min-w-0 text-[11px] text-text-2 font-mono bg-bg-0 border border-border-2 rounded-sm px-2 py-1 truncate" title={cur} data-testid="fc-selected">{cur || '…'}</span>
          <button type="button" onClick={onClose} className="text-[12px] text-text-2 border border-border-2 rounded-sm px-3 py-1 hover:text-text-1">Cancel</button>
          <button
            type="button"
            data-testid="fc-link"
            disabled={!cur || linking}
            onClick={link}
            className="text-[12px] text-bg-0 rounded-sm px-3 py-1 font-semibold disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg,var(--accent),#5ad6ff)' }}
          >{linking ? 'linking…' : 'Link this folder'}</button>
        </div>
      </div>
    </Modal>
  );
}
