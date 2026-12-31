import { randomUUID } from "node:crypto"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import { LIVE } from "@/lib/core/apps/live"
import { firstFixSetup } from "@/lib/core/fix/setup"
import { endPaused } from "@/lib/core/fix/settle"
import { overtakenIn, overtakenSchema } from "@/lib/core/pulls/in-main"
import { goOnPermitted } from "@/lib/core/pulls/run"
import { PULL_BUSY } from "@/lib/core/pulls/store"
import { TRIAGE_BUSY } from "@/lib/core/review/session-queue"

import {
  defineAction,
  requireOrg,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { adapterFor, forgeFor } from "@/lib/core/forge/adapters"
import { checkGithubSetup } from "@/lib/core/forge/app-check"
import { refreshGrant } from "@/lib/core/forge/grant"
import { forgejoClient } from "@/lib/core/forge/forgejo/adapter"
import { listInstallations } from "@/lib/core/forge/github/app"
import { forgeRequest } from "@/lib/core/forge/http"
import { withLock } from "@/lib/core/forge/lock"
import { syncIssueToForge } from "@/lib/core/forge/outlet"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import {
  connectInstallation,
  installUrl,
  publicUrlProblem,
  startManifest,
} from "@/lib/core/forge/setup"
import { queueImport } from "@/lib/core/forge/import"
import { syncRepo } from "@/lib/core/forge/sync"
import { appsUsing, appUses, usedBy } from "@/lib/core/repos/links"
import { newSigningSecret } from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"
import { absolute, paths } from "@/lib/core/urls"
import { forgeErrors, withoutPermissions } from "@/lib/strings/forge"

/** Linking forges and repositories, and what goes between them and Kaido. */

const provider = z.enum(["github", "forgejo"])
const appRef = z.string().min(1).describe("The app's slug or id.")
const connectionRef = z
  .string()
  .min(1)
  .describe("A connection's id, from list_forge_connections.")
const repositoryRef = z
  .string()
  .min(1)
  .describe("A repository's id, from list_repositories.")

async function findApp(ctx: ActionCtx, ref: string) {
  const org = await requireOrg(ctx)
  if (!org.ok) return org
  const app = await ctx.db.app.findFirst({
    where: { orgId: org.orgId, OR: [{ id: ref }, { slug: ref }] },
  })
  return app ? ok({ app }) : fail("NOT_FOUND", forgeErrors.noApplication)
}

async function findRepository(ctx: ActionCtx, id: string) {
  const org = await requireOrg(ctx)
  if (!org.ok) return org
  const repo = await ctx.db.repo.findFirst({
    where: { id, orgId: org.orgId },
    include: { connection: true },
  })
  return repo ? ok({ repo }) : fail("NOT_FOUND", forgeErrors.noRepo)
}

export const listForgeConnections = defineAction({
  name: "list_forge_connections",
  title: "List forge connections",
  description:
    "Use this when you need to know which forge accounts can be linked from.",
  kind: "read",
  openWorld: true,
  input: z.object({}),
  output: z.object({
    githubApp: z
      .object({ name: z.string(), url: z.string(), owner: z.string() })
      .nullable(),
    /** Why GitHub cannot reach this install. */
    urlProblem: z.string().nullable(),
    connections: z.array(
      z.object({
        id: z.string(),
        provider,
        label: z.string(),
        url: z.string().nullable(),
        repositories: z.number().int(),
      }),
    ),
    /** Accounts that have the GitHub App but are not connected here. */
    installations: z.array(z.object({ id: z.string(), account: z.string() })),
  }),
  async run(ctx) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const [app, rows] = await Promise.all([
      ctx.db.githubApp.findUnique({ where: { id: "install" } }),
      ctx.db.forgeConnection.findMany({
        where: { orgId: org.orgId },
        orderBy: { createdAt: "asc" },
        include: { _count: { select: { repos: true } } },
      }),
    ])
    const taken = new Set(rows.map((row) => row.installationId))
    const listed = app ? await listInstallations(app) : null
    return ok({
      githubApp: app
        ? { name: app.name, url: app.htmlUrl, owner: app.ownerLogin }
        : null,
      urlProblem: publicUrlProblem(),
      connections: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        label: row.label || row.accountLogin || row.baseUrl || row.provider,
        url: row.baseUrl,
        repositories: row._count.repos,
      })),
      installations: listed?.ok
        ? listed.installations
            .filter((row) => !taken.has(row.id))
            .map((row) => ({ id: row.id, account: row.login }))
        : [],
    })
  },
})

