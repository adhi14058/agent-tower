// Error state: comment-style label in --err, the message, optional retry.
interface ErrorProps {
  label?: string;
  message?: string;
  onRetry?: () => void;
}

export default function ErrorState({ label = '# error', message, onRetry }: ErrorProps) {
  return (
    <div className="h-full w-full flex flex-col items-center justify-center gap-gap font-mono text-center px-6">
      <div className="text-err text-sm">{label}</div>
      {message && <div className="text-text-2 text-xs max-w-md leading-relaxed break-words">{message}</div>}
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 px-3 py-1 rounded-sm border border-border-2 text-text-1 hover:border-accent transition-colors"
        >
          retry
        </button>
      )}
    </div>
  );
}
