// Import inbox (global, cross-project) — every raw ~/.claude conversation that isn't yet a Tower
// session, grouped by project as a collapsible accordion. Headers are cheap (GET /transcripts/
// groups, no first-prompt reads); a group's rows load lazily on expand (GET /transcripts?dir=).
// Selection is a Set that PERSISTS ACROSS GROUPS, so a single import can span projects — each row
// carries its project cwd, and the server derives the per-item pseg (POST /sessions/adopt-bulk).
import { useEffect, useState } from 'react';
import type { Feature, ImportRow, TranscriptGroup } from '../types';
import { useDialog } from '../hooks/useDialog';
import { adoptBulk, createFeature, listTranscriptGroups, listTranscriptsForDir } from '../lib/api';

interface Props {
  features: Feature[];
  onChanged: () => void; // refresh the app (sessions/features/tree) after an import
}

function relTime(ms: number): string {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  const m = s / 60; if (m < 60) return `${Math.floor(m)}m ago`;
  const h = m / 60; if (h < 24) return `${Math.floor(h)}h ago`;
  const d = h / 24; if (d < 7) return `${Math.floor(d)}d ago`;
  return new Date(ms).toLocaleDateString();
}

export default function ImportPage({ features, onChanged }: Props) {
  const dialog = useDialog();
  const [groups, setGroups] = useState<TranscriptGroup[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [rowsByDir, setRowsByDir] = useState<Record<string, ImportRow[] | 'loading'>>({});
  // selected: transcriptId -> its project cwd (so a cross-group import carries each item's cwd).
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadGroups() {
    setError(null);
    try { setGroups(await listTranscriptGroups()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setGroups([]); }
  }
  useEffect(() => { loadGroups(); }, []);

  async function ensureRows(dir: string): Promise<ImportRow[]> {
    const cached = rowsByDir[dir];
    if (cached && cached !== 'loading') return cached;
    setRowsByDir((m) => ({ ...m, [dir]: 'loading' }));
    let rows: ImportRow[] = [];
    try { rows = await listTranscriptsForDir(dir); } catch { rows = []; }
    setRowsByDir((m) => ({ ...m, [dir]: rows }));
    return rows;
  }

  function toggleGroup(dir: string) {
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(dir)) next.delete(dir);
      else { next.add(dir); ensureRows(dir); }
      return next;
    });
  }

  function toggleRow(transcriptId: string, cwd: string) {
    setSelected((cur) => {
      const next = new Map(cur);
      if (next.has(transcriptId)) next.delete(transcriptId);
      else next.set(transcriptId, cwd);
      return next;
    });
  }

  // Group select-all: ensure rows are loaded, then select or clear them all at once.
  async function toggleGroupAll(g: TranscriptGroup) {
    const rows = await ensureRows(g.dir);
    setSelected((cur) => {
      const next = new Map(cur);
      const allSelected = rows.length > 0 && rows.every((r) => next.has(r.transcriptId));
      for (const r of rows) {
        if (allSelected) next.delete(r.transcriptId);
        else next.set(r.transcriptId, g.projectPath);
      }
      return next;
    });
    if (!expanded.has(g.dir)) setExpanded((cur) => new Set(cur).add(g.dir));
  }

  async function pickFeatureFid(title: string): Promise<string | null> {
    const picked = await dialog.pick({
      title,
      // Active features only — archived ones live on the Archived view (matches Rail.tsx).
      options: features.filter((f) => !f.archived).map((f) => ({ value: f.id, label: f.name })),
      allowCreate: true,
    });
    if (picked === null) return null;
    if (!picked) return 'untracked';
    if (features.some((f) => f.id === picked)) return picked;
    const r = await createFeature(picked); // typed a new name → create it
    return r.fid ?? 'untracked';
  }

  async function doImport() {
    if (selected.size === 0) return;
    const fid = await pickFeatureFid(`Import ${selected.size} conversation${selected.size > 1 ? 's' : ''} into which feature?`);
    if (fid === null) return;
    const items = [...selected.entries()].map(([transcriptId, cwd]) => ({ transcriptId, cwd }));
    setImporting(true);
    try {
      await adoptBulk({ feature: fid, items });
      setSelected(new Map());
      setRowsByDir({});       // imported rows are now filtered out server-side; drop the row cache
      await loadGroups();     // emptied groups disappear (unimported === 0)
      onChanged();
    } catch (e) {
      await dialog.alert(`Import failed: ${e instanceof Error ? e.message : String(e)}`, { title: 'Import' });
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="h-full w-full flex flex-col bg-bg-0 font-mono" data-testid="import-page">
      {/* header */}
      <div className="px-4 py-3 border-b border-border-1 flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-text-1 text-sm">Import sessions</div>
          <div className="text-text-3 text-[11px]">Raw Claude conversations not yet in the Tower, across every project.</div>
        </div>
        <button
          type="button"
          onClick={loadGroups}
          className="px-2 py-1 rounded-sm border border-border-2 text-text-2 text-[11px] hover:border-accent hover:text-text-1 transition-colors"
        >
          refresh
        </button>
      </div>

      {/* body */}
      <div className="flex-1 min-h-0 overflow-y-auto" data-testid="import-groups">
        {groups === null && <div className="px-4 py-3 text-text-3 text-xs italic">scanning…</div>}
        {error && <div className="px-4 py-3 text-status-error text-xs">{error}</div>}
        {groups !== null && groups.length === 0 && !error && (
          <div className="h-full grid place-items-center text-text-3 text-sm italic px-6 text-center">
            Nothing to import — every conversation is already in the Tower.
          </div>
        )}
        {groups?.map((g) => {
          const isOpen = expanded.has(g.dir);
          const rows = rowsByDir[g.dir];
          const selCount = rows && rows !== 'loading' ? rows.filter((r) => selected.has(r.transcriptId)).length : 0;
          const allSel = rows && rows !== 'loading' && rows.length > 0 && selCount === rows.length;
          return (
            <div key={g.dir} className="border-b border-border-1" data-testid="import-group">
              {/* group header */}
              <div className="px-3 py-2 flex items-center gap-2 hover:bg-bg-1/50">
                <input
                  type="checkbox"
                  aria-label={`Select all in ${g.projectName}`}
                  className="accent-accent cursor-pointer"
                  checked={!!allSel}
                  ref={(el) => { if (el) el.indeterminate = selCount > 0 && !allSel; }}
                  onChange={() => toggleGroupAll(g)}
                />
                <button type="button" onClick={() => toggleGroup(g.dir)} className="flex-1 min-w-0 flex items-center gap-2 text-left">
                  <span className="text-text-3 text-[10px] w-3">{isOpen ? '▾' : '▸'}</span>
                  <span className="text-text-1 text-xs truncate" title={g.projectPath}>{g.projectName}</span>
                  <span className="text-text-3 text-[11px] ml-auto whitespace-nowrap">{g.unimported} to import · {relTime(g.latestMtime)}</span>
                </button>
              </div>
              {/* rows (lazy) */}
              {isOpen && (
                <div className="pb-1" data-testid="import-rows">
                  {rows === 'loading' || rows === undefined ? (
                    <div className="px-9 py-2 text-text-3 text-[11px] italic">loading…</div>
                  ) : rows.length === 0 ? (
                    <div className="px-9 py-2 text-text-3 text-[11px] italic">no conversations</div>
                  ) : (
                    rows.map((row) => (
                      <label key={row.transcriptId} className="px-3 py-1.5 flex items-center gap-2 cursor-pointer hover:bg-bg-1/40">
                        <input
                          type="checkbox"
                          className="accent-accent cursor-pointer"
                          checked={selected.has(row.transcriptId)}
                          onChange={() => toggleRow(row.transcriptId, g.projectPath)}
                        />
                        <span className="text-text-3 text-[10px] w-16 shrink-0 whitespace-nowrap">{relTime(row.mtime)}</span>
                        <span className="text-text-2 text-xs truncate">{row.firstPrompt || <span className="italic text-text-3">(no prompt)</span>}</span>
                      </label>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* sticky action bar */}
      {selected.size > 0 && (
        <div className="px-4 py-3 border-t border-border-1 bg-bg-1 flex items-center gap-3" data-testid="import-bar">
          <span className="text-text-2 text-xs flex-1">{selected.size} selected</span>
          <button
            type="button"
            onClick={() => setSelected(new Map())}
            className="px-3 py-1.5 rounded-sm border border-border-2 text-text-3 text-xs hover:text-text-1 transition-colors"
          >
            clear
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={doImport}
            data-testid="import-confirm"
            className="px-3 py-1.5 rounded-sm bg-accent text-bg-0 text-xs hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            {importing ? 'importing…' : `Import ${selected.size} → feature`}
          </button>
        </div>
      )}
    </div>
  );
}
