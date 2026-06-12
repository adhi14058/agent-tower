// The Diff tab (Plan 5). Per-session `git` status/diff with per-file stage/unstage
// and a commit box → GET /api/sessions/:id/diff, POST .../stage, POST .../commit.
// A non-repo session degrades to a clean "not a git repo" state.
//
// Phosphor discipline: mono everywhere, no filled buttons (1px border + accent on
// hover), comment-style `# labels` in --text-3, +/- hunk lines colored --ok/--err.
// Paths are vault/LLM-adjacent text rendered as React text nodes (escaped) — never
// dangerouslySetInnerHTML.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DiffFile, DiffResponse, SessionSummary } from '../../types';
import { commit as apiCommit, getDiff, stagePath } from '../../lib/insightsApi';
import Loading from '../states/Loading';
import ErrorState from '../states/Error';

// Render a unified-diff blob with +/- lines colored. The text is plain string data
// (git output) placed in React text nodes, so it is escaped by construction.
function DiffBody({ text }: { text: string }) {
  if (!text || !text.trim()) {
    return <p className="px-3 py-2 text-text-3 italic text-xs">— no textual diff —</p>;
  }
  const lines = text.split('\n');
  return (
    <pre
      data-testid="diff-body"
      className="text-[11px] leading-relaxed overflow-x-auto whitespace-pre px-3 py-2 m-0"
    >
      {lines.map((line, i) => {
        let tone = 'text-text-2';
        if (line.startsWith('+') && !line.startsWith('+++')) tone = 'text-ok';
        else if (line.startsWith('-') && !line.startsWith('---')) tone = 'text-err';
        else if (line.startsWith('@@')) tone = 'text-accent';
        else if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---')) tone = 'text-text-3';
        return <div key={i} className={tone}>{line === '' ? ' ' : line}</div>;
      })}
    </pre>
  );
}

function FileRow({
  file, busy, onToggle,
}: { file: DiffFile; busy: boolean; onToggle: (f: DiffFile) => void }) {
  const tone = file.untracked ? 'text-warn' : file.staged ? 'text-ok' : 'text-text-2';
  const flag = file.untracked ? '?' : file.staged ? '✓' : '●';
  const action = file.staged ? 'unstage' : 'stage';
  return (
    <div
      data-testid={`diff-file-${file.path}`}
      data-staged={file.staged ? 'true' : 'false'}
      data-untracked={file.untracked ? 'true' : 'false'}
      className="flex items-center gap-2 px-2 py-1 font-mono text-xs border-b border-border-1 last:border-b-0 min-w-0"
    >
      <span className={`${tone} w-3 shrink-0 text-center`} aria-hidden>{flag}</span>
      <span className="flex-1 min-w-0 truncate text-text-1" title={file.path}>{file.path}</span>
      <button
        type="button"
        disabled={busy}
        onClick={() => onToggle(file)}
        data-testid={`diff-toggle-${file.path}`}
        className="shrink-0 px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors disabled:opacity-50"
      >
        {action}
      </button>
    </div>
  );
}

function Group({
  label, files, busy, onToggle,
}: { label: string; files: DiffFile[]; busy: boolean; onToggle: (f: DiffFile) => void }) {
  return (
    <section className="mb-1" data-testid={`diff-group-${label}`}>
      <div className="px-2 py-1 font-mono text-[11px] text-text-3 flex items-baseline justify-between select-none">
        <span># {label}</span>
        <span aria-hidden>{files.length}</span>
      </div>
      {files.length === 0
        ? <div className="px-2 py-1 font-mono text-[11px] text-text-3 italic">— none</div>
        : files.map((f) => <FileRow key={f.path} file={f} busy={busy} onToggle={onToggle} />)}
    </section>
  );
}

