import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { oneLine, upTo } from "@/lib/core/fix/cut"
import { wakeRepo } from "@/lib/core/fix/queue"
import { scrub } from "@/lib/core/fix/scrub"
import { FINAL_STATES } from "@/lib/core/fix/states"
import { quoteUntrusted } from "@/lib/core/security/quote"
import type { Db } from "@/lib/db"
import type { FixRun, Prisma, ToolCall } from "@/lib/generated/prisma/client"
import type { ToolCallState } from "@/lib/generated/prisma/enums"
import { PCP, pcpErrors, TOOL_WORDS } from "@/lib/strings/pcp"

import {
  describeTool,
  lookAtRequest,
  runTool,
  TOOL_NAME,
  withdrawRequest,
  type PcpTool,
  type Ran,
} from "./client"
import { isConnected } from "./connection"
import { OPEN_CALLS } from "./open"

/**
 * One call of a PCP tool that a session asked for. Two gates, one after the
 * other. Kaido's: the tool is on the app's list, which only a person writes, or
 * a person said yes to this very call. Then PCP's own, for Kaido's token: where
 * its owner is asked too, they answer on PCP's page. Kaido passes PCP no yes,
 * and nothing a session or a report says opens either gate.
 */

/** Of one run, over all its sessions. */
export const CALLS_MAX = 100
/** Waiting for a person at once. */
const ASKED_MAX = 10
export const ARGS_MAX = 20_000
export const WHY_MAX = 500
const RESULT_MAX = 100_000
/** A call that runs longer was cut off: its request ends well before. */
const RUNNING_MS = 5 * 60_000

type App = { id: string; fixerTools: boolean; allowedTools: string[] }
type By = { userId: string; name: string }

const OPEN: readonly ToolCallState[] = OPEN_CALLS
export const isOpen = (state: ToolCallState) => OPEN.includes(state)

export async function appOf(db: Db, run: Pick<FixRun, "issueId">) {
  const { app } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: {
      app: { select: { id: true, fixerTools: true, allowedTools: true } },
    },
  })
  return app satisfies App
}

/** Whether the run's session may ask for tools at all. */
export async function mayUseTools(
  db: Db,
  run: Pick<FixRun, "issueId" | "orgId">,
): Promise<boolean> {
  return (await appOf(db, run)).fixerTools && (await isConnected(db, run.orgId))
}

/**
 * The JSON as a person reads it before saying yes, and as it is sent. What
 * would not show is written out.
 */
