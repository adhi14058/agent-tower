// Phosphor loading state: a code-comment label + a blinking block cursor. No
// spinners (off-aesthetic) — a terminal caret reads as "working".
export default function Loading({ label = '# loading' }: { label?: string }) {
  return (
    <div className="h-full w-full flex items-center justify-center font-mono text-text-3 select-none">
      <span>{label}</span>
      <span className="ml-1 inline-block w-[0.6em] h-[1em] bg-text-3 animate-pulse" aria-hidden />
    </div>
  );
}
