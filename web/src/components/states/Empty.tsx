// Empty state: a comment-style label, a muted hint, and an optional bordered
// action button (no filled buttons — accent border on hover).
interface EmptyProps {
  label?: string;
  hint?: string;
  actionLabel?: string;
  onAction?: () => void;
}

export default function Empty({ label = '# empty', hint, actionLabel, onAction }: EmptyProps) {
  return (
    <div className="h-full w-full flex flex-col items-center justify-center gap-gap font-mono text-center px-6">
      <div className="text-text-3 text-sm">{label}</div>
      {hint && <div className="text-text-2 text-xs max-w-sm leading-relaxed">{hint}</div>}
      {actionLabel && (
        <button
          type="button"
          onClick={onAction}
          className="mt-2 px-3 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent transition-colors"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
