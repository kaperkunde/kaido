import { fail, ok, type Result } from "@kaperkunde/next-kit"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { z } from "zod"

import type {
  Fixer,
  FixerPermission,
  FixerPoll,
  FixerUsage,
} from "@/lib/core/contracts/fixer"
import { PERMISSION } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"

import { oneLine } from "./cut"

export { oneLine }

/**
 * Claude Code cloud sessions through a claude-sessions-mcp server: one owner's
 * own Claude account. Another agent sessions provider serves the same tools,
 * or some of them: a tool it does not have, or one it calls unsupported, is
 * something it cannot do, never a failure of the run. Kaido answers a session's
 * permission prompts only with a no. Everything a session returns is untrusted
 * text.
 */

export type ClaudeSessionsOptions = {
  /** The server's /mcp address. Usually an internal host. */
  url: string
  token: string
  /** Tests: answer requests in process. */
  fetch?: typeof fetch
  timeoutMs?: number
}

const text = z.string().nullish()

const loginStatus = z.object({
  signed_in: z.boolean(),
  email: text,
  plan: text,
})
const loginStart = z.object({ url: z.string(), expires_at: z.string() })
const loginFinish = z.object({ signed_in: z.boolean() })
const startSession = z.object({ session_id: text, url: text })
const sessionStatus = z.object({
  state: z.string(),
  pending_permission: z.unknown().optional(),
  pending_question: z.unknown().optional(),
  // Newest first. One it cannot read is as if there were none.
  messages: z
    .array(z.object({ text: z.string(), at: text }))
    .optional()
    .catch(undefined),
})
const getSession = z.object({
  session: z.object({
    branch: text,
    summary: text,
    pending_permission: z.unknown().optional(),
  }),
})
const usageWindow = z.object({ used_percent: z.number(), resets_at: text })
const planUsage = z.object({
  five_hour: usageWindow.nullish(),
  weekly: z.array(usageWindow.extend({ key: text })).nullish(),
  extra_usage: z
    .object({ enabled: z.boolean(), used_percent: z.number().nullish() })
    .nullish(),
})

const timeOf = (value: string | null | undefined): Date | null => {
  const time = new Date(value ?? NaN)
  return Number.isNaN(time.getTime()) ? null : time
}

const BLOCKED: Record<string, string> = {
  needs_permission: PERMISSION.waits,
  needs_answer: "The session asks a question.",
  stalled: "The session lost contact with its environment.",
}

const fields = z.record(z.string(), z.unknown())

/** A tool's input, also where the server sends it as text. */
function readInput(input: unknown): unknown {
  if (typeof input !== "string") return fields.safeParse(input).data?.command
  try {
    return fields.safeParse(JSON.parse(input)).data?.command ?? input
  } catch {
    return input
  }
}

/**
 * What there is of a pending permission. The server says so where a command is
 * too long to show, or may leave out all of it: a request can be declined
 * without.
 */
function readPermission(pending: unknown): FixerPermission {
  const given = fields.safeParse(pending).data ?? {}
  const first = (...values: unknown[]) =>
    values.find((value) => typeof value === "string" && value.trim() !== "") as
      string | undefined
  const id = first(given.request_id)
  const tool = first(given.tool_name, given.tool)
  const withheld = first(given.input_withheld)
  const described = first(given.description)
  const wants =
    first(given.command, readInput(given.input)) ??
    first([withheld, described].filter(Boolean).join(" "))
  const why = first(given.reason, given.decision_reason)
  return {
    ...(id ? { id } : {}),
    ...(tool ? { tool } : {}),
    ...(wants ? { wants } : {}),
    ...(why ? { why } : {}),
  }
}

/**
 * How a server says it has no such tool, or does not do that: the SDKs' own
 * words for an unknown tool, or an answer that starts "unsupported".
 */
const LACKS =
  /^(?:MCP error -32\d{3}: )?(?:tool \S+ (?:not found|disabled)|unknown tool\b|unsupported\b)/i

/** `NOT_FOUND`: the server has no way to do it. */
const lacking = () => fail("NOT_FOUND", "The fixer cannot do that.")

const lacks = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === -32601 ||
  LACKS.test(error instanceof Error ? error.message : "")

/**
 * Whether `start_session` takes `connectors`. It is left out only where the
 * server's closed schema has no such argument: left out where it has one, the
 * session would get the owner's connectors.
 */
async function takesConnectors(client: Client): Promise<boolean> {
  const { tools } = await client.listTools()
  const schema = tools.find(
    (tool) => tool.name === "start_session",
  )?.inputSchema
  return !(
    schema?.additionalProperties === false &&
    !("connectors" in (schema.properties ?? {}))
  )
}