export default function DiffTab({ session }: { session: SessionSummary }) {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const sessionId = session.id;

  const refetch = useCallback(async () => {
    setError(null);
    try {
      const d = await getDiff(sessionId);
      setDiff(d);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  // Refetch whenever the active session changes.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setDiff(null);
    setToast(null);
    (async () => { if (!cancelled) await refetch(); })();
    return () => { cancelled = true; };
  }, [refetch]);

  const onToggle = useCallback(async (f: DiffFile) => {
    setBusy(true);
    try {
      await stagePath(sessionId, f.path, f.staged); // staged → unstage; else stage
      await refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [sessionId, refetch]);

  const files = useMemo(() => diff?.files ?? [], [diff]);
  const stagedFiles = useMemo(() => files.filter((f) => f.staged), [files]);
  const unstagedFiles = useMemo(() => files.filter((f) => !f.staged && !f.untracked), [files]);
  const untrackedFiles = useMemo(() => files.filter((f) => f.untracked), [files]);
  const hasStaged = stagedFiles.length > 0;
  const canCommit = hasStaged && message.trim().length > 0 && !busy;

  const onCommit = useCallback(async () => {
    if (!canCommit) return;
    setBusy(true);
    try {
      const r = await apiCommit(sessionId, message.trim());
      if (r && r.ok) {
        setToast(`committed ${r.shortSha || (r.sha ? r.sha.slice(0, 7) : '')}`.trim());
        setMessage('');
        await refetch();
      } else {
        setError((r && r.error) || 'commit failed');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [canCommit, sessionId, message, refetch]);

  if (loading) return <Loading label="# loading diff" />;
  if (error && !diff) {
    return <ErrorState label="# diff error" message={error} onRetry={() => { setLoading(true); refetch(); }} />;
  }
  if (diff && diff.isRepo === false) {
    return (
      <div
        data-testid="diff-not-repo"
        className="h-full w-full flex flex-col items-center justify-center gap-gap font-mono text-center px-6"
      >
        <div className="text-text-3 text-sm"># not a git repo</div>
        <div className="text-text-2 text-xs max-w-sm leading-relaxed">
          This session's working directory isn&apos;t a git repository — nothing to diff.
        </div>
      </div>
    );
  }

  return (
    <div data-testid="diff-tab" className="h-full flex flex-col min-h-0 font-mono">
      <div className="px-2 py-1.5 border-b border-border-1 flex items-center gap-2 text-xs shrink-0">
        <span className="text-text-3"># diff</span>
        {diff?.branch && (
          <span className="text-text-2 truncate" title={diff.branch}>⎇ {diff.branch}</span>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => { setLoading(true); refetch(); }}
          disabled={busy}
          className="px-1.5 py-0.5 rounded-sm border border-border-2 text-text-2 hover:border-accent hover:text-text-1 transition-colors disabled:opacity-50"
        >
          ↻
        </button>
      </div>

      <div className="overflow-y-auto min-h-0 shrink-0 max-h-[40%] border-b border-border-1">
        <Group label="staged" files={stagedFiles} busy={busy} onToggle={onToggle} />
        <Group label="unstaged" files={unstagedFiles} busy={busy} onToggle={onToggle} />
        <Group label="untracked" files={untrackedFiles} busy={busy} onToggle={onToggle} />
        {files.length === 0 && (
          <p data-testid="diff-clean" className="px-3 py-3 text-text-3 italic text-xs"># clean — nothing changed</p>
        )}
      </div>

      {/* Unified-diff viewer: staged then unstaged. */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {diff?.staged?.text?.trim() && (
          <div className="border-b border-border-1">
            <p className="px-2 py-1 text-[11px] text-text-3 select-none"># staged diff</p>
            <DiffBody text={diff.staged.text} />
          </div>
        )}
        {diff?.unstaged?.text?.trim() && (
          <div>
            <p className="px-2 py-1 text-[11px] text-text-3 select-none"># unstaged diff</p>
            <DiffBody text={diff.unstaged.text} />
          </div>
        )}
      </div>

      {/* Commit box. */}
      <div className="shrink-0 border-t border-border-1 p-2 flex flex-col gap-1.5">
        {toast && (
          <p data-testid="diff-toast" className="text-[11px] text-ok">✓ {toast}</p>
        )}
        {error && diff && (
          <p data-testid="diff-inline-error" className="text-[11px] text-err break-words">{error}</p>
        )}
        <textarea
          data-testid="diff-message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="commit message…"
          rows={2}
          className="w-full resize-none bg-bg-0 border border-border-1 rounded-sm px-2 py-1 text-xs text-text-1 placeholder:text-text-3 focus:outline-none focus:border-border-2"
        />
        <button
          type="button"
          data-testid="diff-commit"
          onClick={onCommit}
          disabled={!canCommit}
          className="self-end px-3 py-1 rounded-sm border border-border-2 text-text-1 text-xs hover:border-accent hover:text-accent transition-colors disabled:opacity-40 disabled:hover:border-border-2 disabled:hover:text-text-1"
        >
          commit{hasStaged ? ` ${stagedFiles.length}` : ''} ↵
        </button>
      </div>
    </div>
  );
}
