import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { IngestInput, IngestResult } from "@/lib/core/contracts/seams"
import { nextIssueNumber } from "@/lib/core/counters"
import {
  embedSafely,
  rememberFingerprint,
  type Embedded,
} from "@/lib/core/embeddings/safe"
import { notifyWatchers } from "@/lib/core/notify"
import { countCollapsed } from "@/lib/core/reporters/flood"
import { hashToken } from "@/lib/core/security/tokens"
import { addressOf, heardOn, listedEntries } from "@/lib/core/trust/evaluate"
import { textHash, TRUSTED_TEXT_MAX } from "@/lib/core/trust/text"
import {
  copyReportEmbedding,
  setIssueEmbedding,
  setReportEmbedding,
} from "@/lib/core/vectors"
import type { Db, DbTx } from "@/lib/db"
import { forgeNames } from "@/lib/strings/forge"
import { trustActivity, trustErrors } from "@/lib/strings/trust"
import type {
  App,
  Issue,
  Prisma,
  Report,
  Reporter,
  TrustLevel,
  WatcherChannel,
} from "@/lib/generated/prisma/client"

import { exactIssue } from "./exact"
import { cleanLogs, keepLogs } from "./logs"
import { nearestIssue } from "./match"

const NOT_ACCEPTED = "This app does not accept reports at that trust level."
const BLOCKED = "This reporter is blocked."
const NO_ISSUE = "That issue does not exist."
const KEY_REUSED =
  "That Idempotency-Key was used for another report. Use a new one."

/** Postgres stores no NUL character. */
const clean = (value: string) => value.replaceAll("\u0000", "")

const cleanMetadata = (
  metadata: IngestInput["metadata"],
): Prisma.InputJsonObject | undefined =>
  metadata
    ? Object.fromEntries(
        Object.entries(metadata).map(([key, value]) => [
          clean(key),
          typeof value === "string" ? clean(value) : value,
        ]),
      )
    : undefined

const emailOf = (input: IngestInput) =>
  clean(input.reporter.email?.trim().toLowerCase() ?? "") || null

function externalIdFor(input: IngestInput): string {
  const { externalId, forgeLogin } = input.reporter
  const email = emailOf(input)
  if (externalId) return clean(externalId)
  if (forgeLogin) return clean(`forge:${forgeLogin}`)
  if (email) return `email:${email}`
  return `anon:${input.ipHash ?? hashToken(input.text).slice(0, 16)}`
}

function trustFor(input: IngestInput): TrustLevel {
  if (input.channel === "forge") return "forge_account"
  // A signed-in admin, or the address an admin says a report came from.
  if (input.channel === "admin") return "verified_email"
  if (input.channel === "fixer") return "anonymous"
  const { emailTrusted, emailConfirmed } = input.reporter
  if (!emailOf(input)) return "anonymous"
  return emailTrusted || emailConfirmed ? "verified_email" : "unverified_email"
}

/** How this reporter hears about the issue. Anonymous ones never do. */
function channelFor(
  app: App,
  input: IngestInput,
  trust: TrustLevel,
): WatcherChannel {
  if (input.channel === "forge") return "forge"
  // They watch their own requests in Kaido.
  if (input.channel === "admin" && input.admin) return "none"
  if (trust === "anonymous") return "none"
  if (input.channel === "api") return app.webhookUrl ? "webhook" : "none"
  return input.reporter.emailConfirmed ? "email" : "none"
}

