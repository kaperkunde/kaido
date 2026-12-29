import type { ForgeEvent } from "@/lib/core/contracts/forge"
import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { wakeRepo } from "@/lib/core/fix/queue"
import { markMainStale } from "@/lib/core/main/read"
import { markPullsStale } from "@/lib/core/pulls/read"
import { activeKey, PULL_BUSY } from "@/lib/core/pulls/store"
import { verifyBody } from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"
import type { Db } from "@/lib/db"
import type { ForgeConnection } from "@/lib/generated/prisma/client"
import { forgeErrors } from "@/lib/strings/forge"

import { forgejoAdapter, forgejoClient } from "./forgejo/adapter"
import { parseForgejoEvent } from "./forgejo/events"
import { parseGithubEvent, type GithubPayload } from "./github/events"
import { refreshGrant } from "./grant"
import {
  handleForgeComment,
  handleForgeIssue,
  handlePullComment,
  knowsForgeIssue,
  type InletRepo,
} from "./inlet"

/**
 * A delivery from a forge. The signature is the only authentication, and it is
 * checked on the raw body before anything is read from it.
 */

export type WebhookInput = {
  provider: "github" | "forgejo"
  headers: Headers
  rawBody: string
  /** Forgejo: the connection named in the webhook's address. */
  connectionId?: string | null
  now?: Date
}

export type WebhookAnswer = { status: 202 | 400 | 401 }

const ACCEPTED: WebhookAnswer = { status: 202 }
const REFUSED: WebhookAnswer = { status: 401 }