export const shownArgs = (args: unknown) =>
  JSON.stringify(args, null, 2).replace(
    /[\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    (hidden) =>
      [...Array(hidden.length).keys()]
        .map((i) => `\\u${hidden.charCodeAt(i).toString(16).padStart(4, "0")}`)
        .join(""),
  )

/** On the issue's timeline, and only the team reads that. */
async function note(
  db: Db | Prisma.TransactionClient,
  run: Pick<FixRun, "id" | "issueId">,
  body: string,
  now: Date,
  by?: By,
) {
  await db.activityEntry.create({
    data: {
      issueId: run.issueId,
      fixRunId: run.id,
      type: "fix_run",
      body,
      createdAt: now,
      ...(by ? { authorId: by.userId, authorName: by.name } : {}),
    },
  })
}

/** Its session asks for a call. It runs at once only if the tool is allowed. */
export async function askForCall(
  db: Db,
  run: FixRun,
  asked: { tool: string; args: Record<string, unknown>; why: string },
  now: Date,
): Promise<Result<{ call: ToolCall }>> {
  const { tool } = asked
  const args = shownArgs(asked.args)
  if (args.length > ARGS_MAX) {
    return fail("INVALID", `arguments: at most ${ARGS_MAX} characters`)
  }
  const mine = { fixRunId: run.id }
  if ((await db.toolCall.count({ where: mine })) >= CALLS_MAX) {
    return fail("RATE_LIMITED", "This run has made all the calls it may make.")
  }
  const found = await describeTool(db, run.orgId, tool)
  if (!found.ok) return found
  // Read last: it may have been taken off the list meanwhile.
  const app = await appOf(db, run)
  if (!app.fixerTools) return fail("FORBIDDEN", pcpErrors.off)
  const allowed = app.allowedTools.includes(tool)
  if (!allowed) {
    const waiting = await db.toolCall.findMany({
      where: { ...mine, state: "waiting" },
    })
    // Sent twice: one card.
    const same = waiting.find((row) => row.tool === tool && row.args === args)
    if (same) return ok({ call: same })
    if (waiting.length >= ASKED_MAX) {
      return fail(
        "RATE_LIMITED",
        "Too many calls wait for an answer. Wait for those first.",
      )
    }
  }
  const why = oneLine(scrub(asked.why), WHY_MAX)
  const call = await db.toolCall.create({
    data: {
      ...mine,
      orgId: run.orgId,
      tool,
      tier: found.tier,
      args,
      why,
      createdAt: now,
      ...(allowed
        ? { state: "running", startedAt: now }
        : { state: "waiting", asked: true }),
    },
  })
  await note(
    db,
    run,
    PCP.activity[allowed ? "uses" : "asks"](
      run.number,
      tool,
      why,
      oneLine(scrub(args), 500),
    ),
    now,
  )
  if (allowed) await carryOut(db, call, found, now)
  return ok({
    call: await db.toolCall.findUniqueOrThrow({ where: { id: call.id } }),
  })
}

/** Makes a call that is `running`. It is never made a second time. */
async function carryOut(
  db: Db,
  call: ToolCall,
  tool: PcpTool,
  now: Date,
): Promise<void> {
  const done = await runTool(db, call.orgId, tool, JSON.parse(call.args))
  await settleCall(
    db,
    call,
    done.ok ? done.ran : { state: "failed", result: done.message },
    now,
  )
}

/** Writes what came of a call, unless something else ended it first. */
async function settleCall(db: Db, call: ToolCall, ran: Ran, now: Date) {
  const run = await db.fixRun.findUniqueOrThrow({
    where: { id: call.fixRunId },
  })
  const where = { id: call.id, state: call.state }
  if (ran.state === "at_pcp") {
    const { count } = await db.toolCall.updateMany({
      where,
      data: {
        state: "at_pcp",
        asked: true,
        requestId: ran.requestId,
        requestUrl: ran.url,
      },
    })
    if (count > 0) await note(db, run, PCP.activity.atPcp(call.tool), now)
    return
  }
  const { count } = await db.toolCall.updateMany({
    where,
    data: {
      state: ran.state,
      // Postgres takes no zero character.
      result: upTo(ran.result.replaceAll("\0", ""), RESULT_MAX),
      requestId: null,
      requestUrl: null,
      finishedAt: now,
    },
  })
  if (count === 0) return
  // Its run may have ended meanwhile: nobody reads it any more.
  await db.toolCall.updateMany({
    where: { id: call.id, fixRun: { state: { in: FINAL_STATES } } },
    data: { result: null },
  })
  const said = {
    done: PCP.activity.done,
    failed: PCP.activity.failed,
    declined: PCP.activity.noAtPcp,
  }[ran.state]
  await note(db, run, said(call.tool), now)
}

/**
 * A person says yes: to this call as it stands, or with `always` to every call
 * of its tool for the app. Only from a browser (`lib/actions/pcp.ts`).
 */
export async function approveCall(
  db: Db,
  input: { orgId: string; callId: string; always: boolean; by: By },
  now: Date,
): Promise<Result<{ callId: string }>> {
  const { orgId, callId, always, by } = input
  const call = await db.toolCall.findFirst({
    where: { id: callId, orgId },
    include: { fixRun: { include: { issue: { select: { appId: true } } } } },
  })
  if (!call) return fail("NOT_FOUND", pcpErrors.answered)
  const { fixRun: run } = call
  const { appId } = run.issue
  const yes = await db.$transaction(async (tx) => {
    const { count } = await tx.toolCall.updateMany({
      where: { id: call.id, state: "waiting" },
      data: { state: "approved", decidedBy: by.name },
    })
    if (count === 0) return false
    if (always) await allow(tx, appId, call.tool)
    await note(tx, run, PCP.activity.allowed(call.tool, always), now, by)
    return true
  })
  if (!yes) return fail("CONFLICT", pcpErrors.answered)
  await wakeRepo(db, run.repoId, "tool allowed")
  return ok({ callId })
}

/** The row is held, so that two at once lose nothing. */
async function allow(
  tx: Prisma.TransactionClient,
  appId: string,
  tool: string,
) {
  await tx.$queryRaw`SELECT "id" FROM "App" WHERE "id" = ${appId} FOR UPDATE`
  const { allowedTools } = await tx.app.findUniqueOrThrow({
    where: { id: appId },
  })
  if (allowedTools.includes(tool)) return
  await tx.app.update({
    where: { id: appId },
    data: { allowedTools: [...allowedTools, tool].sort() },
  })
}

/** Puts a tool on an app's list. Only from a browser too. */
export async function allowTool(
  db: Db,
  { orgId, slug, tool }: { orgId: string; slug: string; tool: string },
): Promise<Result<{ allowedTools: string[] }>> {
  const app = await db.app.findUnique({
    where: { orgId_slug: { orgId, slug } },
  })
  if (!app) return fail("NOT_FOUND", pcpErrors.noApp)
  if (!TOOL_NAME.test(tool)) {
    return fail("INVALID", pcpErrors.toolName, { field: "tool" })
  }
  const found = await describeTool(db, orgId, tool)
  if (!found.ok) return found
  await db.$transaction((tx) => allow(tx, app.id, tool))
  const { allowedTools } = await db.app.findUniqueOrThrow({
    where: { id: app.id },
  })
  return ok({ allowedTools })
}

/** A person says no: it never runs. */
export async function declineCall(
  db: Db,
  input: { orgId: string; callId: string; by: By },
  now: Date,
): Promise<Result<{ callId: string }>> {
  const call = await db.toolCall.findFirst({
    where: { id: input.callId, orgId: input.orgId },
    include: { fixRun: true },
  })
  if (!call) return fail("NOT_FOUND", pcpErrors.answered)
  const { count } = await db.toolCall.updateMany({
    where: { id: call.id, state: "waiting" },
    data: { state: "declined", decidedBy: input.by.name, finishedAt: now },
  })
  if (count === 0) return fail("CONFLICT", pcpErrors.answered)
  await note(db, call.fixRun, PCP.activity.declined(call.tool), now, input.by)
  await wakeRepo(db, call.fixRun.repoId, "tool declined")
  return ok({ callId: call.id })
}

/** Makes the calls a person allowed, and asks PCP about those it holds. */
export async function passCalls(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  const calls = await db.toolCall.findMany({
    where: {
      fixRun: { repoId },
      OR: [
        { state: { in: ["approved", "at_pcp"] } },
        {
          state: "running",
          startedAt: { lt: new Date(+now - RUNNING_MS) },
        },
      ],
    },
    orderBy: { createdAt: "asc" },
  })
  for (const call of calls) {
    try {
      await passCall(db, call, now)
    } catch (error) {
      // Its details may hold an address.
      console.error(
        "[pcp] call failed",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}

async function passCall(db: Db, call: ToolCall, now: Date) {
  if (call.state === "running") {
    const cut = { state: "failed", result: pcpErrors.cutOff } as const
    return settleCall(db, call, cut, now)
  }
  if (call.state === "at_pcp") {
    const looked = await lookAtRequest(db, call.orgId, call.requestId!)
    if (looked.ok && looked.ran) await settleCall(db, call, looked.ran, now)
    return
  }
  const { count } = await db.toolCall.updateMany({
    where: { id: call.id, state: "approved" },
    data: { state: "running", startedAt: now },
  })
  if (count === 0) return
  const running = { ...call, state: "running" as const }
  const tool = await describeTool(db, call.orgId, call.tool)
  const failed = (result: string) =>
    settleCall(db, running, { state: "failed", result }, now)
  if (!tool.ok) return failed(tool.message)
  // Yes was said to what the card showed.
  if (tool.tier !== call.tier) return failed(pcpErrors.changed)
  await carryOut(db, running, tool, now)
}

/** Nobody is to answer in PCP for a call that Kaido gave up. */
export async function withdrawCancelled(db: Db): Promise<void> {
  const calls = await db.toolCall.findMany({
    where: { state: "cancelled", requestId: { not: null } },
    take: 20,
  })
  for (const { id, orgId, requestId } of calls) {
    // Once: PCP lets it lapse by itself too.
    await db.toolCall.update({ where: { id }, data: { requestId: null } })
    await withdrawRequest(db, orgId, requestId!)
  }
}

/** One call as its session hears of it. */
export function callForSession(call: ToolCall) {
  return {
    call: call.id,
    tool: call.tool,
    state: call.state,
    ...(call.result === null
      ? {}
      : { result: quoteUntrusted(call.result, { label: call.tool }) }),
  }
}

/** What has become of the calls a run waited for, for its session. */
export async function callWords(db: Db, run: FixRun): Promise<string> {
  const calls = await db.toolCall.findMany({
    where: { fixRunId: run.id, asked: true },
    orderBy: { createdAt: "desc" },
    take: 20,
  })
  const words: Partial<Record<ToolCallState, string>> = TOOL_WORDS.call
  const word = (state: ToolCallState) => words[state] ?? TOOL_WORDS.call.open
  return [
    TOOL_WORDS.words,
    ...calls
      .reverse()
      .map((call) => `- ${call.tool} (${call.id}): ${word(call.state)}`),
  ].join("\n")
}

const cardFields = {
  fixRun: {
    select: {
      id: true,
      number: true,
      issue: {
        select: {
          id: true,
          number: true,
          title: true,
          app: { select: { name: true } },
        },
      },
    },
  },
} satisfies Prisma.ToolCallInclude

/** Calls that need a person: here, or in PCP. */
export const NEEDS_PERSON = {
  state: { in: ["waiting", "at_pcp"] },
} satisfies Prisma.ToolCallWhereInput

export type ToolCard = Awaited<ReturnType<typeof callsAsked>>[number]

export async function callsAsked(
  db: Db,
  orgId: string,
  where: { issueId?: string; fixRunId?: string } = {},
) {
  const rows = await db.toolCall.findMany({
    where: {
      orgId,
      ...NEEDS_PERSON,
      ...(where.issueId ? { fixRun: { issueId: where.issueId } } : {}),
      ...(where.fixRunId ? { fixRunId: where.fixRunId } : {}),
    },
    orderBy: { createdAt: "asc" },
    include: cardFields,
  })
  return rows.map(({ fixRun, ...call }) => ({
    id: call.id,
    tool: call.tool,
    tier: call.tier,
    args: call.args,
    why: call.why,
    /** PCP's own page, where its owner is asked. */
    pcpUrl: call.state === "at_pcp" ? call.requestUrl : null,
    askedAt: call.createdAt.toISOString(),
    runId: fixRun.id,
    runNumber: fixRun.number,
    issueNumber: fixRun.issue.number,
    issueTitle: fixRun.issue.title,
    app: fixRun.issue.app.name,
  }))
}