function upsertReporter(
  tx: DbTx,
  app: App,
  input: IngestInput,
  trust: TrustLevel,
  now: Date,
) {
  const externalId = externalIdFor(input)
  const email = emailOf(input)
  const forgeLogin = input.reporter.forgeLogin ?? null
  const verified = input.reporter.emailConfirmed ? now : undefined
  return tx.reporter
    .findUnique({ where: { appId_externalId: { appId: app.id, externalId } } })
    .then((found) => {
      // An unconfirmed submission does not lower a confirmed address.
      const keepTrust = found?.emailVerifiedAt && found.email === email
      return tx.reporter.upsert({
        where: { appId_externalId: { appId: app.id, externalId } },
        create: {
          appId: app.id,
          externalId,
          email,
          emailVerifiedAt: verified,
          forgeLogin,
          trust,
          reportCount: 1,
          createdAt: now,
          lastSeenAt: now,
        },
        update: {
          ...(email ? { email } : {}),
          ...(email && found?.email !== email
            ? { emailVerifiedAt: verified ?? null }
            : { emailVerifiedAt: verified }),
          ...(forgeLogin ? { forgeLogin } : {}),
          ...(keepTrust ? {} : { trust }),
          reportCount: { increment: 1 },
          lastSeenAt: now,
        },
      })
    })
}

/** True when the reporter was not watching before. */
async function watch(
  tx: DbTx,
  issueId: string,
  reporterId: string,
  channel: WatcherChannel,
  now: Date,
): Promise<boolean> {
  const found = await tx.watcher.findUnique({
    where: { issueId_reporterId: { issueId, reporterId } },
  })
  if (!found) {
    await tx.watcher.create({
      data: { issueId, reporterId, channel, createdAt: now },
    })
    return true
  }
  if (found.channel === "none" && channel !== "none") {
    await tx.watcher.update({ where: { id: found.id }, data: { channel } })
  }
  return false
}

/** One report at a time per app, so that copies sent together still merge. */
export async function lockApp(tx: DbTx, appId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`intake:${appId}`}, 0))`
}

const TRANSACTION = { maxWait: 15_000, timeout: 20_000 }

type Placed = {
  report: Report
  issue: Issue
  outcome: "new" | "merged" | "maybe_duplicate"
  /** A reporter to tell that their report joined the issue. */
  tell: string | null
}

/** Matches a stored report against the app's issues and attaches it. */
async function place(
  tx: DbTx,
  {
    app,
    report,
    reporter,
    channel,
    embedded,
    forge,
    undecided,
    routing,
    ownIssue,
    filedBy,
    confidential = false,
    now,
  }: {
    app: App
    report: Report
    reporter: Reporter
    channel: WatcherChannel
    embedded: Embedded | null
    forge?: IngestInput["forge"]
    undecided?: IngestInput["appUndecided"]
    routing?: boolean
    /** Never merged into another issue, only flagged as maybe the same. */
    ownIssue?: boolean
    filedBy?: string
    confidential?: boolean
    now: Date
  },
): Promise<Placed> {
  // Which app comes before matching: that works per app.
  const matching = !undecided && !routing
  // The same text needs no model, and no threshold.
  const exact = matching
    ? await exactIssue(tx, { appId: app.id, text: report.text, now })
    : null
  const match = exact
    ? { issueId: exact.issueId, similarity: 1 }
    : embedded && matching
      ? await nearestIssue(tx, {
          appId: app.id,
          vector: embedded.vector,
          provider: embedded.provider,
          now,
        })
      : null
  // Copies of a closed issue join it, but a fixer tells of what it met now.
  const closed =
    report.channel === "fixer" &&
    match !== null &&
    (await tx.issue.count({
      where: { id: match.issueId, status: "closed" },
    })) > 0
  const merged =
    !ownIssue &&
    !closed &&
    match !== null &&
    (exact !== null || match.similarity >= app.dedupeHigh)
  const maybe =
    match !== null &&
    !merged &&
    (exact !== null || match.similarity >= app.dedupeLow)

  let issue: Issue
  if (merged) {
    issue = await tx.issue.update({
      where: { id: match.issueId },
      data: { reportCount: { increment: 1 }, lastReportAt: now },
    })
  } else {
    issue = await tx.issue.create({
      data: {
        orgId: app.orgId,
        appId: app.id,
        number: await nextIssueNumber(tx, app.orgId),
        maybeDuplicateOfId: maybe ? match.issueId : null,
        confidential,
        ...(undecided
          ? {
              status: "waiting_review" as const,
              appUndecided: true,
              appSuggestedId: undecided.suggestedAppId,
              appReason: undecided.reason,
            }
          : {}),
        ...(routing ? { appUndecided: true, appRouting: true } : {}),
        reportCount: 1,
        lastReportAt: now,
        createdAt: now,
      },
    })
    if (embedded) {
      await setIssueEmbedding(tx, issue.id, embedded.vector, embedded.provider)
    }
    const host = forge
      ? await tx.repo.findUniqueOrThrow({
          where: { id: forge.repoId },
          select: { connection: { select: { provider: true } } },
        })
      : null
    const source = host ? forgeNames[host.connection.provider] : report.channel
    await tx.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "created",
        body: filedBy ?? `From ${source} report`,
        createdAt: now,
      },
    })
  }
  if (forge && !issue.forgeNumber) {
    issue = await tx.issue.update({
      where: { id: issue.id },
      data: {
        forgeRepoId: forge.repoId,
        forgeNumber: forge.issueNumber,
        forgeUrl: forge.url,
      },
    })
  }
  if (exact && !embedded) {
    await copyReportEmbedding(tx, exact.reportId, report.id)
  }
  const updated = await tx.report.update({
    where: { id: report.id },
    data: {
      issueId: issue.id,
      mergeKind: merged ? "auto_merged" : maybe ? "maybe" : "new",
      similarity: match && (merged || maybe) ? match.similarity : null,
    },
  })
  const joined = await watch(tx, issue.id, reporter.id, channel, now)
  if (merged) await countCollapsed(tx, reporter, now)
  return {
    report: updated,
    issue,
    outcome: merged ? "merged" : maybe ? "maybe_duplicate" : "new",
    tell: merged && joined ? reporter.id : null,
  }
}

/** After the report is stored: the notice and the model's fingerprint. */
async function afterPlacing(
  db: Db,
  placed: Placed,
  embedded: Embedded | null,
): Promise<void> {
  try {
    if (embedded) await rememberFingerprint(db, embedded.provider)
    if (placed.tell) {
      await notifyWatchers(db, {
        issueId: placed.issue.id,
        kind: "merged",
        body: `We've added this to #${placed.issue.number}.`,
        reporterIds: [placed.tell],
      })
    }
  } catch (error) {
    // The report is stored; failing now would have the sender send it again.
    console.error("[intake] after storing a report", error)
  }
}