/** One `payload` field and nothing a JSON body would have to hold. */
const FORM_BODY = /^payload=[^&={}"\s]*$/

function parseBody(headers: Headers, rawBody: string): unknown {
  // The header is not signed, so it cannot say alone how to read the body.
  const form =
    headers
      .get("content-type")
      ?.startsWith("application/x-www-form-urlencoded") &&
    FORM_BODY.test(rawBody)
  try {
    return JSON.parse(
      form ? (new URLSearchParams(rawBody).get("payload") ?? "") : rawBody,
    )
  } catch {
    return undefined
  }
}

const isDuplicate = (error: unknown) =>
  (error as { code?: unknown }).code === "P2002"

/** Runs `work` unless this connection already had this delivery. */
async function once(
  db: Db,
  connectionId: string,
  delivery: { id: string; event: string },
  work: () => Promise<void>,
): Promise<void> {
  const key = { connectionId, id: delivery.id }
  try {
    await db.forgeDelivery.create({
      data: { ...key, event: delivery.event },
    })
  } catch (error) {
    if (isDuplicate(error)) return
    throw error
  }
  try {
    await work()
  } catch (error) {
    // Let the forge deliver it again.
    await db.forgeDelivery.delete({ where: { connectionId_id: key } })
    throw error
  }
}

async function apply(
  db: Db,
  repo: InletRepo,
  event: ForgeEvent,
  now: Date,
): Promise<void> {
  if (event.type === "issue") {
    await handleForgeIssue(db, repo, event.action, event.issue, now, {
      delivery: event.delivery,
    })
  } else if (event.type === "issue_comment") {
    // A comment can be handled before its issue is stored, and what it says
    // about a reply must not be lost. Read it as a poll would, so every rule
    // on what is pulled in holds; "opened" may still arrive and vouch.
    if (event.pull) {
      await handlePullComment(db, repo, event.issueNumber, event.comment, now)
      return
    }
    if (
      event.issue &&
      !(await knowsForgeIssue(db, repo.id, event.issueNumber))
    ) {
      await handleForgeIssue(db, repo, "polled", event.issue, now)
    }
    await handleForgeComment(db, repo, event.issueNumber, event.comment, now)
  } else {
    // The stored list of open pull requests is old now.
    await markPullsStale(db, repo.id, now)
    if (event.type === "checks_finished") {
      await markMainStale(db, repo.id, now, event.branches)
    }
    if (event.type === "pull_request_closed" && event.merged) {
      await markMainStale(db, repo.id, now)
      await pullRequestMerged(db, { repoId: repo.id, prNumber: event.number })
    }
    if (event.type === "pull_request_closed") {
      // Its session has nothing left to do. The repository's own pass ends it:
      // that never comes between a close by Kaido and the reason for it.
      const working = await db.pullRun.count({
        where: {
          activeKey: activeKey(repo.id, event.number),
          state: { in: PULL_BUSY },
        },
      })
      if (working > 0) await wakeRepo(db, repo.id, "pull request closed")
    }
  }
}

async function dispatch(
  db: Db,
  connections: ForgeConnection[],
  event: ForgeEvent,
  name: string,
  now: Date,
): Promise<void> {
  for (const connection of connections) {
    const repos = await db.repo.findMany({
      where: {
        connectionId: connection.id,
        fullName: { equals: event.repo, mode: "insensitive" },
      },
      include: { connection: { select: { provider: true } } },
    })
    if (repos.length === 0) continue
    await once(
      db,
      connection.id,
      { id: event.deliveryId, event: name },
      async () => {
        for (const repo of repos) {
          await apply(db, repo, event, now)
          await db.repo.updateMany({
            where: { id: repo.id, syncState: { not: "webhook" } },
            data: { syncState: "webhook", syncError: null },
          })
        }
      },
    )
  }
}

/**
 * The App was removed from an account, or from repositories on it, or an owner
 * accepted new permissions.
 */
async function installationChanged(
  db: Db,
  event: string,
  payload: GithubPayload,
  connections: ForgeConnection[],
  now: Date,
): Promise<void> {
  const where = { connectionId: { in: connections.map((c) => c.id) } }
  const mark = (error: string | null, names?: { full_name: string }[]) =>
    db.repo.updateMany({
      where: {
        ...where,
        ...(names
          ? {
              OR: names.map((repo) => ({
                fullName: {
                  equals: repo.full_name,
                  mode: "insensitive" as const,
                },
              })),
            }
          : {}),
      },
      data: error
        ? { syncState: "error", syncError: error }
        : { syncState: "webhook", syncError: null },
    })

  if (event === "installation") {
    if (payload.action === "deleted" || payload.action === "suspend") {
      await mark(forgeErrors.uninstalled)
    } else if (payload.action === "unsuspend") {
      await mark(null)
    } else if (payload.action === "new_permissions_accepted") {
      // One that fails is asked again by the scheduler.
      for (const { id } of connections) await refreshGrant(db, id, now)
    }
    return
  }
  const { repositories_removed: removed, repositories_added: added } = payload
  if (removed?.length) await mark(forgeErrors.noAccess, removed)
  if (added?.length) await mark(null, added)
}

async function github(db: Db, input: WebhookInput): Promise<WebhookAnswer> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  if (!app) return REFUSED
  const secret = secretBox("github-app:webhook-secret").open(
    app.webhookSecretBox,
  )
  const signature = input.headers.get("x-hub-signature-256")
  if (!verifyBody(secret, input.rawBody, signature)) return REFUSED
  const body = parseBody(input.headers, input.rawBody)
  if (!body || typeof body !== "object") return { status: 400 }

  const payload = body as GithubPayload
  const installationId = payload.installation?.id
  if (!installationId) return ACCEPTED
  // One installation can serve several organizations.
  const connections = await db.forgeConnection.findMany({
    where: { provider: "github", installationId: String(installationId) },
  })
  const name = input.headers.get("x-github-event") ?? ""
  if (name === "installation" || name === "installation_repositories") {
    await installationChanged(
      db,
      name,
      payload,
      connections,
      input.now ?? new Date(),
    )
    return ACCEPTED
  }
  const event = parseGithubEvent(input.headers, body)
  if (event) {
    await dispatch(db, connections, event, name, input.now ?? new Date())
  }
  return ACCEPTED
}

async function forgejo(db: Db, input: WebhookInput): Promise<WebhookAnswer> {
  const connection = input.connectionId
    ? await db.forgeConnection.findUnique({
        where: { id: input.connectionId },
      })
    : null
  if (connection?.provider !== "forgejo" || !connection.webhookSecretBox) {
    return REFUSED
  }
  const secret = secretBox(`forge-webhook:${connection.id}`).open(
    connection.webhookSecretBox,
  )
  const verifier = forgejoAdapter(forgejoClient("http://unused", ""))
  if (!verifier.verifyWebhook(input.headers, input.rawBody, secret)) {
    return REFUSED
  }
  const body = parseBody(input.headers, input.rawBody)
  if (!body || typeof body !== "object") return { status: 400 }
  const event = parseForgejoEvent(input.headers, body)
  if (event) {
    await dispatch(db, [connection], event, event.type, input.now ?? new Date())
  }
  return ACCEPTED
}

export function handleForgeWebhook(
  db: Db,
  input: WebhookInput,
): Promise<WebhookAnswer> {
  return input.provider === "github" ? github(db, input) : forgejo(db, input)
}
