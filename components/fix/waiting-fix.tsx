import { CloseOrCancel } from "@/components/fix/close-or-cancel"
import { WaitsOutside } from "@/components/fix/waits-outside"
import { outsideView } from "@/lib/core/fix/outside"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"

/** On an issue whose fix waits for checks. Nothing when none does. */
export async function WaitingFix({
  issueId,
  number,
}: {
  issueId: string
  number: number
}) {
  await requireAdmin()
  const run = await getDb().fixRun.findFirst({
    where: { issueId, state: "waiting_outside" },
  })
  return (
    run && (
      <WaitsOutside wait={outsideView(run)}>
        <CloseOrCancel number={number} runId={run.id} advice={null} />
      </WaitsOutside>
    )
  )
}
