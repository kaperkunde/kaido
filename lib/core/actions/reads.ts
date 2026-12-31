import { fail, ok } from "@kaperkunde/next-kit"
import { z } from "zod"

import {
  defineAction,
  requireOrg,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { READS_MAX } from "@/lib/core/contracts/reads"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import {
  HOLDS_MAX,
  lookUp,
  readOptions,
  sameRepo,
} from "@/lib/core/repos/reads"
import { forgeErrors } from "@/lib/strings/forge"
import { READS } from "@/lib/strings/reads"

/**
 * The list of repositories a fix for an app may read, and the organization's:
 * those that every session gets. And what each linked repository holds.
 */

const app = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe(
    "The app's slug or id. Left out: the organization's own list, which every fix and pull request session of every repository may read.",
  )
const repository = z
  .string()
  .max(201)
  .describe('A GitHub repository, as "owner/name".')

/** Whose list it is: the app's, or the organization's where none is named. */
async function findList(ctx: ActionCtx, ref: string | undefined) {
  const org = await requireOrg(ctx)
  if (!org.ok) return org
  const { orgId } = org
  if (ref === undefined) return ok({ orgId, list: { orgId, appId: null } })
  const found = await ctx.db.app.findFirst({
    where: { orgId: org.orgId, OR: [{ id: ref }, { slug: ref }] },
  })
  return found
    ? ok({ orgId, list: { orgId: null, appId: found.id } })
    : fail("NOT_FOUND", forgeErrors.noApplication)
}

type List = { orgId: string; appId: null } | { orgId: null; appId: string }

/** Compared here: `_` in a name is a wildcard to a match without case. */
async function findRow(ctx: ActionCtx, list: List, fullName: string) {
  const rows = await ctx.db.appReadRepo.findMany({ where: list })
  return {
    row: rows.find((row) => sameRepo(row.fullName, fullName)),
    count: rows.length,
  }
}

export const listReadRepositories = defineAction({
  name: "list_read_repositories",
  title: "List repositories a fix may read",
  description:
    "Use this when you need an app's own list of repositories its fixes may read beside the one they change, such as shared packages, or, without app, the list that every session may read.",
  kind: "read",
  input: z.object({ app }),
  output: z.object({
    repositories: z.array(
      z.object({
        fullName: z.string(),
        holds: z.string(),
        about: z
          .string()
          .describe(
            "What triage and the fixer are told that it holds: the same, or where that is empty, what is said of the linked repository or its description on GitHub.",
          ),
        private: z.boolean().nullable().describe("Null: not known."),
      }),
    ),
  }),
  async run(ctx, input) {
    const found = await findList(ctx, input.app)
    if (!found.ok) return found
    const rows = await ctx.db.appReadRepo.findMany({
      where: found.list,
      orderBy: { fullName: "asc" },
    })
    const options = (await readOptions(ctx.db, found.orgId))(
      found.list.appId ?? "",
    )
    return ok({
      repositories: rows.map((row) => ({
        fullName: row.fullName,
        holds: row.holds,
        about:
          options.find((one) => sameRepo(one.fullName, row.fullName))?.holds ??
          "",
        private: row.private,
      })),
    })
  },
})

export const setReadRepository = defineAction({
  name: "set_read_repository",
  title: "Let fixes read a repository",
  description:
    "Use this when a person wants an app's fixes to be able to read a repository, or wants to change what is said about it. Triage may then give it to a fix by itself, unless it is private and the fix may be public: that waits for a person. Without app, every fix and pull request session of the organization may read it from then on; a private one is left out where the repository being worked on may be public. Leave app out only when the person wants it for every session.",
  kind: "write",
  idempotent: true,
  openWorld: true,
  input: z.object({
    app,
    repository: repository.describe(
      'A GitHub repository the GitHub App can see, as "owner/name". It need not be linked.',
    ),
    holds: z
      .string()
      .trim()
      .max(HOLDS_MAX)
      .describe(
        "What it holds, in a sentence: triage chooses by it. Empty: what describe_repository or GitHub says.",
      ),
  }),
  output: z.object({ fullName: z.string(), private: z.boolean() }),
  async run(ctx, input) {
    const found = await findList(ctx, input.app)
    if (!found.ok) return found
    const name = parseRepoName(input.repository)
    if (!name) {
      return fail("INVALID", forgeErrors.repoName, { field: "repository" })
    }
    const looked = await lookUp(ctx.db, found.orgId, [name])
    if (!looked.ok) return looked
    const seen = looked.seen.get(name.toLowerCase())
    if (!seen) {
      return fail("INVALID", READS.notSeen([name]), { field: "repository" })
    }
    const data = { ...seen, holds: input.holds }
    const { row, count } = await findRow(ctx, found.list, name)
    if (!row && found.list.appId === null && count >= READS_MAX) {
      return fail("CONFLICT", READS.full(READS_MAX), { field: "repository" })
    }
    await ctx.db.appReadRepo.upsert({
      where: { id: row?.id ?? "" },
      update: data,
      create: { ...found.list, ...data },
    })
    return ok(seen)
  },
})

export const removeReadRepository = defineAction({
  name: "remove_read_repository",
  title: "Take a repository off the reading list",
  description:
    "Use this when an app's fixes, or without app every session, should no longer be given a repository to read. A repository linked to the app stays on offer.",
  kind: "write",
  idempotent: true,
  input: z.object({ app, repository }),
  output: z.object({ removed: z.boolean() }),
  async run(ctx, input) {
    const found = await findList(ctx, input.app)
    if (!found.ok) return found
    const { row } = await findRow(ctx, found.list, input.repository.trim())
    if (row) await ctx.db.appReadRepo.deleteMany({ where: { id: row.id } })
    return ok({ removed: row !== undefined })
  },
})

export const describeRepository = defineAction({
  name: "describe_repository",
  title: "Say what a repository holds",
  description:
    "Use this when a person wants to change what triage and the fixer are told that a linked GitHub repository holds. They go by it to find where something belongs. Without it they get the repository's description on GitHub. list_repositories shows both.",
  kind: "write",
  idempotent: true,
  input: z.object({
    repositoryId: z
      .string()
      .min(1)
      .max(100)
      .describe("The repository's id (list_repositories)."),
    holds: z
      .string()
      .trim()
      .max(HOLDS_MAX)
      .describe(
        "What it holds, in a sentence. Empty: its description on GitHub counts again.",
      ),
  }),
  output: z.object({ repositoryId: z.string() }),
  async run(ctx, { repositoryId, holds }) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const repo = await ctx.db.repo.findFirst({
      where: { id: repositoryId, orgId: org.orgId },
      include: { connection: { select: { provider: true } } },
    })
    if (!repo) return fail("NOT_FOUND", forgeErrors.noRepo)
    if (repo.connection.provider !== "github") {
      return fail("INVALID", READS.notGithub)
    }
    await ctx.db.repo.update({ where: { id: repo.id }, data: { holds } })
    return ok({ repositoryId: repo.id })
  },
})

export const actions: AnyAction[] = [
  describeRepository,
  listReadRepositories,
  setReadRepository,
  removeReadRepository,
]
