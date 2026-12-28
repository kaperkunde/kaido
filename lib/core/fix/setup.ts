import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { isProven } from "@/lib/core/batches/view"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { FixStrategy } from "@/lib/generated/prisma/enums"
import { BATCH } from "@/lib/strings/batches"

/** Which repositories may be fixed, and how. Set here, never by report text. */

/** Offered for a repository nobody has set up yet. */
export const SUGGESTED_PROTECTED_PATHS = [".github/**", "infra/**", "**/*.env*"]

export const FORGEJO_REASON =
  "Fixing needs GitHub. Forgejo repositories cannot be fixed."

/** A repository's protected paths, or what is offered until it is set up. */
export const protectedPathsOf = (repo: {
  fixingEnabled: boolean
  protectedPaths: string[]
}) =>
  !repo.fixingEnabled && repo.protectedPaths.length === 0
    ? SUGGESTED_PROTECTED_PATHS
    : repo.protectedPaths

/** Every session runs on one Claude account. */
export const PARALLEL_MAX = 5
export const BATCH_MAX = 10

/** What is left out stays as it is. */
export type FixSetupInput = {
  repoId: string
  orgId: string
  enabled: boolean
  strategy: FixStrategy
  baseBranch: string
  targetBranch?: string | null
  rulesChooseDelivery?: boolean
  redGreen?: boolean
  /** Off without redGreen. */
  onlyReproduced?: boolean
  requiredChecks?: string[]
  /** 10 to 1440. */
  checkMinutes?: number
  protectedPaths?: string[]
  mergeWorkflows?: boolean
  /** Off without mergeWorkflows. */
  judgeWorkflows?: boolean
  environmentId?: string | null
  /** 1 to 5. */
  parallelFixes?: number
  instructions?: string
  batching?: boolean
  /** 1 to 10. */
  batchMax?: number
  slowChecks?: string[]
}

export async function saveFixSetup(
  db: Db,
  input: FixSetupInput,
): Promise<Result<{ repoId: string }>> {
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, orgId: input.orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", "That repository does not exist.")
  const rulesChooseDelivery =
    input.rulesChooseDelivery ?? repo.rulesChooseDelivery
  const redGreen = input.redGreen ?? repo.redGreen
  const onlyReproduced =
    redGreen && (input.onlyReproduced ?? repo.onlyReproduced)
  const judgeWorkflows =
    (input.mergeWorkflows ?? repo.mergeWorkflows) &&
    (input.judgeWorkflows ?? repo.judgeWorkflows)
  // The rules may pick merge_dev, so a pr repository keeps a branch for it.
  const targetBranch =
    input.strategy === "merge_dev" ||
    (rulesChooseDelivery && input.strategy === "pr")
      ? input.targetBranch === undefined
        ? repo.targetBranch
        : input.targetBranch
      : null

  const batching = input.batching ?? repo.batching
  const slowChecks = [...new Set(input.slowChecks ?? repo.slowChecks)]
  if (batching) {
    if (repo.connection.provider !== "github") {
      return fail("INVALID", BATCH.github)
    }
    const field = "slowChecks"
    if (slowChecks.length === 0) {
      return fail("INVALID", BATCH.needNames, { field })
    }
    const { batchProven } = repo
    if (!isProven({ slowChecks, batchProven })) {
      return repo.batching
        ? fail("CONFLICT", BATCH.offFirst, { field })
        : fail(
            "CONFLICT",
            BATCH.unproven(
              slowChecks.filter((name) => !batchProven.includes(name)),
            ),
            { field },
          )
    }
  }

  if (input.enabled) {
    if (repo.connection.provider !== "github") {
      return fail("INVALID", FORGEJO_REASON)
    }
    if (input.strategy === "merge_dev" && !targetBranch) {
      return fail("INVALID", "Say which branch to merge into.", {
        field: "targetBranch",
      })
    }
    const linked = await forgeFor(db, repo.id)
    if (!linked.ok) return linked
    const access = await linked.forge.verifyAccess(linked.repo)
    if (!access.ok) return access
    // Only the merge of a workflow change needs this one.
    const missing = access.missing.filter((name) => name !== "workflows")
    if (missing.length > 0) {
      return fail(
        "FORBIDDEN",
        `The GitHub App may not open pull requests here. It lacks: ${missing.join(", ")}.`,
      )
    }
    const branches = [
      ["baseBranch", input.baseBranch],
      ["targetBranch", targetBranch],
    ] as const
    for (const [field, name] of branches) {
      if (!name) continue
      const found = await linked.forge.getBranch(linked.repo, name)
      if (!found.ok) return found
      if (!found.branch) {
        return fail("INVALID", `There is no branch "${name}".`, { field })
      }
    }
  }

  await db.repo.update({
    where: { id: repo.id },
    data: {
      fixingEnabled: input.enabled,
      strategy: input.strategy,
      baseBranch: input.baseBranch,
      targetBranch: input.targetBranch === undefined ? undefined : targetBranch,
      rulesChooseDelivery,
      redGreen,
      onlyReproduced,
      requiredChecks: input.requiredChecks,
      checkMinutes: input.checkMinutes,
      protectedPaths: input.protectedPaths ?? protectedPathsOf(repo),
      mergeWorkflows: input.mergeWorkflows,
      judgeWorkflows,
      fixerEnvironmentId: input.environmentId,
      fixerInstructions: input.instructions,
      parallelFixes: input.parallelFixes,
      batching,
      batchMax: input.batchMax,
      slowChecks,
    },
  })
  return ok({ repoId: repo.id })
}
