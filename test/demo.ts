import { sendKeys } from "@/lib/core/fix/findings"
import { hashToken } from "@/lib/core/security/tokens"
import { createAdmin, createAuth } from "@/lib/core/auth"
import { askSchema } from "@/lib/core/contracts/ask"
import { toStored } from "@/lib/core/pulls/snapshot"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { TRY_AGAIN } from "@/lib/strings/state"
import type { Prisma } from "@/lib/generated/prisma/client"

import {
  makeApiKey,
  makeApp,
  makeConnection,
  makeFixRun,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
  makeReporter,
} from "./factories"

/**
 * What `pnpm screenshots` shows: one organization with an app, a repository
 * and an issue in each state. A screen that needs more gets it here.
 */

const ADMIN = {
  name: "Ada Admin",
  email: "ada@example.org",
  password: "correct horse battery",
}
const REPO_ID = "demo-repo"
const RUN_ID = "demo-run"

/** The main pages. An issue's number is its place in `seedDemo`. */
export const DEMO_PATHS = [
  paths.overview(),
  paths.issues(),
  paths.issue(1),
  paths.issue(2),
  paths.issue(4),
  paths.issue(6),
  paths.issue(7),
  paths.newIssue(),
  paths.pullRequests(),
  paths.pull(REPO_ID, 41),
  paths.fixRuns(),
  paths.fixRun(RUN_ID),
  paths.apps(),
  paths.app("shop"),
  paths.repositories(),
  paths.rules(),
  paths.reporters(),
  paths.agents(),
  paths.settings("organization"),
  paths.settings("fixer"),
  paths.portal("acme", "shop"),
]

