// The shared placeholder a tab renders until a sibling plan supplies a real
// Component for its key. Reads clearly as an INTENTIONAL placeholder (a code
// comment naming the owning plan), not broken UI. Label color is --text-3.
export default function TabStub({ label }: { label: string }) {
  return (
    <div className="h-full w-full flex items-start justify-start p-3 font-mono text-text-3 text-xs" data-testid="tab-stub">
      <span>{label}</span>
    </div>
  );
}
