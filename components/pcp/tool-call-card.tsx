"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"

import { useRun } from "@/components/review/use-run"
import { Pill } from "@/components/shared/pill"
import { approveToolCallAction, declineToolCallAction } from "@/lib/actions/pcp"
import { PCP } from "@/lib/strings/pcp"

export type ToolCallCardProps = {
  call: {
    id: string
    tool: string
    tier: string
    args: string
    why: string
    pcpUrl: string | null
    /** Why it cannot be allowed for good. */
    eachTime: keyof typeof PCP.eachTime | null
    /** Whether the app's repositories are. Null: not known. */
    private: boolean | null
  }
  /** Which run and issue it is, where the page does not say. */
  about?: React.ReactNode
}

/**
 * One call a fixer asks for, whole: what a person says yes to is what is sent.
 * The fixer's words are untrusted: plain text only.
 */
export function ToolCallCard({ call, about }: ToolCallCardProps) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const refresh = () => router.refresh()
  const answer = (always: boolean) =>
    run(() => approveToolCallAction({ callId: call.id, always }), refresh)
  return (
    <section className="border-warning bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4">
      <div>
        <h2>{call.pcpUrl ? PCP.cardPcp : PCP.card}</h2>
        {about}
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{PCP.tool}</p>
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm wrap-anywhere">{call.tool}</span>
          <Pill tone={call.tier === "read" ? "neutral" : "warning"}>
            {PCP.tier[call.tier] ?? call.tier}
          </Pill>
        </p>
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{PCP.args}</p>
        <pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">
          {call.args}
        </pre>
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{PCP.why}</p>
        <p className="text-sm wrap-anywhere">{call.why}</p>
      </div>
      {call.private !== true && (
        <p className="text-sm">
          {call.private === false ? PCP.publicRepo : PCP.maybePublicRepo}
        </p>
      )}
      {call.pcpUrl ? (
        <div className="text-sm">
          <p className="text-muted-foreground">{PCP.cardPcpHint}</p>
          {/* Its address is checked to be the connected PCP's (`pageOf`). */}
          <a
            href={call.pcpUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary inline-flex min-h-11 items-center font-medium hover:underline"
          >
            {PCP.openPcp}
          </a>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              size="lg"
              className="min-h-11"
              disabled={pending}
              onClick={() => answer(false)}
            >
              {PCP.once}
            </Button>
            <Button
              variant="outline"
              size="lg"
              className="min-h-11"
              disabled={pending}
              onClick={() =>
                run(() => declineToolCallAction({ callId: call.id }), refresh)
              }
            >
              {PCP.no}
            </Button>
          </div>
          <p className="text-muted-foreground text-xs">{PCP.noThen}</p>
          {call.eachTime ? (
            <p className="text-muted-foreground text-xs">
              {PCP.eachTime[call.eachTime]}
            </p>
          ) : (
            <div className="flex flex-col items-start gap-1">
              <Button
                variant="outline"
                size="lg"
                className="min-h-11"
                disabled={pending}
                onClick={() => answer(true)}
              >
                {PCP.always}
              </Button>
              <p className="text-muted-foreground text-xs">{PCP.alwaysThen}</p>
            </div>
          )}
        </>
      )}
      <FormError error={error} />
    </section>
  )
}
