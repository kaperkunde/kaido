import { cn } from "@kaperkunde/ui/cn"

export const WIZARD_STEPS = [
  "Organization",
  "App",
  "Repository",
  "Credentials",
  "Fixing",
  "Test report",
] as const

/** Steps are numbered from 1. */
export function WizardSteps({
  current,
  done,
}: {
  current: number
  done: number[]
}) {
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Setup steps">
      {WIZARD_STEPS.map((label, index) => {
        const step = index + 1
        const finished = done.includes(step) && step !== current
        return (
          <li
            key={label}
            aria-current={step === current ? "step" : undefined}
            className={cn(
              "text-muted-foreground flex items-center gap-2 text-sm font-medium",
              step === current && "text-foreground font-semibold",
            )}
          >
            <span
              className={cn(
                "bg-muted flex size-6 items-center justify-center rounded-full text-xs font-semibold",
                step === current && "bg-primary text-primary-foreground",
                finished && "bg-success-soft text-success",
              )}
            >
              {finished ? "✓" : step}
            </span>
            <span className={cn(step !== current && "max-sm:sr-only")}>
              {label}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