async function alreadyReceived(
  db: DbTx,
  forge: NonNullable<IngestInput["forge"]>,
): Promise<IngestResult | null> {
  const found = await db.report.findUnique({
    where: { repoId_forgeRef: { repoId: forge.repoId, forgeRef: forge.ref } },
    include: { issue: true },
  })
  if (!found) return null
  const { issue, ...report } = found
  return { report, issue, outcome: "already_received" }
}

/**
 * The report an app sends again because it never saw the answer. The same key
 * with other words or another reporter is a mistake, and must not lose them.
 * Who sends one without a key or an address is known by their network alone,
 * which can change between two tries.
 */
async function sentBefore(
  db: DbTx,
  {
    appId,
    sendKeyHash,
    text,
    externalId,
    nameless,
  }: {
    appId: string
    sendKeyHash: string
    text: string
    externalId: string
    nameless: boolean
  },
): Promise<Result<IngestResult> | null> {
  const found = await db.report.findFirst({
    where: { appId, sendKeyHash },
    include: { issue: true, reporter: { select: { externalId: true } } },
  })
  if (!found) return null
  const { issue, reporter, ...report } = found
  const sameSender =
    reporter.externalId === externalId ||
    (nameless && report.keyless && report.trust === "anonymous")
  return report.text === text && sameSender
    ? ok({ report, issue, outcome: "already_received" as const })
    : fail("CONFLICT", KEY_REUSED)
}

/** The issue a forge's issue number stands for, if Kaido knows it. */
async function issueForForge(
  db: Db,
  forge: NonNullable<IngestInput["forge"]>,
): Promise<Issue | null> {
  const linked = await db.issue.findUnique({
    where: {
      forgeRepoId_forgeNumber: {
        forgeRepoId: forge.repoId,
        forgeNumber: forge.issueNumber,
      },
    },
  })
  if (linked) return linked
  // A forge issue that was merged into an issue linked elsewhere.
  const first = await db.report.findUnique({
    where: {
      repoId_forgeRef: {
        repoId: forge.repoId,
        forgeRef: `issue:${forge.issueNumber}`,
      },
    },
    include: { issue: true },
  })
  return first?.issue ?? null
}