/** A server address: http or https, no credentials, no query. */
function serverUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    if (url.username || url.password || url.search || url.hash) return null
    return url.href.replace(/\/+$/, "")
  } catch {
    return null
  }
}

type Connected = {
  step: "connected" | "create_app" | "install"
  url: string | null
  manifest: string | null
  connectionId: string | null
}

const connected = (connectionId: string): Connected => ({
  step: "connected",
  url: null,
  manifest: null,
  connectionId,
})

async function connectForgejo(
  ctx: ActionCtx,
  orgId: string,
  input: { baseUrl?: string; token?: string },
): Promise<Result<Connected>> {
  const baseUrl = serverUrl(input.baseUrl ?? "")
  if (!baseUrl) {
    return fail("INVALID", forgeErrors.baseUrl, { field: "baseUrl" })
  }
  const token = input.token?.trim()
  if (!token) return fail("INVALID", forgeErrors.token, { field: "token" })
  const who = await forgeRequest<{ login: string }>(
    forgejoClient(baseUrl, token),
    "GET",
    "/user",
  )
  if (!who.ok) return who
  const id = randomUUID()
  await ctx.db.forgeConnection.create({
    data: {
      id,
      orgId,
      provider: "forgejo",
      baseUrl,
      label: `${who.data.login} · ${new URL(baseUrl).host}`,
      tokenBox: secretBox(`forge-token:${id}`).seal(token),
      webhookSecretBox: secretBox(`forge-webhook:${id}`).seal(
        newSigningSecret(),
      ),
    },
  })
  return ok(connected(id))
}

export const connectForge = defineAction({
  name: "connect_forge",
  title: "Connect a forge",
  description:
    "Use this when a GitHub account or Forgejo server has to be connected before linking a repository. For GitHub it may answer with a page the admin has to open.",
  kind: "write",
  openWorld: true,
  input: z.object({
    provider: provider.describe("github, or forgejo (also Gitea)."),
    baseUrl: z
      .string()
      .max(300)
      .optional()
      .describe(
        "Forgejo: the server's address. GitHub: only for GitHub Enterprise, when creating the App.",
      ),
    token: z
      .string()
      .max(500)
      .optional()
      .describe("Forgejo only: an access token. Stored encrypted."),
    installationId: z
      .string()
      .max(20)
      .optional()
      .describe("GitHub: an installation from list_forge_connections."),
    owner: z
      .string()
      .max(39)
      .optional()
      .describe("GitHub: the organization that should own a new App."),
    returnTo: z
      .string()
      .max(300)
      .optional()
      .describe("The path on this install to come back to."),
  }),
  output: z.object({
    step: z.enum(["connected", "create_app", "install"]),
    /** install: open it. create_app: post `manifest` to it from a browser. */
    url: z.string().nullable(),
    manifest: z.string().nullable(),
    connectionId: z.string().nullable(),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    if (input.provider === "forgejo") {
      return connectForgejo(ctx, org.orgId, input)
    }
    if (input.installationId) {
      const result = await connectInstallation(
        ctx.db,
        org.orgId,
        input.installationId,
      )
      return result.ok ? ok(connected(result.connectionId)) : result
    }
    const who = {
      userId: ctx.admin.id,
      orgId: org.orgId,
      returnTo: input.returnTo,
    }
    if (await ctx.db.githubApp.findUnique({ where: { id: "install" } })) {
      const result = await installUrl(ctx.db, who)
      return result.ok
        ? ok({
            step: "install" as const,
            url: result.url,
            manifest: null,
            connectionId: null,
          })
        : result
    }
    const result = await startManifest(ctx.db, who, {
      enterpriseUrl: input.baseUrl,
      owner: input.owner,
    })
    return result.ok
      ? ok({
          step: "create_app" as const,
          url: result.url,
          manifest: result.manifest,
          connectionId: null,
        })
      : result
  },
})

export const disconnectForge = defineAction({
  name: "disconnect_forge",
  title: "Disconnect a forge",
  description:
    "Use this when a forge connection with no repositories should be removed.",
  kind: "write",
  input: z.object({ connectionId: connectionRef }),
  output: z.object({ removed: z.string() }),
  async run(ctx, { connectionId }) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const row = await ctx.db.forgeConnection.findFirst({
      where: { id: connectionId, orgId: org.orgId },
      include: { _count: { select: { repos: true } } },
    })
    if (!row) return fail("NOT_FOUND", forgeErrors.noConnection)
    // Removing it would take the repositories and their history along.
    if (row._count.repos > 0) return fail("CONFLICT", forgeErrors.hasRepos)
    await ctx.db.forgeConnection.delete({ where: { id: row.id } })
    return ok({ removed: row.id })
  },
})

