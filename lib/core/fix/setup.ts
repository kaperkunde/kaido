import { LIVE } from "@/lib/core/apps/live"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { isProven } from "@/lib/core/batches/view"
import { forgeFor } from "@/lib/core/forge"
import { sameRepo } from "@/lib/core/repos/reads"
import { setRules, type Author } from "@/lib/core/rules/history"
import type { Db } from "@/lib/db"
import type { FixStrategy, ForgeProvider } from "@/lib/generated/prisma/enums"
import { BATCH } from "@/lib/strings/batches"
import { SETUP } from "@/lib/strings/fix"

import { environmentsOf } from "./choose"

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

/** What the GitHub App lacks to fix. Only a workflow's merge needs that one. */
const lacking = (missing: string[]) =>
  missing.filter((name) => name !== "workflows")

/** The setup of a repository that was just added: on where fixing can work. */
export const firstFixSetup = (
  provider: ForgeProvider,
  { missing }: { missing: string[] },
) =>
  provider === "github" && lacking(missing).length === 0
    ? { fixingEnabled: true, protectedPaths: SUGGESTED_PROTECTED_PATHS }
    : { fixingEnabled: false }

/** They all share what the session providers allow. */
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
  /** By provider, of those connected in the settings. Null: its default. */
  providerEnvironments?: Record<string, string | null>
  /** 1 to 5. */
  parallelFixes?: number
  instructions?: { text: string; by: Author }
  batching?: boolean
  /** 1 to 10. */
  batchMax?: number
  slowChecks?: string[]
  /** "owner/name" of linked ones, at most COMPANIONS_MAX. */
  companions?: string[]
  /** The fix's own session may make changes there. Off without companions. */
  companionsInSession?: boolean
}

export const COMPANIONS_MAX = 20

/** The names as the repositories are linked, each once, or the one that is not. */
async function linkedNames(
  db: Db,
  repo: { orgId: string; fullName: string },
  names: string[],
): Promise<Result<{ names: string[] }>> {
  const field = "companions"
  const linked = await db.repo.findMany({
    where: { orgId: repo.orgId, connection: { provider: "github" } },
    select: { fullName: true },
  })
  const found: string[] = []
  for (const name of names) {
    const row = linked.find((other) => sameRepo(other.fullName, name))
    if (!row) return fail("INVALID", SETUP.notLinked(name), { field })
    if (row.fullName !== repo.fullName) found.push(row.fullName)
  }
  return ok({ names: [...new Set(found)] })
}

/** Turns fixing on with the setup the repository has. Only a person's to do. */
export async function enableFixing(db: Db, orgId: string, repoId: string) {
  const repo = await db.repo.findFirst({
    where: { orgId, id: repoId, apps: { some: { app: LIVE } } },
  })
  if (!repo) return fail("CONFLICT", SETUP.unlinked)
  if (repo.fixingEnabled) return ok({ repoId })
  return saveFixSetup(db, {
    orgId,
    repoId,
    enabled: true,
    strategy: repo.strategy,
    baseBranch: repo.baseBranch,
  })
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
  // Kept as they are when unchanged: one may have been unlinked since.
  const same = input.companions?.join() === repo.companions.join()
  const companions =
    input.companions && !same
      ? await linkedNames(db, repo, input.companions)
      : ok({ names: repo.companions })
  if (!companions.ok) return companions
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
    const missing = lacking(access.missing)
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
      // The default branch is only missing while the repository is empty: it is
      // made once a fix starts (`readyBase`).
      if (!found.branch && name !== access.defaultBranch) {
        return fail("INVALID", `There is no branch "${name}".`, { field })
      }
    }
  }

  const environments =
    input.providerEnvironments &&
    Object.fromEntries(
      Object.entries({
        ...environmentsOf(repo.fixerEnvironments),
        ...input.providerEnvironments,
      }).filter(([, environment]) => environment),
    )

  const data = {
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
    fixerEnvironments: environments,
    parallelFixes: input.parallelFixes,
    batching,
    batchMax: input.batchMax,
    slowChecks,
    companions: companions.names,
    companionsInSession:
      companions.names.length > 0 &&
      (input.companionsInSession ?? repo.companionsInSession),
  }
  const { instructions } = input
  await db.$transaction(async (tx) => {
    await tx.repo.update({ where: { id: repo.id }, data })
    if (!instructions) return
    const ref = { orgId: repo.orgId, kind: "fixer", repoId: repo.id } as const
    await setRules(tx, ref, instructions.text, instructions.by)
  })
  return ok({ repoId: repo.id })
}
