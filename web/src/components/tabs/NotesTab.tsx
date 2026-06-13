// Per-session markdown scratchpad, saved to the session's vault dir as notes.md
// via the existing /api/vault/* routes. Autosave on blur + explicit Save.
import { useCallback, useEffect, useState } from 'react';
import type { SessionSummary } from '../../types';

// Flat vault: the session dir is sessions/<id>/ (scope is data, not path ancestors).
const notesPath = (s: SessionSummary) => `sessions/${s.id}/notes.md`;

export default function NotesTab({ session }: { session: SessionSummary }) {
  const path = notesPath(session);
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // `loading` is true while the initial fetch is in flight. The textarea is
  // disabled during this window so that Playwright's .fill() waits for the
  // load to complete before typing — preventing the fetch from clobbering the
  // typed text and resetting dirty=false (which kept Save permanently disabled).
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/vault/${path}`).then((r) => (r.ok ? r.json() : { content: '' }))
      .then((d) => { if (!cancelled) { setText(typeof d.content === 'string' ? d.content : ''); setDirty(false); setLoading(false); } })
      .catch(() => { if (!cancelled) { setText(''); setDirty(false); setLoading(false); } });
    return () => { cancelled = true; };
  }, [path]);

  const save = useCallback(async () => {
    setSaving(true);
    try {
      await fetch(`/api/vault/${path}`, { method: 'PUT',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text }) });
      setDirty(false);
    } finally { setSaving(false); }
  }, [path, text]);

  return (
    <div className="h-full flex flex-col" data-testid="notes-tab">
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-border-1 shrink-0">
        <span className="text-text-3 text-[10px] font-mono"># notes.md</span>
        <span className={'text-[10px] font-mono ' + (dirty ? 'text-warn' : 'text-ok')}>● {dirty ? 'unsaved' : 'saved'}</span>
        <button type="button" data-testid="notes-save" onClick={save} disabled={saving || !dirty}
          className="ml-auto px-2 py-0.5 rounded-sm border border-border-2 text-text-1 text-xs font-mono hover:border-accent disabled:opacity-50 transition-colors">
          {saving ? 'saving…' : 'Save'}
        </button>
      </div>
      <textarea
        data-testid="notes-textarea"
        value={text}
        disabled={loading}
        onChange={(e) => { setText(e.target.value); setDirty(true); }}
        onBlur={(e) => {
          // Skip autosave when blur is caused by clicking the Save button itself —
          // the button's onClick will save; firing both causes a double-PUT race.
          const target = e.relatedTarget as HTMLElement | null;
          if (target && target.dataset.testid === 'notes-save') return;
          if (dirty && !saving) save();
        }}
        placeholder="Notes for this session…"
        className="flex-1 min-h-0 resize-none bg-bg-0 text-text-1 font-mono text-xs p-3 outline-none"
      />
    </div>
  );
}
