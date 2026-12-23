"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"

import { useRun } from "@/components/review/use-run"
import { stopPullRunAction } from "@/lib/actions/pulls"
import { PULLS } from "@/lib/strings/pulls"

export function StopRunButton({ runId }: { runId: string }) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  return (
    <>
      <Button
        variant="destructive-soft"
        size="lg"
        className="min-h-11"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(PULLS.stopConfirm)) return
          run(
            () => stopPullRunAction({ runId }),
            () => router.refresh(),
          )
        }}
      >
        {pending ? PULLS.stopping : PULLS.stop}
      </Button>
      <FormError error={error} />
    </>
  )
}
