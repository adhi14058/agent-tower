// One xterm.js Terminal per session, mounted for the life of the page. This is a
// line-for-line React port of the MVP public/app.js terminal contract:
//   - attach ONCE on mount; the server replays the buffer once, then streams.
//   - Shift+Enter -> send '\x1b\r' with preventDefault (Claude reads plain '\r'
//     as submit and ESC+CR as a literal newline; preventDefault stops xterm's
//     hidden textarea from ALSO emitting a submitting '\r'). app.js:75-82.
//   - onData -> {type:'input', sessionId, data}.
//   - resize-nudge: on activation and on window.resize,
//     requestAnimationFrame(() => { fit.fit(); focus(); send resize }). app.js:97-101,225-230.
//   - inactive terminals are hidden via VISIBILITY (the .term-hidden class), never
//     display:none, so layout size is retained and fit() stays correct.
import { useEffect, useRef } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { useTowerSocket } from '../hooks/useTowerSocket';
import type { SessionSummary } from '../types';

// §4e — a localhost URL printed in the terminal. Matches localhost / 127.0.0.1 / 0.0.0.0
// with a port; the capture group is the port. External URLs don't match → opened normally.
const LOCAL_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{1,5})\b/i;

interface TerminalProps {
  session: SessionSummary;
  active: boolean;
  // §7d view-only ops watch: disable stdin and skip ALL input wiring (onData,
  // Shift+Enter→input, paste→input, right-click paste). Output, attach, and resize
  // still work, so you observe an ops PTY without being able to drive it — the
  // server is then the only thing that can submit (which is why the §7d submit fix
  // matters). Copy-selection is kept (it sends no input frame).
  readOnly?: boolean;
  // §4e — a localhost link was clicked in the terminal; open the Live preview pane for that
  // port (through the proxy). External links open normally (handled inside). Output-only, so
  // this is unaffected by readOnly.
  onLocalLink?: (port: number) => void;
}