export async function seedDemo(db: Db): Promise<void> {
  if ((await db.user.count()) > 0) {
    throw new Error("The demo data needs an empty database.")
  }
  const admin = await createAdmin(createAuth(db), {
    ...ADMIN,
    verify: ADMIN.password,
  })
  if (!admin.ok) throw new Error(admin.message)

  const now = Date.now()
  const ago = (hours: number) => new Date(now - hours * 60 * 60 * 1000)

  const org = await makeOrg(db, {
    slug: "acme",
    name: "Acme",
    rules: "Fix bugs in the checkout first. Ask before removing a feature.",
    triageBy: "sessions",
  })
  await db.ruleChange.create({
    data: {
      orgId: org.id,
      kind: "triage",
      before: "Fix bugs in the checkout first.",
      after: org.rules,
      byName: ADMIN.name,
      viaMcp: true,
      client: "Claude Code",
      createdAt: ago(30),
    },
  })
  const app = await makeApp(db, {
    orgId: org.id,
    slug: "shop",
    name: "Shop",
    portalEnabled: true,
  })
  await makeApiKey(db, app.id)
  const connection = await makeConnection(db, { orgId: org.id })
  const repo = await makeRepo(db, {
    id: REPO_ID,
    appId: app.id,
    connectionId: connection.id,
    fullName: "acme/shop",
    about: "The web shop: catalogue, basket and checkout",
    private: false,
    syncState: "webhook",
    syncedAt: ago(1),
  })
  // Where an issue could move to: one of the same app, one with fixing off.
  await makeRepo(db, {
    appId: app.id,
    connectionId: connection.id,
    fullName: "acme/checkout",
    syncState: "webhook",
    syncedAt: ago(1),
  })
  const kit = await makeApp(db, {
    orgId: org.id,
    slug: "design-system",
    name: "Design system",
  })
  await makeRepo(db, {
    appId: kit.id,
    connectionId: connection.id,
    fullName: "acme/design-system-components",
    fixingEnabled: false,
    syncState: "webhook",
    syncedAt: ago(1),
  })
  const reporter = await makeReporter(db, {
    appId: app.id,
    externalId: "sam@example.org",
    email: "sam@example.org",
    trust: "verified_email",
    reportCount: 5,
  })

  const addIssue = async (
    {
      text,
      hours,
      logs,
    }: {
      text: string
      hours: number
      logs?: { name: string; text: string; bytes: number }[]
    },
    data: Partial<Prisma.IssueUncheckedCreateInput>,
  ) => {
    const createdAt = ago(hours)
    const issue = await makeIssue(db, {
      appId: app.id,
      reportCount: 1,
      createdAt,
      lastReportAt: createdAt,
      ...data,
    })
    const report = await makeReport(db, {
      issueId: issue.id,
      reporterId: reporter.id,
      channel: "portal",
      trust: "verified_email",
      text,
      createdAt,
    })
    if (logs) {
      await db.reportLog.createMany({
        data: logs.map((log) => ({ ...log, reportId: report.id })),
      })
    }
    await db.activityEntry.create({
      data: { issueId: issue.id, type: "created", createdAt },
    })
    return issue
  }

  // 1: new, in line for a session to triage it.
  const fresh = await addIssue(
    {
      text: "The search finds nothing when I type a trailing space.\n\nSteps: search for “mug ”, press Enter.",
      hours: 1,
      logs: [
        {
          name: "app.log",
          text: "10:02:11 [search] query of 4 characters\n10:02:11 [search] 0 results\n",
          bytes: 184_320,
        },
        { name: "crash-2026-12-31.txt", text: "No crash.\n", bytes: 10 },
      ],
    },
    { title: "Search ignores results after a trailing space" },
  )

  await db.reviewRun.create({
    data: {
      orgId: org.id,
      trigger: "manual",
      pending: [fresh.id],
      startedAt: ago(0.1),
      sessions: {
        create: {
          orgId: org.id,
          repoId: repo.id,
          issueId: fresh.id,
          activeKey: fresh.id,
          createdAt: ago(0.1),
        },
      },
    },
  })

  // 2: needs an answer.
  const asked = await addIssue(
    {
      text: "Please let me pay by invoice. My company does not use cards.",
      hours: 20,
    },
    {
      title: "Pay by invoice",
      status: "waiting_review",
      kind: "feature",
      severity: "S3",
      lastReviewedAt: ago(3),
    },
  )
  const reasoning =
    "A new way to pay changes what the shop promises, so a person decides."
  const verdict = await db.verdict.create({
    data: {
      issueId: asked.id,
      source: "ai",
      kind: "human_review",
      state: "awaiting_review",
      reasoning,
      recommended: { kind: "fix", repoId: repo.id },
      ask: askSchema.parse({
        summary:
          "A customer wants to pay by invoice. The shop only takes cards today.",
        question: "Add payment by invoice?",
        recommended: { action: "fix", answer: "Yes, add it" },
        options: [{ action: "close_wont_fix" }],
      }),
      createdAt: ago(3),
    },
  })
  await db.activityEntry.create({
    data: {
      issueId: asked.id,
      type: "ai_review",
      verdictId: verdict.id,
      body: reasoning,
      createdAt: ago(3),
    },
  })

  // 3: waits for the reporter.
  const waiting = await addIssue(
    { text: "It does not work on my phone.", hours: 30 },
    {
      title: "Shop does not work on a phone",
      status: "waiting_reporter",
      kind: "bug",
      severity: "S3",
      lastReviewedAt: ago(26),
    },
  )
  await db.verdict.create({
    data: {
      issueId: waiting.id,
      source: "ai",
      kind: "ask",
      question: "Which phone and browser do you use?",
      reasoning: "The report does not say what fails.",
      createdAt: ago(26),
    },
  })

  // 4: being fixed.
  const fixing = await addIssue(
    { text: "The total is wrong when a voucher is applied twice.", hours: 50 },
    {
      title: "Voucher counts twice in the total",
      status: "fix_running",
      kind: "bug",
      severity: "S1",
      fixerSince: ago(1),
      lastReviewedAt: ago(2),
    },
  )
  const fix = await db.verdict.create({
    data: {
      issueId: fixing.id,
      source: "ai",
      kind: "fix",
      repoId: repo.id,
      reasoning: "A clear bug in the checkout, with steps.",
      createdAt: ago(2),
    },
  })
  await makeFixRun(db, {
    id: RUN_ID,
    issueId: fixing.id,
    repoId: repo.id,
    verdictId: fix.id,
    state: "session_running",
    sessionId: "demo-session",
    sessionUrl: "https://sessions.example/demo-session",
    fixerName: "Claude Code cloud",
    fixerModel: "Opus",
    fixerWhy: "It is the only provider in use.",
    startedAt: ago(1),
    createdAt: ago(2),
  })

  // A provider whose sessions do not reach Kaido.
  await db.fixerConnection.create({
    data: { id: "demo", name: "Codex cloud", position: 1, signedIn: true },
  })
  await db.sessionReach.create({
    data: {
      fixerId: "demo",
      environment: "",
      missed: ["demo-1", "demo-2"],
      triesAt: new Date(now + 20 * 60 * 60 * 1000),
    },
  })

  // 5: done.
  await addIssue(
    { text: "The logo is blurry.", hours: 90 },
    {
      title: "Blurry logo",
      status: "closed",
      closeReason: "fixed",
      kind: "bug",
      severity: "S4",
      lastReviewedAt: ago(80),
      closedAt: ago(70),
    },
  )

  // 6: its fixer asks to use a tool.
  const broken = await addIssue(
    {
      text: "The shop does not start: it cannot load its kit.",
      hours: 6,
    },
    {
      title: "Kit 2.4 is missing",
      status: "fix_running",
      kind: "bug",
      severity: "S2",
      fixerSince: ago(1),
      lastReviewedAt: ago(5),
    },
  )
  const toolRun = await makeFixRun(db, {
    issueId: broken.id,
    repoId: repo.id,
    state: "queued",
    waitingForTools: true,
    sessionId: "demo-session-2",
    createdAt: ago(5),
  })
  await db.toolCall.create({
    data: {
      orgId: org.id,
      fixRunId: toolRun.id,
      tool: "registry/restore_version",
      tier: "write",
      inputSchema: "{}",
      args: JSON.stringify({ package: "kit", version: "2.4.0" }, null, 2),
      does: "bring version 2.4 of kit back into the registry",
      why: "The shop needs it, and it was taken out by mistake.",
      asked: true,
      createdAt: ago(0.5),
    },
  })

  // 7: a merged fix still needs a change elsewhere. 8: closed without it.
  const needing = async (
    title: string,
    change: { title: string; body: string },
    data: Partial<Prisma.IssueUncheckedCreateInput>,
  ) => {
    const issue = await addIssue(
      { text: `${title}. Seen on the page of a mug.`, hours: 50 },
      { title, kind: "bug", severity: "S3", lastReviewedAt: ago(40), ...data },
    )
    const run = await makeFixRun(db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "merged",
      createdAt: ago(30),
      finishedAt: ago(8),
    })
    await db.fixerFinding.create({
      data: {
        orgId: org.id,
        fixRunId: run.id,
        target: "app",
        repository: "acme/checkout",
        held: "private",
        key: change.title.toLowerCase(),
        createdAt: ago(8),
        ...change,
      },
    })
    return issue
  }
  const left = await needing(
    "Prices jump while they load",
    {
      title: "Send the currency with each price",
      body: "Needed: the shop waits for the currency before it shows a price.\nChange: add the field to the answer. Nothing else changes.\nInterface: currency, a string of three letters, beside amount.",
    },
    { status: "waiting_review" },
  )
  const needs = TRY_AGAIN.needs(
    "acme/checkout",
    "Send the currency with each price",
  )
  await db.verdict.create({
    data: {
      issueId: left.id,
      source: "ai",
      kind: "human_review",
      state: "awaiting_review",
      reasoning: needs,
      recommended: { kind: "close", reason: "fixed" },
      ask: askSchema.parse({
        summary: "Prices jump while they load.",
        why: needs,
        question: "Close this as fixed?",
        recommended: { action: "close_fixed" },
      }),
      createdAt: ago(8),
    },
  })
  await needing(
    "The basket forgets the size",
    {
      title: "Keep the size of an item",
      body: "Needed: the shop sends the size, and the checkout drops it.\nChange: store it with the item.",
    },
    { status: "closed", closeReason: "fixed", closedAt: ago(7) },
  )

  // 9: an admin's own request. 10: what its fix needs, with that approval.
  const asker = await db.user.findFirstOrThrow()
  const request = await addIssue(
    { text: "Show the size on each item of the basket.", hours: 20 },
    { title: "Show sizes in the basket", kind: "feature", status: "closed" },
  )
  await db.report.updateMany({
    where: { issueId: request.id },
    data: { channel: "admin", trust: "verified_email", adminId: asker.id },
  })
  const asking = await makeFixRun(db, {
    issueId: request.id,
    repoId: repo.id,
    state: "merged",
    createdAt: ago(19),
    finishedAt: ago(18),
  })
  const part = await db.fixerFinding.create({
    data: {
      orgId: org.id,
      fixRunId: asking.id,
      target: "app",
      repository: "acme/checkout",
      key: "send the size",
      title: "Send the size",
      body: "Needed: the basket shows it.\nChange: one more field.",
      createdAt: ago(19),
    },
  })
  const filed = await addIssue(
    { text: `${part.title}\n\n${part.body}`, hours: 19 },
    { title: part.title, kind: "feature" },
  )
  await db.report.updateMany({
    where: { issueId: filed.id },
    data: {
      channel: "fixer",
      trust: "anonymous",
      sendKeyHash: hashToken(sendKeys.filed(part.id)),
    },
  })
  await db.fixerFinding.update({
    where: { id: part.id },
    data: { issueId: filed.id },
  })

  const pull = {
    isBot: false,
    draft: false,
    base: "main",
    ownBranch: true,
    headByPerson: true,
    labels: [],
    conflicts: false,
  }
  await db.branchRead.create({
    data: { repoId: repo.id, readAt: new Date(now), triedAt: new Date(now) },
  })
  await db.leftBranch.createMany({
    data: [
      {
        repoId: repo.id,
        name: "claude/sort-orders-by-date-k3x9q",
        sha: "c".repeat(40),
        headline: "Sort the orders by date",
        committedAt: ago(50),
      },
      {
        repoId: repo.id,
        name: "codex/export-invoices",
        sha: "d".repeat(40),
        headline: "Export invoices as a file",
        committedAt: ago(200),
      },
    ],
  })
  await db.pullRequestSnapshot.create({
    data: {
      repoId: repo.id,
      mainBranch: "main",
      readAt: new Date(now),
      triedAt: new Date(now),
      items: [
        toStored({
          ...pull,
          number: 41,
          title: "Show stock on the product page",
          author: "sam",
          head: "stock",
          headSha: "a".repeat(40),
          checks: "passed",
          createdAt: ago(5),
        }),
        toStored({
          ...pull,
          number: 42,
          title: "Move the checkout to the new API",
          author: "kim",
          head: "checkout-api",
          headSha: "b".repeat(40),
          checks: "failed",
          failed: ["test"],
          createdAt: ago(28),
        }),
      ],
    },
  })
}

/** The cookies of a session of the demo's admin. */
export async function signInDemo(db: Db) {
  const { email, password } = ADMIN
  const response = await createAuth(db).api.signInEmail({
    body: { email, password },
    asResponse: true,
  })
  return response.headers.getSetCookie().map((line) => {
    const [pair = ""] = line.split(";")
    const at = pair.indexOf("=")
    return { name: pair.slice(0, at), value: pair.slice(at + 1) }
  })
}