/** The server's error for a session that runs without one of its repositories. */
const STARTED_WITHOUT = /^Session ([A-Za-z0-9_-]+) started \(/

export function claudeSessionsFixer(options: ClaudeSessionsOptions): Fixer {
  const timeout = options.timeoutMs ?? 45_000

  /** One stateless tool call. Never throws: failures come back. */
  async function call<S extends z.ZodType>(
    name: string,
    args: Record<string, unknown> | ((client: Client) => Promise<object>),
    schema: S,
  ): Promise<Result<{ data: z.output<S> }>> {
    const client = new Client({ name: "kaido", version: "0.1.0" })
    try {
      const transport = new StreamableHTTPClientTransport(
        new URL(options.url),
        {
          requestInit: {
            headers: { authorization: `Bearer ${options.token}` },
          },
          ...(options.fetch ? { fetch: options.fetch } : {}),
        },
      )
      await client.connect(transport, { timeout })
      const given = typeof args === "function" ? await args(client) : args
      const result = await client.callTool(
        { name, arguments: given as Record<string, unknown> },
        { timeout },
      )
      if (result.isError) {
        const said = result.content.find((part) => part.type === "text")
        if (LACKS.test(said?.text?.trim() ?? "")) return lacking()
        return fail(
          "INVALID",
          oneLine(said?.text ?? "The fixer refused the request."),
        )
      }
      const parsed = schema.safeParse(result.structuredContent)
      return parsed.success
        ? ok({ data: parsed.data as z.output<S> })
        : fail("UNAVAILABLE", "The fixer sent an answer Kaido cannot read.")
    } catch (error) {
      if (lacks(error)) return lacking()
      // The error may name the address: say only that it did not answer.
      return fail("UNAVAILABLE", "The fixer did not answer.")
    } finally {
      await client.close().catch(() => {})
    }
  }

  async function usage(): Promise<Result<FixerUsage>> {
    const result = await call("plan_usage", {}, planUsage)
    if (!result.ok) return result
    const { five_hour, weekly, extra_usage } = result.data
    const windows = [
      ...(five_hour ? [{ ...five_hour, key: "five_hour" }] : []),
      ...(weekly ?? []),
    ]
    return ok({
      windows: windows.map(({ key, used_percent, resets_at }) => ({
        usedPercent: used_percent,
        resetsAt: timeOf(resets_at),
        shared: key === "five_hour" || key === "seven_day",
      })),
      extra:
        extra_usage?.enabled === true &&
        (extra_usage.used_percent ?? 100) < 100,
    })
  }

  /**
   * Until when the account is out of usage, by what the plan says now: every
   * session stops on a shared window that is full. Nothing where the provider
   * cannot say, or where paid extra usage goes on.
   */
  async function fullUntil(): Promise<string | null> {
    const plan = await usage()
    if (!plan.ok || plan.extra) return null
    const resets = plan.windows
      .filter((window) => window.shared && window.usedPercent >= 100)
      .map((window) => window.resetsAt?.getTime() ?? NaN)
      .filter((time) => time > Date.now())
    return resets.length ? new Date(Math.max(...resets)).toISOString() : null
  }

  return {
    async status() {
      const result = await call("login_status", {}, loginStatus)
      // A provider with no sign-in of its own (it has a key) is ready.
      if (!result.ok) {
        return result.code === "NOT_FOUND" ? ok({ signedIn: true }) : result
      }
      const { signed_in, email, plan } = result.data
      const detail = [email, plan].filter(Boolean).join(" · ")
      return ok({
        signedIn: signed_in,
        ...(signed_in && detail ? { detail: oneLine(detail, 120) } : {}),
      })
    },

    usage,

    async loginStart() {
      const result = await call("login_start", {}, loginStart)
      if (!result.ok) return result
      const expiresAt = new Date(result.data.expires_at)
      // It is drawn as a link.
      if (
        !/^https:\/\//i.test(result.data.url) ||
        Number.isNaN(expiresAt.getTime())
      ) {
        return fail("UNAVAILABLE", "The fixer sent no usable sign-in link.")
      }
      return ok({ url: result.data.url, expiresAt })
    },

    async loginFinish(code) {
      const result = await call("login_finish", { code }, loginFinish)
      // Its own words are not passed on: they could repeat the code.
      if (!result.ok) {
        return result.code === "UNAVAILABLE"
          ? result
          : fail("INVALID", "That code did not work. Start again.")
      }
      return result.data.signed_in
        ? ok()
        : fail("INVALID", "That code did not work. Start again.")
    },

    async start(run) {
      const result = await call(
        "start_session",
        async (client) => ({
          repo: run.repo,
          task: run.task,
          branch: run.baseBranch,
          // Only named when there are any: a server without it goes on working.
          ...(run.readRepos?.length ? { extra_repos: run.readRepos } : {}),
          title: oneLine(run.title, 200) || "Kaido fix",
          ...(run.environmentId ? { environment_id: run.environmentId } : {}),
          // The session gets none of the owner's connectors.
          ...((await takesConnectors(client)) ? { connectors: false } : {}),
        }),
        startSession,
      )
      if (!result.ok) {
        // It started without a repository it was to have, and works on: nobody
        // would watch it.
        const left = STARTED_WITHOUT.exec(result.message)?.[1]
        if (!left || !run.readRepos?.length) return result
        const stopped = await call(
          "interrupt_session",
          { session_id: left },
          z.looseObject({}),
        )
        const archived = await call(
          "archive_session",
          { session_id: left },
          z.object({ archived: z.boolean() }),
        )
        return stopped.ok && archived.ok && archived.data.archived
          ? fail("INVALID", READS.noAccess(run.readRepos))
          : fail("CONFLICT", READS.mayStillRun(run.readRepos))
      }
      const { session_id: externalId, url } = result.data
      if (!externalId) {
        return fail("UNAVAILABLE", "The fixer did not name the new session.")
      }
      return ok({
        externalId,
        url: url && /^https:\/\//i.test(url) ? url : null,
      })
    },

    async poll(externalId) {
      const status = await call(
        "session_status",
        // messages: the session's own words, whole. get_session's summary is
        // a line written about the turn, not what it said.
        { session_id: externalId, events: 1, messages: 1 },
        sessionStatus,
      )
      if (!status.ok) return status
      const session = await call(
        "get_session",
        { session_id: externalId },
        getSession,
      )
      if (!session.ok) return session

      const reported = status.data.state
      const state: FixerPoll["state"] =
        reported === "waiting"
          ? "turn_ended"
          : reported === "done"
            ? "gone"
            : reported in BLOCKED
              ? "blocked"
              : "working"
      const { branch, summary, pending_permission } = session.data.session
      // Only of a turn that ended: that is when a limit can have stopped it.
      const limitedUntil = state === "turn_ended" ? await fullUntil() : null
      const last = state === "blocked" ? undefined : status.data.messages?.[0]
      return ok({
        ...(last
          ? {
              lastMessage: {
                text: last.text,
                ...(last.at ? { at: last.at } : {}),
              },
            }
          : {}),
        state,
        ...(limitedUntil ? { limitedUntil } : {}),
        ...(branch ? { branch } : {}),
        ...(summary ? { summary: oneLine(summary, 500) } : {}),
        ...(state === "blocked" ? { blockedOn: BLOCKED[reported] } : {}),
        ...(reported === "needs_permission"
          ? {
              permission: readPermission(
                status.data.pending_permission ?? pending_permission,
              ),
            }
          : {}),
      })
    },

    async send(externalId, message) {
      const result = await call(
        "send_message",
        { session_id: externalId, message },
        z.object({ sent: z.boolean() }),
      )
      if (!result.ok) return result
      return result.data.sent
        ? ok()
        : fail("UNAVAILABLE", "The session did not take the message.")
    },

    async decline(externalId, message, id) {
      let requestId = id
      // The server takes an answer only for the request it names.
      if (!requestId) {
        const session = await call(
          "get_session",
          { session_id: externalId },
          getSession,
        )
        if (!session.ok) return session
        requestId = readPermission(session.data.session.pending_permission).id
        if (!requestId) {
          return fail("CONFLICT", "The session shows no request to decline.")
        }
      }
      const result = await call(
        "answer_permission",
        {
          session_id: externalId,
          request_id: requestId,
          decision: "deny",
          message,
        },
        z.looseObject({}),
      )
      return result.ok ? ok() : result
    },

    async stop(externalId) {
      const result = await call(
        "interrupt_session",
        { session_id: externalId },
        z.object({ sent: z.boolean() }),
      )
      return result.ok ? ok() : result
    },

    async archive(externalId) {
      const result = await call(
        "archive_session",
        { session_id: externalId },
        z.object({ archived: z.boolean() }),
      )
      return result.ok ? ok() : result
    },

    async unarchive(externalId) {
      const result = await call(
        "unarchive_session",
        { session_id: externalId },
        z.object({ unarchived: z.boolean() }),
      )
      if (!result.ok) return result
      return result.data.unarchived
        ? ok()
        : fail("INVALID", "The session did not come back.")
    },
  }
}
