export function Nudge({ title, text }: { title: string; text: string }) {
  return (
    <div className="border-border bg-card rounded-card border p-3">
      <p className="font-semibold">{title}</p>
      <p className="text-muted-foreground text-xs">{text}</p>
    </div>
  )
}
