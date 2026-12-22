import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { IngestInput, IngestResult } from "@/lib/core/contracts/seams"
import { nextIssueNumber } from "@/lib/core/counters"
import { hashToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import type { TrustLevel } from "@/lib/generated/prisma/client"

function externalIdFor(input: IngestInput): string {
  const { externalId, email, forgeLogin } = input.reporter
  if (externalId) return externalId
  if (forgeLogin) return `forge:${forgeLogin}`
  if (email) return `email:${email.trim().toLowerCase()}`
  return `anon:${input.ipHash ?? hashToken(input.text).slice(0, 16)}`
}

function trustFor(input: IngestInput): TrustLevel {
  if (input.channel === "forge") return "forge_account"
  const { email, emailTrusted, emailConfirmed } = input.reporter
  if (!email) return "anonymous"
  return emailTrusted || emailConfirmed ? "verified_email" : "unverified_email"
}

/**
 * Stage 1 for every channel: store the report and attach it to an issue.
 * Public callers rate limit and check the app's accepted trust levels first
 * only as far as this function does not.
 */
export async function ingestReport(
  db: Db,
  input: IngestInput,
): Promise<Result<IngestResult>> {
  // TODO(seam:intake): trust acceptance, blocked reporters, forge refs,
  // replies, holding for confirmation, embedding, matching and counting. This
  // stores the report and opens a new issue.
  const app = await db.app.findUnique({ where: { id: input.appId } })
  if (!app) return fail("NOT_FOUND", "That app does not exist.")

  const now = input.now ?? new Date()
  const trust = trustFor(input)
  const externalId = externalIdFor(input)
  const email = input.reporter.email?.trim().toLowerCase() || null

  return db.$transaction(async (tx) => {
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: { appId: app.id, externalId } },
      create: {
        appId: app.id,
        externalId,
        email,
        forgeLogin: input.reporter.forgeLogin ?? null,
        trust,
        reportCount: 1,
        lastSeenAt: now,
      },
      update: { reportCount: { increment: 1 }, lastSeenAt: now },
    })
    const issue = await tx.issue.create({
      data: {
        orgId: app.orgId,
        appId: app.id,
        number: await nextIssueNumber(tx, app.orgId),
        reportCount: 1,
        lastReportAt: now,
        createdAt: now,
      },
    })
    const report = await tx.report.create({
      data: {
        appId: app.id,
        issueId: issue.id,
        reporterId: reporter.id,
        channel: input.channel,
        trust,
        text: input.text,
        metadata: input.metadata,
        ipHash: input.ipHash ?? null,
        mergeKind: "new",
        needsEmbedding: true,
        createdAt: now,
      },
    })
    await tx.watcher.create({
      data: { issueId: issue.id, reporterId: reporter.id, channel: "none" },
    })
    await tx.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "created",
        body: `From ${input.channel} report`,
        createdAt: now,
      },
    })
    return ok({ report, issue, outcome: "new" as const })
  })
}

/**
 * A held report's address was confirmed: trust is raised and the report
 * reaches an issue. Confirming twice answers "already_received".
 */
export async function confirmReport(
  db: Db,
  input: { reportId: string; now?: Date },
): Promise<Result<IngestResult>> {
  // TODO(seam:intake)
  const report = await db.report.findUnique({
    where: { id: input.reportId },
    include: { issue: true },
  })
  if (!report) return fail("NOT_FOUND", "That report no longer exists.")
  const { issue, ...rest } = report
  return ok({ report: rest, issue, outcome: "already_received" as const })
}
