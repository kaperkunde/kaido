import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import {
  defineAction,
  requireOrg,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { getEmbeddings } from "@/lib/core/embeddings"
import { embeddingsStatus, reembedBatch } from "@/lib/core/embeddings/reembed"
import { ingestReport } from "@/lib/core/intake/ingest"
import { collapsedToday } from "@/lib/core/reporters/flood"
import type { App, Prisma, Reporter } from "@/lib/generated/prisma/client"
import { Channel } from "@/lib/generated/prisma/enums"

/** Reporters, embeddings, intake numbers and the test report. */

const TRUST = [
  "verified_email",
  "unverified_email",
  "anonymous",
  "forge_account",
] as const

const appRef = z
  .string()
  .min(1)
  .max(200)
  .describe("The app's slug or id, in this organization.")

async function findApp(
  ctx: ActionCtx,
  orgId: string,
  ref: string,
): Promise<Result<{ app: App }>> {
  const app = await ctx.db.app.findFirst({
    where: { orgId, OR: [{ id: ref }, { slug: ref }] },
  })
  return app
    ? ok({ app })
    : fail("NOT_FOUND", "That app does not exist.", { field: "app" })
}

const reporterSchema = z.object({
  id: z.string(),
  app: z.object({ slug: z.string(), name: z.string() }),
  externalId: z.string(),
  email: z.string().nullable(),
  forgeLogin: z.string().nullable(),
  trust: z.enum(TRUST),
  reports: z.number().int(),
  spam: z.number().int(),
  collapsedToday: z.number().int(),
  flagged: z.boolean(),
  flagReason: z.string().nullable(),
  blocked: z.boolean(),
  lastSeenAt: z.string(),
})
export type ReporterView = z.infer<typeof reporterSchema>

const withApp = { app: { select: { slug: true, name: true } } } as const

function view(
  reporter: Reporter & { app: { slug: string; name: string } },
  now: Date,
): ReporterView {
  return {
    id: reporter.id,
    app: reporter.app,
    externalId: reporter.externalId,
    email: reporter.email,
    forgeLogin: reporter.forgeLogin,
    trust: reporter.trust,
    reports: reporter.reportCount,
    spam: reporter.spamCount,
    collapsedToday: collapsedToday(reporter, now),
    flagged: reporter.flaggedAt !== null,
    flagReason: reporter.flagReason,
    blocked: reporter.blockedAt !== null,
    lastSeenAt: reporter.lastSeenAt.toISOString(),
  }
}

export const REPORTER_PAGE_SIZE = 50

export const listReporters = defineAction({
  name: "list_reporters",
  title: "List reporters",
  description:
    "Use this when you want to see who sends reports, their trust and spam counts, or who is flagged or blocked.",
  kind: "read",
  input: z.object({
    app: appRef.optional(),
    trust: z.enum(TRUST).optional().describe("Only this trust level."),
    show: z
      .enum(["all", "flagged", "blocked"])
      .default("all")
      .describe("All reporters, the flagged ones or the blocked ones."),
    page: z.number().int().min(1).default(1).describe("Page of 50, from 1."),
  }),
  output: z.object({
    reporters: z.array(reporterSchema),
    total: z.number().int(),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const where: Prisma.ReporterWhereInput = {
      app: { orgId: org.orgId },
      trust: input.trust,
      ...(input.show === "flagged" ? { flaggedAt: { not: null } } : {}),
      ...(input.show === "blocked" ? { blockedAt: { not: null } } : {}),
    }
    if (input.app) {
      const found = await findApp(ctx, org.orgId, input.app)
      if (!found.ok) return found
      where.appId = found.app.id
    }
    const [rows, total] = await Promise.all([
      ctx.db.reporter.findMany({
        where,
        include: withApp,
        orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
        skip: (input.page - 1) * REPORTER_PAGE_SIZE,
        take: REPORTER_PAGE_SIZE,
      }),
      ctx.db.reporter.count({ where }),
    ])
    return ok({ reporters: rows.map((row) => view(row, ctx.now)), total })
  },
})

const reporterId = z
  .string()
  .min(1)
  .describe("The reporter's id, from list_reporters.")

async function findReporter(ctx: ActionCtx, id: string) {
  const org = await requireOrg(ctx)
  if (!org.ok) return org
  const reporter = await ctx.db.reporter.findFirst({
    where: { id, app: { orgId: org.orgId } },
    include: withApp,
  })
  return reporter
    ? ok({ reporter })
    : fail("NOT_FOUND", "That reporter does not exist.")
}

export const getReporter = defineAction({
  name: "get_reporter",
  title: "Get a reporter",
  description:
    "Use this when you want one reporter's counts and the issues they reported.",
  kind: "read",
  input: z.object({ id: reporterId }),
  output: z.object({
    reporter: reporterSchema,
    // No report text: it is untrusted and belongs on the issue.
    recent: z.array(
      z.object({
        issue: z.number().int().nullable(),
        kind: z.enum(["report", "reply"]),
        channel: z.enum(Object.values(Channel) as [Channel, ...Channel[]]),
        createdAt: z.string(),
      }),
    ),
  }),
  async run(ctx, { id }) {
    const found = await findReporter(ctx, id)
    if (!found.ok) return found
    const reports = await ctx.db.report.findMany({
      where: { reporterId: id },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        kind: true,
        channel: true,
        createdAt: true,
        issue: { select: { number: true } },
      },
    })
    return ok({
      reporter: view(found.reporter, ctx.now),
      recent: reports.map((report) => ({
        issue: report.issue?.number ?? null,
        kind: report.kind,
        channel: report.channel,
        createdAt: report.createdAt.toISOString(),
      })),
    })
  },
})

function changeReporter(
  spec: {
    name: string
    title: string
    description: string
    destructive?: boolean
  },
  data: (reporter: Reporter, now: Date) => Prisma.ReporterUncheckedUpdateInput,
) {
  return defineAction({
    ...spec,
    kind: "write",
    idempotent: true,
    input: z.object({ id: reporterId }),
    output: z.object({ reporter: reporterSchema }),
    async run(ctx, { id }) {
      const found = await findReporter(ctx, id)
      if (!found.ok) return found
      const updated = await ctx.db.reporter.update({
        where: { id },
        data: data(found.reporter, ctx.now),
        include: withApp,
      })
      return ok({ reporter: view(updated, ctx.now) })
    },
  })
}

export const blockReporter = changeReporter(
  {
    name: "block_reporter",
    title: "Block a reporter",
    description:
      "Use this when a reporter's reports should be rejected at intake from now on.",
  },
  (reporter, now) => ({ blockedAt: reporter.blockedAt ?? now }),
)

export const unblockReporter = changeReporter(
  {
    name: "unblock_reporter",
    title: "Unblock a reporter",
    description: "Use this when a blocked reporter may report again.",
  },
  () => ({ blockedAt: null }),
)

export const clearReporterFlag = changeReporter(
  {
    name: "clear_reporter_flag",
    title: "Clear a reporter's flag",
    description:
      "Use this when a flagged reporter turns out to be fine. Restarts today's copy count.",
  },
  () => ({ flaggedAt: null, flagReason: null, collapsedCount: 0 }),
)

export const getEmbeddingsStatus = defineAction({
  name: "get_embeddings_status",
  title: "Embeddings status",
  description:
    "Use this when you want to know which embedding model is used and how many stored texts still need embedding.",
  kind: "read",
  input: z.object({}),
  output: z.object({
    provider: z.string(),
    model: z.string(),
    dimensions: z.number().int(),
    staleReports: z.number().int(),
    staleIssues: z.number().int(),
  }),
  async run({ db }) {
    try {
      return ok(await embeddingsStatus(db, getEmbeddings()))
    } catch (error) {
      return fail("UNAVAILABLE", (error as Error).message)
    }
  },
})

export const reembedAll = defineAction({
  name: "reembed_all",
  title: "Re-embed stored reports",
  description:
    "Use this when the embedding model changed or an outage left reports unembedded. Does one batch: call again until remaining is 0.",
  kind: "write",
  idempotent: true,
  openWorld: true,
  input: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(100)
      .describe("How many texts to embed in this call."),
  }),
  output: z.object({ done: z.number().int(), remaining: z.number().int() }),
  run: ({ db }, { limit }) => reembedBatch(db, { limit }),
})

