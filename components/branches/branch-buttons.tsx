"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { leaveBranchAction, openBranchPullAction } from "@/lib/actions/branches"
import { paths } from "@/lib/core/urls"
import { LEFT_BRANCHES } from "@/lib/strings/branches"

/** What a person decides about a branch that a session left. */
export function BranchButtons({ id, head }: { id: string; head: string }) {
  const router = useRouter()
  const open = useRun()
  const leave = useRun()
  const pending = open.pending || leave.pending
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <Button
          className={TARGET}
          disabled={pending}
          onClick={() =>
            open.run(
              () => openBranchPullAction({ id, head }),
              () => router.push(paths.pullRequests()),
            )
          }
        >
          {open.pending ? LEFT_BRANCHES.opening : LEFT_BRANCHES.open}
        </Button>
        <Button
          variant="outline"
          className={TARGET}
          disabled={pending}
          onClick={() => leave.run(() => leaveBranchAction({ id, head }))}
        >
          {leave.pending ? LEFT_BRANCHES.leaving : LEFT_BRANCHES.leave}
        </Button>
      </div>
      <FormError error={open.error ?? leave.error} />
    </div>
  )
}
