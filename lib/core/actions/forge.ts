import { randomUUID } from "node:crypto"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import {
  defineAction,
  requireOrg,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { adapterFor, forgeFor } from "@/lib/core/forge/adapters"
import { forgejoClient } from "@/lib/core/forge/forgejo/adapter"
import { listInstallations } from "@/lib/core/forge/github/app"
import { forgeRequest } from "@/lib/core/forge/http"
import { syncIssueToForge } from "@/lib/core/forge/outlet"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import {
  connectInstallation,
  installUrl,
  publicUrlProblem,
  startManifest,
} from "@/lib/core/forge/setup"
import { syncRepo } from "@/lib/core/forge/sync"
import { newSigningSecret } from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"
import { absolute, paths } from "@/lib/core/urls"
import { forgeErrors } from "@/lib/strings/forge"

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
  .describe("A linked repository's id, from list_repositories.")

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
    where: { id, app: { orgId: org.orgId } },
    include: { app: true, connection: true },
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
    "Use this when a forge connection with no linked repositories should be removed.",
  kind: "write",
  destructive: true,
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

export const listRepositories = defineAction({
  name: "list_repositories",
  title: "List repositories",
  description:
    "Use this when you need the linked repositories, their ids or their sync state.",
  kind: "read",
  input: z.object({ app: appRef.optional() }),
  output: z.object({
    repositories: z.array(
      z.object({
        id: z.string(),
        app: z.string(),
        provider,
        fullName: z.string(),
        url: z.string().nullable(),
        sync: z.enum(["none", "webhook", "polling", "error"]),
        error: z.string().nullable(),
        syncedAt: z.string().nullable(),
        fixing: z.boolean(),
        fixingAvailable: z.boolean(),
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
        where: { app: { orgId: org.orgId }, appId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { app: true, connection: true },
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
          app: row.app.slug,
          provider: kind,
          fullName: row.fullName,
          url: web ? `${web}/${row.fullName}` : null,
          sync: row.syncState,
          error: row.syncError,
          syncedAt: row.syncedAt?.toISOString() ?? null,
          fixing: kind === "github" && row.fixingEnabled,
          fixingAvailable: kind === "github",
        }
      }),
    })
  },
})

export const listAvailableRepositories = defineAction({
  name: "list_available_repositories",
  title: "List repositories to link",
  description:
    "Use this when you need to know which repositories a forge connection can reach, before link_repository.",
  kind: "read",
  openWorld: true,
  input: z.object({ connectionId: connectionRef }),
  output: z.object({
    repositories: z.array(
      z.object({
        fullName: z.string(),
        private: z.boolean(),
        /** The apps it is linked to; link_repository may refuse those. */
        linked: z.array(
          z.object({
            appId: z.string(),
            app: z.string(),
            sameConnection: z.boolean(),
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
        where: { app: { orgId: org.orgId } },
        include: { app: true },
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
          linked: rows
            .filter(
              (row) =>
                row.fullName.toLowerCase() === found.fullName.toLowerCase(),
            )
            .map((row) => ({
              appId: row.appId,
              app: row.app.slug,
              sameConnection: row.connectionId === connection.id,
            })),
        })),
      truncated: listed.truncated,
      accessUrl: github ? `${github.htmlUrl}/installations/new` : null,
    })
  },
})

export const linkRepository = defineAction({
  name: "link_repository",
  title: "Link a repository",
  description:
    "Use this when an app should pull issues from, and later fix, a repository on a connected forge.",
  kind: "write",
  openWorld: true,
  input: z.object({
    app: appRef,
    connectionId: connectionRef,
    repository: z
      .string()
      .max(201)
      .describe('The repository, as "owner/name".'),
  }),
  output: z.object({
    repositoryId: z.string(),
    sync: z.enum(["webhook", "polling"]),
    /** Permissions the connection lacks. */
    missing: z.array(z.string()),
  }),
  async run(ctx, input) {
    const found = await findApp(ctx, input.app)
    if (!found.ok) return found
    const { app } = found
    const fullName = parseRepoName(input.repository)
    if (!fullName) {
      return fail("INVALID", forgeErrors.repoName, { field: "repository" })
    }
    const connection = await ctx.db.forgeConnection.findFirst({
      where: { id: input.connectionId, orgId: app.orgId },
    })
    if (!connection) return fail("NOT_FOUND", forgeErrors.noConnection)
    const same = { equals: fullName, mode: "insensitive" as const }
    const linked = await ctx.db.repo.findFirst({
      where: {
        fullName: same,
        OR: [{ appId: app.id }, { connectionId: connection.id }],
      },
    })
    if (linked) {
      return fail("CONFLICT", forgeErrors.alreadyLinked, {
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
        appId: app.id,
        connectionId: connection.id,
        fullName,
        baseBranch: access.defaultBranch,
        syncState: sync,
        syncError: webhook.error,
        webhookExternalId: webhook.externalId,
        createdAt: ctx.now,
      },
    })
    return ok({ repositoryId: repo.id, sync, missing: access.missing })
  },
})

export const unlinkRepository = defineAction({
  name: "unlink_repository",
  title: "Unlink a repository",
  description:
    "Use this when a repository should be removed from its app. Its fix run history is deleted.",
  kind: "write",
  destructive: true,
  input: z.object({ repositoryId: repositoryRef }),
  output: z.object({ removed: z.string() }),
  async run(ctx, { repositoryId }) {
    const found = await findRepository(ctx, repositoryId)
    if (!found.ok) return found
    const running = await ctx.db.fixRun.count({
      where: {
        repoId: repositoryId,
        state: {
          in: [
            "queued",
            "starting",
            "session_running",
            "blocked",
            "branch_pushed",
            "pr_open",
            "waiting_ci",
          ],
        },
      },
    })
    if (running > 0) return fail("CONFLICT", forgeErrors.fixRunning)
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
    })
  },
})

export const setForgeSync = defineAction({
  name: "set_forge_sync",
  title: "Set forge sync",
  description:
    "Use this when an app should start or stop pushing its issues to the forge, or pulling in bot issues.",
  kind: "write",
  idempotent: true,
  input: z.object({
    app: appRef,
    pushIssues: z
      .boolean()
      .optional()
      .describe("Create a forge issue for each new reviewed Kaido issue."),
    pullBotIssues: z
      .boolean()
      .optional()
      .describe("Pull in issues opened by bots."),
  }),
  output: z.object({ pushIssues: z.boolean(), pullBotIssues: z.boolean() }),
  async run(ctx, input) {
    const found = await findApp(ctx, input.app)
    if (!found.ok) return found
    const app = await ctx.db.app.update({
      where: { id: found.app.id },
      data: {
        pushIssuesToForge: input.pushIssues,
        pullBotIssues: input.pullBotIssues,
      },
    })
    return ok({
      pushIssues: app.pushIssuesToForge,
      pullBotIssues: app.pullBotIssues,
    })
  },
})

export const syncForgeNow = defineAction({
  name: "sync_forge_now",
  title: "Sync forge issues now",
  description:
    "Use this when forge issues should be read now instead of waiting for a webhook or the poll.",
  kind: "write",
  openWorld: true,
  input: z.object({ app: appRef }),
  output: z.object({ repositories: z.number().int(), read: z.number().int() }),
  async run(ctx, input) {
    const found = await findApp(ctx, input.app)
    if (!found.ok) return found
    const repos = await ctx.db.repo.findMany({
      where: { appId: found.app.id },
      include: { app: true },
    })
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
  title: "Create the forge issue",
  description:
    "Use this when a Kaido issue should also exist on its repository's forge.",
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
  linkRepository,
  unlinkRepository,
  checkRepositoryAccess,
  setForgeSync,
  syncForgeNow,
  pushIssueToForge,
]