/** A fix run in one of these states still works on its repository. */
const ACTIVE_FIX = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
  "waiting_outside",
] as const

/** A first import is under way, or is to be tried again. */
const importOf = (row: {
  pullIssues: boolean
  importedAt: Date | null
  importError: string | null
  apps: unknown[]
}) => ({
  importing:
    row.pullIssues &&
    row.apps.length > 0 &&
    !row.importedAt &&
    !row.importError,
  importError: row.pullIssues && row.apps.length > 0 ? row.importError : null,
})

export const listRepositories = defineAction({
  name: "list_repositories",
  title: "List repositories",
  description:
    "Use this when you need the organization's repositories, their ids, the apps using them or their sync state.",
  kind: "read",
  input: z.object({ app: appRef.optional() }),
  output: z.object({
    repositories: z.array(
      z.object({
        id: z.string(),
        apps: z.array(
          z.object({ id: z.string(), slug: z.string(), name: z.string() }),
        ),
        provider,
        fullName: z.string(),
        holds: z
          .string()
          .describe(
            "What it holds, in a person's words (describe_repository).",
          ),
        about: z
          .string()
          .describe(
            "The forge's description of it, which counts without holds.",
          ),
        url: z.string().nullable(),
        sync: z.enum(["none", "webhook", "polling", "error"]),
        error: z.string().nullable(),
        syncedAt: z.string().nullable(),
        pullIssues: z.boolean(),
        pullBotIssues: z.boolean(),
        /** Its open issues are being pulled in for the first time. */
        importing: z.boolean(),
        importError: z.string().nullable(),
        fixing: z.boolean(),
        fixingAvailable: z.boolean(),
        overtaken: overtakenSchema,
      }),
    ),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    let appId: string | undefined
    if (input.app) {
      const found = await findApp(ctx, input.app)
      if (!found.ok) return found
      appId = found.app.id
    }
    const [rows, github] = await Promise.all([
      ctx.db.repo.findMany({
        where: { orgId: org.orgId, ...(appId ? usedBy(appId) : {}) },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          connection: true,
          pullRequestSnapshot: {
            select: { mainBranch: true, overtaken: true },
          },
          apps: {
            where: { app: LIVE },
            orderBy: [{ createdAt: "asc" }, { appId: "asc" }],
            include: {
              app: { select: { id: true, slug: true, name: true } },
            },
          },
        },
      }),
      ctx.db.githubApp.findUnique({ where: { id: "install" } }),
    ])
    const githubWeb = github
      ? new URL(github.htmlUrl).origin
      : "https://github.com"
    return ok({
      repositories: rows.map((row) => {
        const { provider: kind, baseUrl } = row.connection
        const web = kind === "github" ? githubWeb : baseUrl
        return {
          id: row.id,
          apps: row.apps.map((link) => link.app),
          provider: kind,
          fullName: row.fullName,
          holds: row.holds,
          about: row.about,
          url: web ? `${web}/${row.fullName}` : null,
          sync: row.syncState,
          error: row.syncError,
          syncedAt: row.syncedAt?.toISOString() ?? null,
          pullIssues: row.pullIssues,
          pullBotIssues: row.pullBotIssues,
          ...importOf(row),
          fixing: kind === "github" && row.fixingEnabled,
          overtaken: overtakenIn(row, row.pullRequestSnapshot),
          fixingAvailable: kind === "github",
        }
      }),
    })
  },
})

