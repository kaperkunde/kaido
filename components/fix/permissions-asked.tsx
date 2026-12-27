import Link from "next/link"

import { askedPermission, ASKS_PERMISSION } from "@/lib/core/fix/permission"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { RUNS } from "@/lib/strings/fix"

import { PermissionCard } from "./permission-card"

/**
 * The fix runs that wait for a person because of a permission: all of the
 * organization, or those of one issue. Nothing when there are none.
 */
export async function PermissionsAsked({ issueId }: { issueId?: string }) {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  const runs = await getDb().fixRun.findMany({
    where: { orgId: org.id, issueId, ...ASKS_PERMISSION },
    orderBy: { number: "asc" },
    include: {
      issue: { select: { number: true } },
      repo: { select: { fullName: true } },
    },
  })
  return runs.map((run) => {
    const asked = askedPermission(run)
    return (
      asked && (
        <PermissionCard
          key={run.id}
          runId={run.id}
          asked={asked}
          sessionUrl={run.sessionUrl}
          about={
            <Link
              href={paths.fixRun(run.id)}
              className="text-primary inline-flex min-h-11 items-center text-sm font-medium break-all hover:underline"
            >
              {RUNS.run} #{run.number} · {RUNS.issue} #{run.issue.number} ·{" "}
              {run.repo.fullName}
            </Link>
          }
        />
      )
    )
  })
}
