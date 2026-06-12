// Per-session working-directory browser (read-only). Lists session.cwd via the
// /api/sessions/:id/files route; clicking a file shows it in a monospace viewer.
import { useCallback, useEffect, useState } from 'react';
import type { SessionSummary } from '../../types';

interface Entry { name: string; type: 'file' | 'dir' }

function Node({ sessionId, name, rel, type, depth, onOpen, selected }: {
  sessionId: string; name: string; rel: string; type: 'file' | 'dir'; depth: number;
  onOpen: (rel: string) => void; selected: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<Entry[] | null>(null);
  useEffect(() => {
    if (type === 'dir' && open && children == null) {
      fetch(`/api/sessions/${sessionId}/files?path=${encodeURIComponent(rel)}`)
        .then((r) => r.json()).then((d) => setChildren(d.entries || [])).catch(() => setChildren([]));
    }
  }, [type, open, children, rel, sessionId]);
  return (
    <div>
      <button type="button" data-testid={`files-node-${rel}`}
        onClick={() => (type === 'dir' ? setOpen((v) => !v) : onOpen(rel))}
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        className={'w-full flex items-center gap-1.5 px-1.5 py-0.5 text-left font-mono text-xs rounded-sm transition-colors ' +
          (selected === rel ? 'bg-bg-2 text-text-1 border border-accent' : 'text-text-2 hover:text-text-1 hover:bg-bg-2/50 border border-transparent')}>
        <span className="w-3 shrink-0 text-text-3">{type === 'dir' ? (open ? '▾' : '▸') : '·'}</span>
        <span className="truncate">{name}</span>
      </button>
      {type === 'dir' && open && children?.map((c) => (
        <Node key={c.name} sessionId={sessionId} name={c.name} rel={`${rel}/${c.name}`}
          type={c.type} depth={depth + 1} onOpen={onOpen} selected={selected} />
      ))}
    </div>
  );
}

export default function FilesTab({ session }: { session: SessionSummary }) {
  const [roots, setRoots] = useState<Entry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    setRoots(null); setSelected(null); setBody('');
    fetch(`/api/sessions/${session.id}/files?path=`).then((r) => r.json())
      .then((d) => setRoots(d.entries || [])).catch(() => setRoots([]));
  }, [session.id]);

  const open = useCallback((rel: string) => {
    setSelected(rel);
    fetch(`/api/sessions/${session.id}/file?path=${encodeURIComponent(rel)}`).then((r) => r.json())
      .then((d) => { setBody(d.content || ''); setTruncated(!!d.truncated); }).catch(() => setBody(''));
  }, [session.id]);

  return (
    <div className="h-full flex flex-col" data-testid="files-tab">
      <div className="px-3 py-1.5 border-b border-border-1 text-text-3 text-[10px] font-mono shrink-0"># {session.cwd}</div>
      <div className="flex-1 min-h-0 flex">
        <div className="w-1/2 min-w-0 overflow-auto border-r border-border-1 py-1 px-1" data-testid="files-tree">
          {roots == null && <div className="px-2 py-1 text-text-3 text-xs">loading…</div>}
          {roots?.map((e) => (
            <Node key={e.name} sessionId={session.id} name={e.name} rel={e.name}
              type={e.type} depth={0} onOpen={open} selected={selected} />
          ))}
        </div>
        <div className="w-1/2 min-w-0 overflow-auto" data-testid="files-viewer">
          {selected
            ? <pre className="text-text-1 font-mono text-[11px] p-2 whitespace-pre-wrap break-all">{body}{truncated && '\n…[truncated]'}</pre>
            : <div className="h-full grid place-items-center text-text-3 text-xs font-mono">select a file</div>}
        </div>
      </div>
    </div>
  );
}