export const listAvailableRepositories = defineAction({
  name: "list_available_repositories",
  title: "List repositories to add",
  description:
    "Use this when you need to know which repositories a forge connection can reach, before add_repository.",
  kind: "read",
  openWorld: true,
  input: z.object({ connectionId: connectionRef }),
  output: z.object({
    repositories: z.array(
      z.object({
        fullName: z.string(),
        private: z.boolean(),
        /** The organization already has it, once for each account. */
        added: z.array(
          z.object({
            repositoryId: z.string(),
            sameConnection: z.boolean(),
            apps: z.array(z.object({ id: z.string(), slug: z.string() })),
          }),
        ),
      }),
    ),
    /** The forge has more than were read. */
    truncated: z.boolean(),
    /** GitHub: where to give the App access to more repositories. */
    accessUrl: z.string().nullable(),
  }),
  async run(ctx, { connectionId }) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const connection = await ctx.db.forgeConnection.findFirst({
      where: { id: connectionId, orgId: org.orgId },
    })
    if (!connection) return fail("NOT_FOUND", forgeErrors.noConnection)
    const adapter = await adapterFor(ctx.db, connection)
    if (!adapter.ok) return adapter
    const listed = await adapter.forge.listRepositories()
    if (!listed.ok) return listed
    const [rows, github] = await Promise.all([
      ctx.db.repo.findMany({
        where: { orgId: org.orgId },
        include: { apps: { where: { app: LIVE }, include: { app: true } } },
      }),
      connection.provider === "github"
        ? ctx.db.githubApp.findUnique({ where: { id: "install" } })
        : null,
    ])
    return ok({
      repositories: listed.repositories
        .filter((found) => !found.archived)
        .sort((a, b) => a.fullName.localeCompare(b.fullName))
        .map((found) => ({
          fullName: found.fullName,
          private: found.private,
          added: rows
            .filter(
              (row) =>
                row.fullName.toLowerCase() === found.fullName.toLowerCase(),
            )
            .map((row) => ({
              repositoryId: row.id,
              sameConnection: row.connectionId === connection.id,
              apps: row.apps.map(({ app }) => ({
                id: app.id,
                slug: app.slug,
              })),
            })),
        })),
      truncated: listed.truncated,
      accessUrl: github ? `${github.htmlUrl}/installations/new` : null,
    })
  },
})

