/** Stands where a wave-2 worker's component goes. */
export function Placeholder({ label }: { label: string }) {
  return (
    <div className="border-input text-muted-foreground rounded-card border border-dashed p-4 text-sm">
      {label} is not built yet.
    </div>
  )
}