const channels = z.object({
  api: z.number().int(),
  forge: z.number().int(),
  portal: z.number().int(),
  monitor: z.number().int(),
})

export const getIntakeStats = defineAction({
  name: "get_intake_stats",
  title: "Intake numbers",
  description:
    "Use this when you want to know how many reports came in lately, and through which channel.",
  kind: "read",
  input: z.object({
    app: appRef.optional(),
    days: z
      .number()
      .int()
      .min(1)
      .max(365)
      .default(30)
      .describe("How many days back."),
  }),
  output: z.object({
    days: z.number().int(),
    total: z.number().int(),
    byChannel: channels,
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    let appId: string | undefined
    if (input.app) {
      const found = await findApp(ctx, org.orgId, input.app)
      if (!found.ok) return found
      appId = found.app.id
    }
    const groups = await ctx.db.report.groupBy({
      by: ["channel"],
      where: {
        // What admins and the fixer file is not intake.
        channel: { notIn: ["admin", "fixer"] },
        appId,
        app: { orgId: org.orgId },
        createdAt: {
          gte: new Date(ctx.now.getTime() - input.days * 86_400_000),
        },
      },
      _count: { _all: true },
    })
    const byChannel = { api: 0, forge: 0, portal: 0, monitor: 0 }
    for (const group of groups) {
      if (group.channel !== "admin" && group.channel !== "fixer") {
        byChannel[group.channel] = group._count._all
      }
    }
    return ok({
      days: input.days,
      total: Object.values(byChannel).reduce((sum, n) => sum + n, 0),
      byChannel,
    })
  },
})

export const sendTestReport = defineAction({
  name: "send_test_report",
  title: "Send a test report",
  description:
    "Use this when you want to check an app's intake, duplicate matching and notifications end to end. The report is real.",
  kind: "write",
  openWorld: true,
  input: z.object({
    app: appRef,
    text: z
      .string()
      .trim()
      .min(1)
      .max(10_000)
      .describe("What the test reporter writes."),
    reporter: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .default("test-user-1")
      .describe("The test reporter's id."),
  }),
  output: z.object({
    reportId: z.string(),
    issue: z.number().int(),
    outcome: z.enum(["new", "merged", "maybe_duplicate", "reply"]),
    embedded: z.boolean(),
    trust: z.enum(TRUST),
    webhook: z.enum(["queued", "no_watcher", "not_set"]),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const found = await findApp(ctx, org.orgId, input.app)
    if (!found.ok) return found
    const { app } = found
    // At a trust level the app accepts, as unconfirmed as it allows.
    const email = `${input.reporter.replace(/[^a-z0-9.-]/gi, "-")}@example.org`
    const unverified = app.acceptedTrust.includes("unverified_email")
    const verified = app.acceptedTrust.includes("verified_email")
    const result = await ingestReport(ctx.db, {
      appId: app.id,
      channel: "api",
      text: input.text,
      reporter: {
        externalId: input.reporter,
        ...(unverified || verified ? { email, emailTrusted: !unverified } : {}),
      },
      metadata: { test: true },
      now: ctx.now,
    })
    if (!result.ok) return result
    const { report, issue, outcome } = result
    const queued = await ctx.db.notification.count({
      where: {
        issueId: issue!.id,
        channel: "webhook",
        watcher: { reporterId: report.reporterId },
        createdAt: { gte: report.createdAt },
      },
    })
    return ok({
      reportId: report.id,
      issue: issue!.number,
      outcome: outcome as "new" | "merged" | "maybe_duplicate",
      embedded: !report.needsEmbedding,
      trust: report.trust,
      webhook: !app.webhookUrl
        ? ("not_set" as const)
        : queued > 0
          ? ("queued" as const)
          : ("no_watcher" as const),
    })
  },
})

export const actions: AnyAction[] = [
  listReporters,
  getReporter,
  blockReporter,
  unblockReporter,
  clearReporterFlag,
  getEmbeddingsStatus,
  reembedAll,
  getIntakeStats,
  sendTestReport,
]
