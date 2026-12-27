"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"

import { useRun } from "@/components/review/use-run"
import {
  goOnWithoutPermissionAction,
  stopFixRunAction,
} from "@/lib/actions/fix"
import { stopPullRunAction } from "@/lib/actions/pulls"
import { PERMISSION, RUNS } from "@/lib/strings/fix"

import { ExternalLink } from "./safe-link"

export type PermissionCardProps = {
  runId: string
  /** On a pull request, not on an issue. */
  pull?: boolean
  /** Which run it is, where the page does not say. */
  about?: React.ReactNode
  asked: { wants: string | null; why: string | null }
  sessionUrl: string | null
}

/**
 * A run whose session wants a person to allow something: what, why, and the
 * two answers Kaido can give. Allowing it is done in the session. The
 * session's words are untrusted: plain text only.
 */
export function PermissionCard({
  runId,
  pull = false,
  about,
  asked,
  sessionUrl,
}: PermissionCardProps) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const refresh = () => router.refresh()
  return (
    <section className="border-warning bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4">
      <div>
        <h2>{PERMISSION.title}</h2>
        {about}
        <p className="text-sm">{PERMISSION.summary}</p>
      </div>
      <p className="font-semibold">{PERMISSION.question}</p>
      <div>
        <p className="text-muted-foreground text-sm">{PERMISSION.wants}</p>
        {asked.wants ? (
          <p className="font-mono text-sm wrap-anywhere">{asked.wants}</p>
        ) : (
          <p className="text-sm">{PERMISSION.unknown}</p>
        )}
      </div>
      {asked.why && (
        <div>
          <p className="text-muted-foreground text-sm">{PERMISSION.why}</p>
          <p className="text-sm wrap-anywhere">{asked.why}</p>
        </div>
      )}
      <div className="flex flex-col items-start gap-1">
        <Button
          size="lg"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            run(() => goOnWithoutPermissionAction({ runId }), refresh)
          }
        >
          {PERMISSION.go} ({PERMISSION.recommended})
        </Button>
        <p className="text-muted-foreground text-xs">{PERMISSION.goThen}</p>
      </div>
      <div className="flex flex-col items-start gap-1">
        <Button
          variant="outline"
          size="lg"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            run(
              () =>
                pull
                  ? stopPullRunAction({ runId })
                  : stopFixRunAction({ runId }),
              refresh,
            )
          }
        >
          {PERMISSION.stop}
        </Button>
        <p className="text-muted-foreground text-xs">{PERMISSION.stopThen}</p>
      </div>
      <FormError error={error} />
      {sessionUrl?.startsWith("https://") && (
        <div className="text-sm">
          <p className="text-muted-foreground">{PERMISSION.allow}</p>
          <ExternalLink href={sessionUrl}>{RUNS.session}</ExternalLink>
        </div>
      )}
    </section>
  )
}