export default function Terminal({ session, active, readOnly = false, onLocalLink }: TerminalProps) {
  const sessionId = session.id;
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Xterm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const { send, attach, onMessage } = useTowerSocket();

  // Re-fit the visible terminal and tell the PTY the real size, then focus. Mirror
  // of app.js activate()'s requestAnimationFrame block (97-101). Kept in a ref so
  // both effects (mount + activation) call the same instance.
  // Keep the latest onLocalLink in a ref so the mount effect (keyed on sessionId/readOnly)
  // always calls the current handler without re-mounting the xterm (which would re-attach).
  const onLocalLinkRef = useRef<((port: number) => void) | undefined>(onLocalLink);
  onLocalLinkRef.current = onLocalLink;

  const nudgeRef = useRef<() => void>(() => {});
  nudgeRef.current = () => {
    requestAnimationFrame(() => {
      const term = termRef.current;
      const fit = fitRef.current;
      if (!term || !fit) return;
      try { fit.fit(); } catch { /* ignore */ }
      term.focus();
      send({ type: 'resize', sessionId, cols: term.cols, rows: term.rows });
    });
  };

  // Mount: create the xterm, wire input/keys, attach once, subscribe to output.
  useEffect(() => {
    const term = new Xterm({
      cursorBlink: true,
      // Mono everywhere — JetBrains Mono with a ui-monospace fallback so headless
      // browsers (no JBM) still render a real monospace grid.
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      fontSize: 13.5, // Slate: terminal ~13.5px
      // §6b — Aurora Solid terminal well (always SOLID, never glass). xterm renders to
      // canvas and can't read CSS vars, so these mirror the token values literally; the
      // terminal is theme-invariant by design (a deep dark well legible in any theme).
      theme: {
        background: '#070b16', // --bg-terminal (Aurora dense well)
        foreground: '#c9d4e6', // terminal text (the ref's terminal fg)
        cursor: '#8a9bff',     // --accent
        selectionBackground: '#2a3056', // --border-1
      },
      scrollback: 10000,
    });
    // §7d view-only: block xterm's own stdin so keystrokes never reach the PTY.
    if (readOnly) term.options.disableStdin = true;
    const fit = new FitAddon();
    term.loadAddon(fit);
    // §4e — clickable terminal URLs. A localhost/127.0.0.1/0.0.0.0 link opens the Live preview
    // pane (through the proxy) via onLocalLink; every other URL opens normally in a new tab.
    // Output-only, so this is safe in readOnly (ops-watch) terminals too.
    term.loadAddon(new WebLinksAddon((event: MouseEvent, uri: string) => {
      const m = LOCAL_URL_RE.exec(uri);
      if (m && onLocalLinkRef.current) { event.preventDefault(); onLocalLinkRef.current(Number(m[1])); return; }
      window.open(uri, '_blank', 'noopener,noreferrer');
    }));
    term.open(hostRef.current!);
    try { fit.fit(); } catch { /* host not laid out yet */ }

    // Shift+Enter -> literal newline. Tagged per session. (app.js:75-82 verbatim.)
    // Ctrl/Cmd+Shift+C -> copy selection; Ctrl/Cmd+C with selection -> copy+clear;
    // Ctrl/Cmd+C without selection -> pass through (SIGINT \x03).
    // Ctrl/Cmd+Shift+V -> paste from clipboard.
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;

      // Shift+Enter: literal newline for Claude (ESC+CR). §7d: skip in readOnly —
      // an ops watch terminal must never emit an `input` frame.
      if (!readOnly && ev.key === 'Enter' && ev.shiftKey) {
        ev.preventDefault();
        send({ type: 'input', sessionId, data: '\x1b\r' });
        return false;
      }

      const mod = ev.ctrlKey || ev.metaKey;
      const key = ev.key.toLowerCase();

      // Ctrl/Cmd+Shift+C or Ctrl/Cmd+C with selection -> copy.
      if (mod && key === 'c' && (ev.shiftKey || term.getSelection())) {
        const sel = term.getSelection();
        if (sel) {
          navigator.clipboard?.writeText(sel).catch(() => {});
          if (!ev.shiftKey) term.clearSelection(); // Ctrl+C with sel: clear after copy
        }
        ev.preventDefault();
        return false;
      }

      // Ctrl/Cmd+Shift+V -> paste from clipboard. §7d: skip in readOnly (sends input).
      if (!readOnly && mod && ev.shiftKey && key === 'v') {
        navigator.clipboard?.readText().then((text) => {
          if (text) send({ type: 'input', sessionId, data: text });
        }).catch(() => {});
        ev.preventDefault();
        return false;
      }

      return true;
    });
    // §7d: in readOnly, never wire onData → `input`. (disableStdin already blocks
    // xterm's own echo path; skipping this is what guarantees zero `input` frames.)
    if (!readOnly) term.onData((data: string) => send({ type: 'input', sessionId, data }));

    termRef.current = term;
    fitRef.current = fit;

    // Output stream for THIS session (the single socket multiplexes all sessions).
    const off = onMessage('output', (msg) => {
      if (msg.sessionId === sessionId) term.write(msg.data);
    });

    // Attach once per session per page-load. Idempotent in the socket singleton.
    attach(sessionId);

    // §5f-i — ResizeObserver on the terminal host: re-fit + resize-nudge on ANY size change
    // of the active terminal, so collapsing the right panel / pinning the corner lock (which
    // resize the host WITHOUT dispatching a window resize) reflow the terminal automatically.
    // rAF-debounced (the observer can fire many times mid-drag), and gated on `active` so the
    // many hidden terminals — which keep their layout size (visibility, not display:none) —
    // don't each schedule a nudge on every layout pass. Kills the "forgot to nudge" class.
    let roFrame = 0;
    const ro = new ResizeObserver(() => {
      if (!hostRef.current || hostRef.current.dataset.active !== 'true') return;
      if (roFrame) cancelAnimationFrame(roFrame);
      roFrame = requestAnimationFrame(() => { roFrame = 0; nudgeRef.current(); });
    });
    ro.observe(hostRef.current!);

    // Window resize -> re-fit + resize-nudge while this terminal is the active one
    // (belt-and-suspenders alongside the ResizeObserver; e.g. a viewport/zoom change that
    // doesn't alter the host's own box still reflows).
    const onWinResize = () => {
      if (hostRef.current && hostRef.current.dataset.active === 'true') nudgeRef.current();
    };
    window.addEventListener('resize', onWinResize);

    // Right-click on the terminal -> paste from clipboard (no OS context menu).
    // §7d: skip entirely in readOnly — right-click paste also emits an `input` frame.
    const host = hostRef.current!;
    const onContextMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      navigator.clipboard?.readText().then((text) => {
        if (text) send({ type: 'input', sessionId, data: text });
      }).catch(() => {});
    };
    if (!readOnly) host.addEventListener('contextmenu', onContextMenu);

    return () => {
      off();
      ro.disconnect();
      if (roFrame) cancelAnimationFrame(roFrame);
      window.removeEventListener('resize', onWinResize);
      if (!readOnly) host.removeEventListener('contextmenu', onContextMenu);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, readOnly]);

  // Activation is a pure show/hide toggle — NEVER a re-attach (that would
  // double-replay scrollback). On becoming active, run the resize-nudge.
  useEffect(() => {
    if (hostRef.current) hostRef.current.dataset.active = active ? 'true' : 'false';
    if (active) nudgeRef.current();
  }, [active]);

  return (
    <div
      ref={hostRef}
      data-session-id={sessionId}
      data-testid={`terminal-${sessionId}`}
      className={`absolute inset-0 p-1.5 ${active ? '' : 'term-hidden'}`}
    />
  );
}