/**
 * Stage 1 for every channel: store the report and attach it to an issue.
 * Checks the app's accepted trust levels and blocked reporters; callers do
 * their own rate limiting. A reply (`issueNumber`, or a forge comment on a
 * known issue) is never held for confirmation.
 */
export async function ingestReport(
  db: Db,
  input: IngestInput,
): Promise<Result<IngestResult>> {
  const app = await db.app.findUnique({ where: { id: input.appId } })
  if (!app || app.archivedAt) {
    return fail("NOT_FOUND", "That app does not exist.")
  }
  const text = clean(input.text)
  if (!text.trim()) {
    return fail("INVALID", "The report is empty.", { field: "text" })
  }
  const now = input.now ?? new Date()
  const { forge } = input

  if (forge) {
    const link = await db.appRepo.findUnique({
      where: { appId_repoId: { appId: app.id, repoId: forge.repoId } },
    })
    if (!link) {
      return fail("NOT_FOUND", "That repository is not linked to the app.")
    }
    const seen = await alreadyReceived(db, forge)
    if (seen) return ok(seen)
  }

  const externalId = externalIdFor(input)
  const again = input.sendKey
    ? {
        appId: app.id,
        sendKeyHash: hashToken(input.sendKey),
        text,
        externalId,
        nameless: input.keyless === true && !emailOf(input),
      }
    : null
  if (again) {
    const seen = await sentBefore(db, again)
    if (seen) return seen
  }

  let replyTo: Issue | null = null
  if (input.issueNumber) {
    replyTo = await db.issue.findUnique({
      where: {
        orgId_number: { orgId: app.orgId, number: input.issueNumber },
      },
    })
    if (
      replyTo?.appId !== app.id ||
      // Numbers can be guessed, and who replies gets the issue's news.
      (replyTo.confidential && input.channel === "api")
    ) {
      return fail("NOT_FOUND", NO_ISSUE, { field: "issueId" })
    }
  } else if (forge) {
    replyTo = await issueForForge(db, forge)
  }

  const held = Boolean(input.holdForConfirmation) && !replyTo
  const trust = trustFor(input)
  const vouchedFor = input.channel === "api" ? input.vouchedKeyId : undefined
  const vouchedKeyId =
    vouchedFor && !replyTo && text.length <= TRUSTED_TEXT_MAX
      ? vouchedFor
      : null
  const accepted =
    // Also what is not trusted for it, such as their reply: no stranger.
    vouchedFor !== undefined ||
    input.channel === "forge" ||
    input.channel === "admin" ||
    // Kaido files it: no stranger, and trusted no more for that.
    input.channel === "fixer" ||
    app.acceptedTrust.includes(trust) ||
    // A held report may still become a verified one.
    (held && app.acceptedTrust.includes("verified_email"))
  if (!accepted) return fail("FORBIDDEN", NOT_ACCEPTED)

  // Kaido names admins' own requests this way, and nobody else may.
  if (
    (input.channel !== "admin" && /^admin:/i.test(externalId)) ||
    (input.channel !== "fixer" && /^kaido:fixer$/i.test(externalId))
  ) {
    return fail("INVALID", trustErrors.reservedId, { field: "reporter" })
  }
  const known = await db.reporter.findUnique({
    where: { appId_externalId: { appId: app.id, externalId } },
  })
  // Held without a key, it is refused when it is confirmed (confirmReport).
  if (known?.blockedAt && !(held && input.keyless)) {
    return fail("FORBIDDEN", BLOCKED)
  }

  const channel = channelFor(app, input, trust)
  const { author, admin } = input
  // A trusted request keeps its own issue: merged into another, it could land
  // on one that is closed, or be lost among somebody else's words. What is
  // confidential would land where others follow.
  const ownIssue =
    input.confidential === true ||
    (input.channel === "admin" && admin !== undefined) ||
    vouchedKeyId !== null ||
    Boolean(
      author?.vouched &&
      author.id &&
      (
        await listedEntries(
          db,
          { orgId: app.orgId, appId: app.id },
          { githubIds: [author.id] },
        )
      ).length > 0,
    )
  const filedBy = admin
    ? trustActivity.filed(admin.name, admin.throughMcp)
    : input.filedBy

  // A copy of a report the app already has needs no model: it joins that
  // issue in `place`, which looks again under the lock.
  const copy =
    !held &&
    !replyTo &&
    !ownIssue &&
    // One that is met again after it was closed becomes an issue of its own.
    input.channel !== "fixer" &&
    !input.appUndecided &&
    !input.appRouting &&
    (await exactIssue(db, { appId: app.id, text, now })) !== null
  // Outside the transaction: it is a call to another service.
  const embedded = held || replyTo || copy ? null : await embedSafely(text)

  const data = {
    appId: app.id,
    repoId: forge?.repoId ?? null,
    forgeRef: forge?.ref ?? null,
    channel: input.channel,
    trust,
    text,
    metadata: cleanMetadata(input.metadata),
    ipHash: input.ipHash ?? null,
    sendKeyHash: again?.sendKeyHash ?? null,
    keyless: input.keyless ?? false,
    createdAt: now,
    ...(vouchedKeyId ? { vouchedKeyId, vouchedHash: textHash(text) } : {}),
    ...(input.channel === "forge" && author
      ? {
          authorId: author.id ?? null,
          authorLogin: clean(author.login),
          authorAssociation: author.association
            ? clean(author.association)
            : null,
          postedVia: author.viaApp ? clean(`app:${author.viaApp}`) : null,
          vouchedHash: author.vouched && author.id ? textHash(text) : null,
          openedAt: author.vouched ? (author.openedAt ?? null) : null,
          editedByOtherAt: author.editedByOther ? now : null,
        }
      : {}),
    ...(input.channel === "admin" && admin
      ? {
          adminId: admin.id,
          authorLogin: clean(admin.name),
          postedVia: admin.throughMcp ? "mcp" : null,
        }
      : {}),
  }

  const logs = cleanLogs(input.logs ?? [])

  // Only who asked answers for a trusted request.
  const heard = replyTo && (await heardOn(db, replyTo))

  const stored = await db.$transaction(async (tx) => {
    await lockApp(tx, app.id)
    if (forge) {
      const seen = await alreadyReceived(tx, forge)
      if (seen) return { done: ok(seen) }
    }
    if (again) {
      // Both may have been on their way at once.
      const seen = await sentBefore(tx, again)
      if (seen) return { done: seen }
    }
    const reporter = await upsertReporter(tx, app, input, trust, now)

    if (held) {
      const report = await tx.report.create({
        data: { ...data, reporterId: reporter.id, pendingEmail: true },
      })
      await keepLogs(tx, report, logs, now)
      return { done: ok({ report, issue: null, outcome: "held" as const }) }
    }

    if (replyTo) {
      const report = await tx.report.create({
        data: {
          ...data,
          reporterId: reporter.id,
          issueId: replyTo.id,
          kind: "reply",
        },
      })
      await keepLogs(tx, report, logs, now)
      // A reply is not trusted, so a person reads it before anything merges.
      await tx.report.updateMany({
        where: {
          issueId: replyTo.id,
          reporterId: reporter.id,
          vouchedKeyId: { not: null },
          repliedAt: null,
        },
        data: { repliedAt: now },
      })
      // The fixer met it again; that answers no question.
      const waited =
        replyTo.status === "waiting_reporter" &&
        input.channel !== "fixer" &&
        (!heard || heard.includes(reporter.id))
      const issue = await tx.issue.update({
        where: { id: replyTo.id },
        data: {
          lastReportAt: now,
          ...(waited ? { status: "open", answeredAt: now } : {}),
        },
      })
      if (waited) {
        await tx.activityEntry.create({
          data: {
            issueId: issue.id,
            type: "status",
            body: "The reporter answered",
            createdAt: now,
          },
        })
      }
      await watch(tx, issue.id, reporter.id, channel, now)
      return { done: ok({ report, issue, outcome: "reply" as const }) }
    }

    const report = await tx.report.create({
      data: { ...data, reporterId: reporter.id, needsEmbedding: !embedded },
    })
    await keepLogs(tx, report, logs, now)
    if (embedded) {
      await setReportEmbedding(
        tx,
        report.id,
        embedded.vector,
        embedded.provider,
      )
    }
    return {
      placed: await place(tx, {
        app,
        report,
        reporter,
        channel,
        embedded,
        forge,
        undecided: input.appUndecided,
        routing: input.appRouting,
        ownIssue,
        filedBy,
        confidential: input.confidential,
        now,
      }),
    }
  }, TRANSACTION)

  if (!stored.placed) return stored.done
  // An imported issue joining another is not news to anyone.
  const quiet = input.metadata?.imported === true
  await afterPlacing(
    db,
    quiet ? { ...stored.placed, tell: null } : stored.placed,
    embedded,
  )
  const { report, issue, outcome } = stored.placed
  return ok({ report, issue, outcome })
}

