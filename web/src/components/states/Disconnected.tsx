import { useTowerSocket } from '../../hooks/useTowerSocket';

// The reconnecting pill, driven by the socket's connection status. Renders only
// while reconnecting; the live Terminal instances keep their scrollback, and on
// re-open the socket emits `resume` (no buffer replay) to resume live output.
// A small overlay so it doesn't shove the terminal layout.
export default function Disconnected() {
  const { status } = useTowerSocket();
  if (status === 'live') return null;
  const reconnecting = status === 'reconnecting';
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="disconnected"
      className="absolute top-2 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2 px-3 py-1 rounded-sm border border-warn bg-bg-1 font-mono text-xs text-warn"
    >
      <span className="inline-block w-1.5 h-1.5 rounded-full bg-warn animate-pulse" aria-hidden />
      {reconnecting ? '# disconnected — reconnecting…' : '# connecting…'}
    </div>
  );
}
