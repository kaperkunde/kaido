import { DOES_MAX, WHY_MAX } from "@/lib/core/pcp/limits"
import { holdsPcpPlaceholder, sameJson } from "@kaperkunde/mcp"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { oneLine, upTo } from "@/lib/core/fix/cut"
import { fromAnonymous } from "@/lib/core/fix/origin"
import { wakeRepo } from "@/lib/core/fix/queue"
import { scrub } from "@/lib/core/fix/scrub"
import { FINAL_STATES, isFinal, LISTENING } from "@/lib/core/fix/states"
import { quoteUntrusted } from "@/lib/core/security/quote"
import { allPrivate } from "@/lib/core/repos/links"
import type { Db, DbTx } from "@/lib/db"
import type { FixRun, Prisma, ToolCall } from "@/lib/generated/prisma/client"
import type { FixState, ToolCallState } from "@/lib/generated/prisma/enums"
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
import { cancelCalls, OPEN_CALLS } from "./open"
import { callQuestion, shown } from "./shown"

/**
 * One call of a PCP tool that a session asked for. Two gates, one after the
 * other. Kaido's: the tool is on the app's list, which only a person writes, and
 * still what it was then, or a person said yes to this very call. Then PCP's
 * own, for Kaido's token: where its owner is asked too, they answer on PCP's
 * page. Kaido passes PCP no yes, and nothing a session or a report says opens
 * either gate.
 */

/** Of one run, over all its sessions. */
export const CALLS_MAX = 100
/** Waiting for a person at once. */
const ASKED_MAX = 10
/**
 * As the card shows them. Room for a task of 64,000 characters for a session
 * server, where JSON writes a line end or a quote as two, and its other fields.
 */
export const ARGS_MAX = 150_000
const RESULT_MAX = 100_000
/** A call that runs longer was cut off: its request ends well before. */
const RUNNING_MS = 5 * 60_000

type By = { userId: string; name: string }

const OPEN: readonly ToolCallState[] = OPEN_CALLS
export const isOpen = (state: ToolCallState) => OPEN.includes(state)

/** A run whose session may ask. */
export const ASKING: FixState[] = ["starting", ...LISTENING]

async function appOf(db: DbTx, run: Pick<FixRun, "issueId">) {
  const { app } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { app: { select: { id: true, fixerTools: true } } },
  })
  return app
}