/** Whether confirming this held report makes it a trusted request. */
async function willBeTrusted(
  db: Db,
  app: App,
  report: Pick<Report, "text" | "createdAt">,
  reporter: Reporter,
): Promise<boolean> {
  const email = addressOf(reporter.externalId)
  if (!email || report.text.length > TRUSTED_TEXT_MAX) return false
  const entries = await listedEntries(
    db,
    { orgId: app.orgId, appId: app.id },
    { emails: [email] },
  )
  return entries.some((entry) => entry.confirmedAt! <= report.createdAt)
}

/**
 * A held report's address was confirmed: trust is raised and the report
 * reaches an issue. Confirming twice answers "already_received".
 */
export async function confirmReport(
  db: Db,
  input: { reportId: string; now?: Date },
): Promise<Result<IngestResult>> {
  const found = await db.report.findUnique({
    where: { id: input.reportId },
    include: { issue: true, app: true, reporter: true },
  })
  if (!found) return fail("NOT_FOUND", "That report no longer exists.")
  const { issue, app, reporter, ...report } = found
  if (!report.pendingEmail) {
    return ok({ report, issue, outcome: "already_received" as const })
  }
  if (app.archivedAt) return fail("NOT_FOUND", "That app does not exist.")
  if (reporter.blockedAt) return fail("FORBIDDEN", BLOCKED)
  if (!app.acceptedTrust.includes("verified_email")) {
    return fail("FORBIDDEN", NOT_ACCEPTED)
  }

  const now = input.now ?? new Date()
  // As at intake: a trusted request keeps its own issue.
  const ownIssue = await willBeTrusted(db, app, report, reporter)
  const copy = ownIssue
    ? null
    : await exactIssue(db, { appId: app.id, text: report.text, now })
  const embedded = copy ? null : await embedSafely(report.text)
  const placed = await db.$transaction(async (tx) => {
    await lockApp(tx, app.id)
    // Claims the report: a second click finds it no longer pending.
    const claimed = await tx.report.updateMany({
      where: { id: report.id, pendingEmail: true },
      data: {
        pendingEmail: false,
        confirmedAt: now,
        trust: "verified_email",
        needsEmbedding: !embedded,
      },
    })
    if (claimed.count === 0) return null
    const confirmed = await tx.reporter.update({
      where: { id: reporter.id },
      data: { emailVerifiedAt: now, trust: "verified_email" },
    })
    if (embedded) {
      await setReportEmbedding(
        tx,
        report.id,
        embedded.vector,
        embedded.provider,
      )
    }
    return place(tx, {
      app,
      report,
      reporter: confirmed,
      channel: "email",
      embedded,
      ownIssue,
      now,
    })
  }, TRANSACTION)

  if (!placed) return confirmReport(db, input)
  await afterPlacing(db, placed, embedded)
  return ok({
    report: placed.report,
    issue: placed.issue,
    outcome: placed.outcome,
  })
}