export const addRepository = defineAction({
  name: "add_repository",
  title: "Add a repository",
  description:
    "Use this when a repository on a connected forge should be added to the organization, so apps can pull issues from it and fix it. Fixing is on from the start where it can work, with a pull request for each fix (update_fix_setup changes that). Give an app to use it there at once: its open issues are then pulled in.",
  kind: "write",
  openWorld: true,
  input: z.object({
    connectionId: connectionRef,
    repository: z
      .string()
      .max(201)
      .describe('The repository, as "owner/name".'),
    app: appRef.optional().describe("An app that uses it, by slug or id."),
  }),
  output: z.object({
    repositoryId: z.string(),
    sync: z.enum(["webhook", "polling"]),
    /** Permissions the connection lacks. */
    missing: z.array(z.string()),
    fixing: z
      .boolean()
      .describe(
        "Fixing is on. False: it is not GitHub, or the GitHub App lacks a permission that fixing needs (missing).",
      ),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    let appId: string | undefined
    if (input.app) {
      const found = await findApp(ctx, input.app)
      if (!found.ok) return found
      appId = found.app.id
    }
    const fullName = parseRepoName(input.repository)
    if (!fullName) {
      return fail("INVALID", forgeErrors.repoName, { field: "repository" })
    }
    const connection = await ctx.db.forgeConnection.findFirst({
      where: { id: input.connectionId, orgId: org.orgId },
    })
    if (!connection) return fail("NOT_FOUND", forgeErrors.noConnection)
    return withLock(`repository:${connection.id}`, async () => {
      const added = await ctx.db.repo.findFirst({
        where: {
          connectionId: connection.id,
          fullName: { equals: fullName, mode: "insensitive" },
        },
      })
      if (added) {
        return fail("CONFLICT", forgeErrors.alreadyAdded, {
          field: "repository",
        })
      }
      const adapter = await adapterFor(ctx.db, connection)
      if (!adapter.ok) return adapter
      const access = await adapter.forge.verifyAccess(fullName)
      if (!access.ok) return { ...access, field: "repository" }

      let webhook: { externalId: string | null; error: string | null }
      const problem = publicUrlProblem()
      if (problem && connection.provider === "github") {
        webhook = { externalId: null, error: problem }
      } else {
        const isForgejo = connection.provider === "forgejo"
        const url = absolute(
          `${paths.forgeWebhook(connection.provider)}${
            isForgejo ? `?connection=${encodeURIComponent(connection.id)}` : ""
          }`,
        )
        const secret =
          isForgejo && connection.webhookSecretBox
            ? secretBox(`forge-webhook:${connection.id}`).open(
                connection.webhookSecretBox,
              )
            : ""
        const made = await adapter.forge.ensureWebhook(fullName, url, secret)
        webhook = made.ok
          ? { externalId: made.externalId, error: null }
          : { externalId: null, error: made.message }
      }
      const sync = webhook.externalId
        ? ("webhook" as const)
        : ("polling" as const)
      const repo = await ctx.db.repo.create({
        data: {
          orgId: org.orgId,
          connectionId: connection.id,
          fullName,
          baseBranch: access.defaultBranch,
          ...firstFixSetup(connection.provider, access),
          syncState: sync,
          syncError: webhook.error,
          webhookExternalId: webhook.externalId,
          createdAt: ctx.now,
          ...(appId ? { apps: { create: { appId, createdAt: ctx.now } } } : {}),
        },
      })
      if (appId) await queueImport(ctx.db, repo.id)
      return ok({
        repositoryId: repo.id,
        sync,
        missing: access.missing,
        fixing: repo.fixingEnabled,
      })
    })
  },
})

export const linkRepository = defineAction({
  name: "link_repository",
  title: "Use a repository in an app",
  description:
    "Use this when an app should also use a repository the organization already has. One repository can serve several apps. If no app used it, its open issues are pulled in.",
  kind: "write",
  idempotent: true,
  input: z.object({ app: appRef, repositoryId: repositoryRef }),
  output: z.object({ repositoryId: z.string(), already: z.boolean() }),
  async run(ctx, input) {
    const found = await findRepository(ctx, input.repositoryId)
    if (!found.ok) return found
    const app = await findApp(ctx, input.app)
    if (!app.ok) return app
    const { repo } = found
    const appId = app.app.id
    return withLock(`repository:${repo.connectionId}`, async () => {
      if (await appUses(ctx.db, appId, repo.id)) {
        return ok({ repositoryId: repo.id, already: true })
      }
      // Nothing was pulled while no app used it: its open issues are now.
      const unused = (await appsUsing(ctx.db, repo.id)).length === 0
      await ctx.db.appRepo.create({
        data: { appId, repoId: repo.id, createdAt: ctx.now },
      })
      if (unused) {
        await ctx.db.repo.update({
          where: { id: repo.id },
          data: { importedAt: null, importError: null, syncedAt: ctx.now },
        })
        await queueImport(ctx.db, repo.id)
      }
      return ok({ repositoryId: repo.id, already: false })
    })
  },
})

export const unlinkRepository = defineAction({
  name: "unlink_repository",
  title: "Remove a repository from an app",
  description:
    "Use this when an app should stop using a repository. The repository and its history stay, and other apps keep using it.",
  kind: "write",
  input: z.object({ app: appRef, repositoryId: repositoryRef }),
  output: z.object({ removed: z.string() }),
  async run(ctx, input) {
    const found = await findRepository(ctx, input.repositoryId)
    if (!found.ok) return found
    const app = await findApp(ctx, input.app)
    if (!app.ok) return app
    const key = { appId: app.app.id, repoId: found.repo.id }
    const running = await ctx.db.fixRun.count({
      where: {
        repoId: key.repoId,
        issue: { appId: key.appId },
        state: { in: [...ACTIVE_FIX] },
      },
    })
    if (running > 0) return fail("CONFLICT", forgeErrors.fixRunning)
    const { count } = await ctx.db.appRepo.deleteMany({ where: key })
    return count
      ? ok({ removed: key.repoId })
      : fail("NOT_FOUND", forgeErrors.notLinked)
  },
})

export const removeRepository = defineAction({
  name: "remove_repository",
  title: "Remove a repository",
  description:
    "Use this when a repository should be removed from the organization and from every app. Its fix run history is deleted.",
  kind: "write",
  destructive: true,
  input: z.object({ repositoryId: repositoryRef }),
  output: z.object({ removed: z.string() }),
  async run(ctx, { repositoryId }) {
    const found = await findRepository(ctx, repositoryId)
    if (!found.ok) return found
    const running = await ctx.db.fixRun.count({
      where: { repoId: repositoryId, state: { in: [...ACTIVE_FIX] } },
    })
    const onPulls = await ctx.db.pullRun.count({
      where: { repoId: repositoryId, state: { in: PULL_BUSY } },
    })
    // Those in line only go with it: their issues are triaged elsewhere.
    const triaging = await ctx.db.triageSession.count({
      where: { repoId: repositoryId, state: { in: TRIAGE_BUSY } },
    })
    if (running > 0 || onPulls > 0 || triaging > 0) {
      return fail("CONFLICT", forgeErrors.fixRunning)
    }
    await endPaused(ctx.db, { repoId: repositoryId }, ctx.now)
    await ctx.db.repo.delete({ where: { id: repositoryId } })
    return ok({ removed: repositoryId })
  },
})

export const checkRepositoryAccess = defineAction({
  name: "check_repository_access",
  title: "Check repository access",
  description:
    "Use this when a repository does not sync or fix, to see which permissions are missing.",
  kind: "read",
  openWorld: true,
  input: z.object({ repositoryId: repositoryRef }),
  output: z.object({
    defaultBranch: z.string(),
    missing: z.array(z.string()),
    note: z
      .string()
      .nullable()
      .describe(
        "What does not work without a permission that only one thing needs.",
      ),
  }),
  async run(ctx, { repositoryId }) {
    const found = await findRepository(ctx, repositoryId)
    if (!found.ok) return found
    const forge = await forgeFor(ctx.db, repositoryId)
    if (!forge.ok) return forge
    const access = await forge.forge.verifyAccess(forge.repo)
    if (!access.ok) return access
    return ok({
      defaultBranch: access.defaultBranch,
      missing: access.missing,
      note: withoutPermissions(access.missing),
    })
  },
})

export const checkGithubApp = defineAction({
  name: "check_github_app",
  title: "Check the GitHub App's setup",
  description:
    "Use this when GitHub should reach Kaido faster, something from GitHub does not arrive, or you want to know whether the install's GitHub App is set up as Kaido needs it. It asks GitHub for the App's events and permissions, and says what is missing and what that costs. GitHub has no way for Kaido to change them: give the App's owner page, where they tick the missing events and set the missing permissions, and save. A permission that was added also has to be accepted by each account that has the App; check_repository_access says whether that is done.",
  kind: "read",
  openWorld: true,
  input: z.object({}),
  output: z.object({
    app: z.string().describe("The App's name on GitHub."),
    complete: z.boolean().describe("Nothing is missing."),
    missing: z.array(
      z.object({
        kind: z.enum(["event", "permission"]),
        name: z.string().describe("As GitHub's API has it."),
        label: z.string().describe("As its page on GitHub has it."),
        level: z
          .string()
          .nullable()
          .describe("read or write, for a permission."),
        cost: z.string().describe("What does not work without it."),
      }),
    ),
    page: z
      .string()
      .describe(
        "Permissions & events of the App on GitHub, or a page that leads there.",
      ),
  }),
  async run(ctx) {
    return checkGithubSetup(ctx.db)
  },
})

export const checkWorkflowPermission = defineAction({
  name: "check_workflow_permission",
  title: "Check for the Workflows permission",
  description:
    "Use this when a person says that they gave the GitHub App the Workflows permission (block in list_pull_requests, workflowPermission in get_fix_setup). It asks GitHub anew. Merges that waited for it go on: a person asked for them before.",
  kind: "write",
  idempotent: true,
  openWorld: true,
  input: z.object({ repositoryId: repositoryRef }),
  output: z.object({ allowed: z.boolean() }),
  async run(ctx, { repositoryId }) {
    const found = await findRepository(ctx, repositoryId)
    if (!found.ok) return found
    if (found.repo.connection.provider !== "github") {
      return fail("INVALID", forgeErrors.onlyGithub)
    }
    const grant = await refreshGrant(ctx.db, found.repo.connectionId, ctx.now)
    if (!grant.ok) return grant
    if (grant.workflows) await goOnPermitted(ctx.db, repositoryId, ctx.now)
    return ok({ allowed: grant.workflows })
  },
})

export const setForgeSync = defineAction({
  name: "set_forge_sync",
  title: "Set what a repository pulls in",
  description:
    "Use this when issues from a repository should start or stop coming in, for all the apps using it. Turning it on pulls in every open issue.",
  kind: "write",
  idempotent: true,
  input: z.object({
    repositoryId: repositoryRef,
    pullIssues: z
      .boolean()
      .optional()
      .describe(
        "Pull in new issues. Off: comments and edits on issues already in Kaido still come in, and fixes and pull requests keep working.",
      ),
    pullBotIssues: z
      .boolean()
      .optional()
      .describe("Pull in issues opened by bots."),
  }),
  output: z.object({ pullIssues: z.boolean(), pullBotIssues: z.boolean() }),
  async run(ctx, input) {
    const found = await findRepository(ctx, input.repositoryId)
    if (!found.ok) return found
    const turnedOn = input.pullIssues === true && !found.repo.pullIssues
    const repo = await ctx.db.repo.update({
      where: { id: found.repo.id },
      data: {
        pullIssues: input.pullIssues,
        pullBotIssues: input.pullBotIssues,
        ...(turnedOn ? { importedAt: null, importError: null } : {}),
      },
    })
    if (turnedOn) await queueImport(ctx.db, repo.id)
    return ok({
      pullIssues: repo.pullIssues,
      pullBotIssues: repo.pullBotIssues,
    })
  },
})

export const syncForgeNow = defineAction({
  name: "sync_forge_now",
  title: "Read repository issues now",
  description:
    "Use this when issues should be read now instead of waiting for a webhook or the poll.",
  kind: "write",
  openWorld: true,
  input: z.object({
    app: appRef.optional().describe("Every repository this app uses."),
    repositoryId: repositoryRef.optional().describe("One repository."),
  }),
  output: z.object({ repositories: z.number().int(), read: z.number().int() }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    let appId: string | undefined
    if (input.app) {
      const found = await findApp(ctx, input.app)
      if (!found.ok) return found
      appId = found.app.id
    }
    const repos = await ctx.db.repo.findMany({
      where: {
        orgId: org.orgId,
        id: input.repositoryId,
        ...(appId ? usedBy(appId) : {}),
      },
      include: { connection: { select: { provider: true } } },
    })
    if (input.repositoryId && repos.length === 0) {
      return fail("NOT_FOUND", forgeErrors.noRepo)
    }
    let read = 0
    for (const repo of repos) {
      const result = await syncRepo(ctx.db, repo, ctx.now)
      if (!result.ok) return result
      read += result.read
    }
    return ok({ repositories: repos.length, read })
  },
})

export const pushIssueToForge = defineAction({
  name: "push_issue_to_forge",
  title: "Create the repository issue",
  description:
    "Use this when a Kaido issue should also exist on its app's repository. Refused for a confidential issue.",
  kind: "write",
  idempotent: true,
  openWorld: true,
  input: z.object({
    issue: z.number().int().min(1).describe("The issue's number."),
  }),
  output: z.object({ url: z.string() }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const issue = await ctx.db.issue.findUnique({
      where: { orgId_number: { orgId: org.orgId, number: input.issue } },
    })
    if (!issue) return fail("NOT_FOUND", forgeErrors.noIssue)
    const result = await syncIssueToForge(ctx.db, issue.id)
    if (!result.ok) return result
    return result.url
      ? ok({ url: result.url })
      : fail("INVALID", forgeErrors.noRepo)
  },
})

export const actions: AnyAction[] = [
  listForgeConnections,
  connectForge,
  disconnectForge,
  listRepositories,
  listAvailableRepositories,
  addRepository,
  linkRepository,
  unlinkRepository,
  removeRepository,
  checkRepositoryAccess,
  checkGithubApp,
  checkWorkflowPermission,
  setForgeSync,
  syncForgeNow,
  pushIssueToForge,
]