/** The run's state, which stays so until the transaction ends. */
async function heldState(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<FixState> {
  await tx.$queryRaw`SELECT "id" FROM "FixRun" WHERE "id" = ${id} FOR UPDATE`
  return (await tx.fixRun.findUniqueOrThrow({ where: { id } })).state
}

type Known = { tier: string; inputSchema: string | null }

type ToolReason = keyof typeof PCP.eachTime | null

/** Why a tool asks for each call, or null: a person may allow it for good. */
export async function whyEachTime(
  db: Db,
  tool: Known,
  issueId: string,
): Promise<ToolReason> {
  if (tool.tier === "destructive") return "destructive"
  if (tool.inputSchema === null) return "unknown"
  return (await fromAnonymous(db, issueId)) ? "anonymous" : null
}

/** Whether a tool does and takes what it did. */
export const unchanged = (before: Known, now: Known) =>
  before.tier === now.tier &&
  sameJson(
    JSON.parse(before.inputSchema ?? "null"),
    JSON.parse(now.inputSchema ?? "null"),
  )

/** Whether a person allowed the tool for this run, as it is now. */
async function given(
  tx: DbTx,
  run: Pick<FixRun, "id">,
  { tool, ...now }: Known & { tool: string },
): Promise<boolean> {
  const row = await tx.accessRequest.findUnique({
    where: {
      fixRunId_kind_name: { fixRunId: run.id, kind: "tool", name: tool },
    },
  })
  return (
    row?.state === "granted" &&
    row.decidedBy !== null &&
    row.tier !== null &&
    unchanged({ tier: row.tier, inputSchema: row.inputSchema }, now)
  )
}

/** Whether the run's session, or triage of its issue, may see tools at all. */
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
export const shownArgs = (args: unknown) => shown(JSON.stringify(args, null, 2))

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

/** To go on after "to", in the middle of a question. */
const doesOf = (said: string) =>
  oneLine(scrub(said), DOES_MAX)
    .replace(/^to\s+/i, "")
    .replace(/[\s.?!]+$/, "") || null

/** Its session asks for a call. It runs at once only if the tool is allowed. */
export async function askForCall(
  db: Db,
  run: FixRun,
  asked: {
    tool: string
    args: Record<string, unknown>
    does: string
    why: string
  },
  now: Date,
): Promise<Result<{ call: ToolCall }>> {
  const { tool } = asked
  const args = shownArgs(asked.args)
  if (args.length > ARGS_MAX) {
    return fail("INVALID", `arguments: at most ${ARGS_MAX} characters as JSON`)
  }
  // It stands for a value that only PCP knows: the card could not show it.
  if (holdsPcpPlaceholder(asked.args)) {
    return fail("INVALID", pcpErrors.standIn)
  }
  const mine = { fixRunId: run.id }
  if ((await db.toolCall.count({ where: mine })) >= CALLS_MAX) {
    return fail("RATE_LIMITED", "This run has made all the calls it may make.")
  }
  const found = await describeTool(db, run.orgId, tool)
  if (!found.ok) return found
  const each = await whyEachTime(db, found, run.issueId)
  const why = oneLine(scrub(asked.why), WHY_MAX)
  const does = doesOf(asked.does)
  // Read last, with the run held: it may have been stopped meanwhile, or the
  // tool taken off the list.
  const made = await db.$transaction(
    async (tx): Promise<Result<{ call: ToolCall; allowed: boolean }>> => {
      if (!ASKING.includes(await heldState(tx, run.id))) {
        return fail("CONFLICT", pcpErrors.over)
      }
      const app = await appOf(tx, run)
      if (!app.fixerTools) return fail("FORBIDDEN", pcpErrors.off)
      const of = { appId: app.id, tool }
      const kept = await tx.allowedTool.findUnique({
        where: { appId_tool: of },
      })
      const same = kept !== null && unchanged(kept, found)
      if (kept && !same) await tx.allowedTool.deleteMany({ where: of })
      const allowed =
        each === null && (same || (await given(tx, run, { ...found, tool })))
      if (!allowed) {
        const waiting = await tx.toolCall.findMany({
          where: { ...mine, state: "waiting" },
        })
        // Sent twice: one card.
        const twin = waiting.find(
          (row) => row.tool === tool && row.args === args,
        )
        if (twin) return ok({ call: twin, allowed })
        if (waiting.length >= ASKED_MAX) {
          return fail(
            "RATE_LIMITED",
            "Too many calls wait for an answer. Wait for those first.",
          )
        }
      }
      const call = await tx.toolCall.create({
        data: {
          ...mine,
          orgId: run.orgId,
          tool,
          tier: found.tier,
          inputSchema: found.inputSchema,
          args,
          does,
          why,
          createdAt: now,
          ...(allowed
            ? { state: "running", startedAt: now }
            : { state: "waiting", asked: true }),
        },
      })
      await note(
        tx,
        run,
        PCP.activity[allowed ? "uses" : "asks"](
          run.number,
          tool,
          why,
          oneLine(scrub(args), 500),
        ),
        now,
      )
      return ok({ call, allowed })
    },
  )
  if (!made.ok) return made
  const { call } = made
  if (!made.allowed) return ok({ call })
  await carryOut(db, call, found, now)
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
  if (always) {
    const each = await whyEachTime(db, call, run.issueId)
    if (each) return fail("INVALID", PCP.eachTime[each])
  }
  const yes = await db.$transaction(async (tx) => {
    if (isFinal(await heldState(tx, run.id))) return false
    const { count } = await tx.toolCall.updateMany({
      where: { id: call.id, state: "waiting" },
      data: { state: "approved", decidedBy: by.name },
    })
    if (count === 0) return false
    if (always) await allow(tx, run.issue.appId, call.tool, call)
    await note(tx, run, PCP.activity.allowed(call.tool, always), now, by)
    return true
  })
  if (!yes) return fail("CONFLICT", pcpErrors.answered)
  await wakeRepo(db, run.repoId, "tool allowed")
  return ok({ callId })
}

/** Keeps what the tool does and takes with it: the yes is for that. */
export async function allow(
  db: DbTx,
  appId: string,
  tool: string,
  { tier, inputSchema }: Known,
) {
  const as = { tier, inputSchema: inputSchema! }
  await db.allowedTool.upsert({
    where: { appId_tool: { appId, tool } },
    create: { appId, tool, ...as },
    update: as,
  })
}

/** What a tool does and takes, if a person may allow it for good. */
export async function allowable(
  db: Db,
  orgId: string,
  tool: string,
): Promise<Result<{ tier: string; inputSchema: string }>> {
  if (!TOOL_NAME.test(tool)) {
    return fail("INVALID", pcpErrors.toolName, { field: "tool" })
  }
  const found = await describeTool(db, orgId, tool)
  if (!found.ok) return found
  const { tier, inputSchema } = found
  if (tier === "destructive") {
    return fail("INVALID", PCP.eachTime.destructive, { field: "tool" })
  }
  if (inputSchema === null) {
    return fail("INVALID", PCP.eachTime.unknown, { field: "tool" })
  }
  return ok({ tier, inputSchema })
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
  const found = await allowable(db, orgId, tool)
  if (!found.ok) return found
  await allow(db, app.id, tool, found)
  const rows = await db.allowedTool.findMany({
    where: { appId: app.id },
    orderBy: { tool: "asc" },
  })
  return ok({ allowedTools: rows.map((row) => row.tool) })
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
  const tool = await describeTool(db, call.orgId, call.tool)
  // After that answer: the run may have been stopped meanwhile.
  const taken = await db.$transaction(async (tx) => {
    if (isFinal(await heldState(tx, call.fixRunId))) {
      await cancelCalls(tx, { id: call.id }, now)
      return false
    }
    const { count } = await tx.toolCall.updateMany({
      where: { id: call.id, state: "approved" },
      data: { state: "running", startedAt: now },
    })
    return count > 0
  })
  if (!taken) return
  const running = { ...call, state: "running" as const }
  const failed = (result: string) =>
    settleCall(db, running, { state: "failed", result }, now)
  if (!tool.ok) return failed(tool.message)
  // Yes was said to what the card showed.
  if (!unchanged(call, tool)) return failed(pcpErrors.changed)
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
    try {
      await withdrawRequest(db, orgId, requestId!)
    } catch (error) {
      console.error(
        "[pcp] withdrawal failed",
        error instanceof Error ? error.name : "error",
      )
    }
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
          app: {
            select: {
              name: true,
              repos: { select: { repo: { select: { private: true } } } },
            },
          },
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
  // One after another: they are few.
  const each = new Map<string, ToolReason>()
  for (const call of rows) {
    each.set(call.id, await whyEachTime(db, call, call.fixRun.issue.id))
  }
  return rows.map(({ fixRun, ...call }) => ({
    id: call.id,
    tool: call.tool,
    tier: call.tier,
    args: call.args,
    /** The fixer's words, as those of `why`. */
    does: call.does,
    why: call.why,
    /** Why it cannot be allowed for good, and stays with "once". */
    eachTime: each.get(call.id) ?? null,
    /** Whether all of the app's repositories are. Null: not known. */
    private: allPrivate(fixRun.issue.app.repos.map(({ repo }) => repo.private)),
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

/**
 * What the cards of these issues ask about a call, by issue, for mail. Without
 * the confidential ones: a fixer's words may tell what such an issue holds.
 */
export async function callQuestions(
  db: Db,
  issueIds: string[],
): Promise<Map<string, string>> {
  if (issueIds.length === 0) return new Map()
  const rows = await db.toolCall.findMany({
    where: {
      ...NEEDS_PERSON,
      fixRun: { issueId: { in: issueIds }, issue: { confidential: false } },
    },
    // The oldest is on the card, so it is the one that stays.
    orderBy: { createdAt: "desc" },
    select: { tool: true, does: true, fixRun: { select: { issueId: true } } },
  })
  return new Map(rows.map((row) => [row.fixRun.issueId, callQuestion(row)]))
}
