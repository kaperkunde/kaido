import Link from "next/link"

import { callsAsked } from "@/lib/core/pcp/calls"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { RUNS } from "@/lib/strings/fix"

import { ToolCallCard } from "./tool-call-card"

/**
 * Tool calls that need a person: all of the organization, or those of one
 * issue or run. Nothing when there are none.
 */
export async function ToolsAsked(where: {
  issueId?: string
  fixRunId?: string
}) {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  const calls = await callsAsked(getDb(), org.id, where)
  return calls.map((call) => (
    <ToolCallCard
      key={call.id}
      call={call}
      about={
        where.fixRunId ? null : (
          <Link
            href={paths.fixRun(call.runId)}
            className="text-primary inline-flex min-h-11 items-center text-sm font-medium wrap-anywhere hover:underline"
          >
            {RUNS.run} #{call.runNumber} · {RUNS.issue} #{call.issueNumber} ·{" "}
            {call.app}
          </Link>
        )
      }
    />
  ))
}
