import {
  ENVIRONMENT_ID,
  ERROR_KEY,
  ModelListSchema,
  PlanUsageSchema,
  PROVIDERS,
  ProviderInfoSchema,
  SessionDetailSchema,
  SignInStatusSchema,
  TokenUsageSchema,
  type Capability,
} from "@kaperkunde/agent-sessions"
import { fail, ok, type Result } from "@kaperkunde/next-kit"
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client"
import { z } from "zod"

import { READS_MAX } from "@/lib/core/contracts/reads"
import type {
  Fixer,
  FixerPermission,
  FixerPoll,
  FixerStatus,
  FixerUsage,
} from "@/lib/core/contracts/fixer"
import { PERMISSION } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"
import { READS } from "@/lib/strings/reads"

import { oneLine } from "./cut"

export { oneLine }

/**
 * Sessions through an agent sessions server (`@kaperkunde/agent-sessions`),
 * claude-sessions-mcp first: one owner's own account. `provider_info` says
 * what the provider can do; a server without it is Claude's. A tool it does
 * not have, or one it calls unsupported, is something it cannot do, never a
 * failure of the run. Kaido answers a session's permission prompts only with a
 * no. Everything a session returns is untrusted text.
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

// The protocol's own schemas, narrowed to what Kaido reads: a server from
// before the protocol leaves out the rest.
const loginStatus = SignInStatusSchema.pick({
  signed_in: true,
  email: true,
  plan: true,
}).partial({ email: true, plan: true })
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
    // With no branch: why it cannot say whether one was pushed.
    pending_note: text.catch(undefined),
    summary: text,
    model: text.catch(undefined),
    pending_permission: z.unknown().optional(),
    limited: SessionDetailSchema.shape.limited.optional().catch(undefined),
  }),
})
const madeEnvironment = z.object({
  environment: z.object({ id: z.string().regex(ENVIRONMENT_ID) }),
  note: text.catch(undefined),
})
/** An argument some servers have beside the protocol's: what it checks out. */
const boundTo = z.object({ maxItems: z.number().int().positive().optional() })
const planUsage = PlanUsageSchema.pick({
  five_hour: true,
  weekly: true,
  extra_usage: true,
})
const tokenUsage = TokenUsageSchema.pick({ budget: true })
// A later version may name capabilities this one does not know.
const providerInfo = ProviderInfoSchema.pick({ capabilities: true }).extend({
  capabilities: z.array(z.string()),
  // Its kind: codex_cloud, for example.
  provider: ProviderInfoSchema.shape.provider.optional().catch(undefined),
  name: ProviderInfoSchema.shape.name.optional().catch(undefined),
  // One limit it cannot read does not cost the other.
  limits: z
    .object({
      extra_repos: ProviderInfoSchema.shape.limits.shape.extra_repos
        .optional()
        .catch(undefined),
      task_chars: z.number().positive().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
})
type Model = z.output<typeof ModelListSchema>["models"][number]

/** What a server with no `provider_info` can do: claude-sessions-mcp. */
const CLAUDE = PROVIDERS.find(
  (profile) => profile.kind === "claude_code_cloud",
)!
/**
 * What a server takes that names no limit: one from before `provider_info`. Not
 * the package's default, which may grow without those servers.
 */
export const TASK_CHARS_UNSAID = 20_000
/** A fix reads much code: a model with less room than this is passed over. */
const CONTEXT_MIN = 64_000
/** An upgraded provider is noticed after this long. */
const PROFILE_MS = 5 * 60_000
/** A provider may wait until the environment can be used. */
const MAKING_MS = 150_000
/** How many repositories one is bound to where the server names no limit. */
const BOUND_MAX = 10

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

/** A code of the protocol's own, where the server gives one. */
const errorCode = z.object({ code: z.string() })
const codeIn = (meta: Record<string, unknown> | undefined) =>
  errorCode.safeParse(meta?.[ERROR_KEY]).data?.code

/** How Codex cloud's server refuses a message while a turn runs. */
const BUSY = /^Session is (?:busy|already working)\b/i

/**
 * The server's error for a start that failed once there was, or may be, a
 * session: one that runs without one of its repositories, for example.
 */
const STARTED = /^Session (\S{1,200}) started \(/
const MAY_HAVE_STARTED = /^A session may have started \(/

/**
 * What a fix runs on where there is a choice: the provider's default, unless it
 * is known not to do for one. Then the model with the most room.
 */
function pickModel(models: Model[]): string | undefined {
  const able = models.filter((model) => model.tools !== false)
  const room = (model: Model) => model.context_tokens ?? CONTEXT_MIN
  const usual = able.find((model) => model.default)
  if (usual && room(usual) >= CONTEXT_MIN) return usual.id
  return able.toSorted((a, b) => room(b) - room(a))[0]?.id
}

export function claudeSessionsFixer(options: ClaudeSessionsOptions): Fixer {
  const timeout = options.timeoutMs ?? 45_000

  type Profile = {
    capabilities: readonly string[]
    kind?: string
    name?: string
    readRepos?: number
    taskChars: number
  }
  let known: (Profile & { at: number }) | null = null

  /** What the provider is and can do, or why it cannot be asked. */
  async function profile(fresh = false): Promise<Result<Profile>> {
    if (!fresh && known && Date.now() - known.at < PROFILE_MS) return ok(known)
    const info = await call("provider_info", {}, providerInfo)
    if (!info.ok && info.code !== "NOT_FOUND") return info
    const { capabilities, name } = info.ok ? info.data : CLAUDE
    const kind = info.ok ? info.data.provider : CLAUDE.kind
    const limits = info.ok ? info.data.limits : undefined
    known = {
      at: Date.now(),
      capabilities,
      ...(kind ? { kind } : {}),
      ...(name ? { name: oneLine(name, 60) } : {}),
      ...(limits?.extra_repos === undefined
        ? {}
        : { readRepos: limits.extra_repos }),
      taskChars: limits?.task_chars ?? TASK_CHARS_UNSAID,
    }
    return ok(known)
  }

  /** Whether it can. While it cannot be asked, the call itself will tell. */
  async function can(capability: Capability): Promise<boolean> {
    const result = await profile()
    return !result.ok || result.capabilities.includes(capability)
  }

  /**
   * For a session whose provider cannot tell whether it pushed. Codex cloud
   * gives each one a branch of its own, named after the session.
   */
  async function unsureOf(externalId: string): Promise<FixerPoll["unsure"]> {
    const about = await profile()
    return about.ok && about.kind === "codex_cloud"
      ? { branch: `codex/${externalId}` }
      : {}
  }

  /** A connection for one request. Never throws: failures come back. */
  async function connected<T extends object>(
    ask: (client: Client) => Promise<Result<T>>,
  ): Promise<Result<T>> {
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
      return await ask(client)
    } catch (error) {
      if (lacks(error)) return lacking()
      // The error may name the address: say only that it did not answer.
      return fail("UNAVAILABLE", "The fixer did not answer.")
    } finally {
      await client.close().catch(() => {})
    }
  }

  /** How it makes environments, where it says that it does. */
  async function making(
    capabilities: readonly string[],
  ): Promise<FixerStatus["environments"]> {
    if (!capabilities.includes("environments.create")) return undefined
    const listed = await connected(async (client) =>
      ok(await client.listTools({}, { timeout })),
    )
    const tool = listed.ok
      ? listed.tools.find(({ name }) => name === "create_environment")
      : undefined
    if (!tool) return undefined
    const repos = boundTo.safeParse(tool.inputSchema.properties?.repos).data
    return { repos: repos ? (repos.maxItems ?? BOUND_MAX) : null }
  }

  /** One stateless tool call. */
  async function call<S extends z.ZodType>(
    name: string,
    args: Record<string, unknown>,
    schema: S,
    /** Gets the code of an error, where the server gives one. */
    onCode?: (code: string | undefined) => void,
    within = timeout,
  ): Promise<Result<{ data: z.output<S> }>> {
    return connected(async (client) => {
      const result = await client.callTool(
        { name, arguments: args },
        { timeout: within },
      )
      if (result.isError) {
        const said = result.content.find((part) => part.type === "text")
        const code = codeIn(result._meta)
        onCode?.(code)
        if (code === "unsupported" || LACKS.test(said?.text?.trim() ?? "")) {
          return lacking()
        }
        return fail(
          "INVALID",
          oneLine(said?.text ?? "The fixer refused the request."),
        )
      }
      const parsed = schema.safeParse(result.structuredContent)
      return parsed.success
        ? ok({ data: parsed.data as z.output<S> })
        : fail("UNAVAILABLE", "The fixer sent an answer Kaido cannot read.")
    })
  }

  /** A token budget, where there is one, is one window every session shares. */
  async function budgetUsage(): Promise<Result<FixerUsage>> {
    const result = await call("token_usage", {}, tokenUsage)
    if (!result.ok) return result
    const { budget } = result.data
    // With none set, how much is left cannot be said.
    if (!budget) return lacking()
    return ok({
      windows: [
        {
          usedPercent: budget.used_percent,
          resetsAt: timeOf(budget.resets_at),
          shared: true,
        },
      ],
      extra: false,
      budget: true,
    })
  }

  async function usage(): Promise<Result<FixerUsage>> {
    if (!(await can("usage.plan"))) {
      return (await can("usage.tokens")) ? budgetUsage() : lacking()
    }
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
      // Asked afresh: with no sign-in, this is all that says it answers.
      const about = await profile(true)
      if (!about.ok) return about
      const { capabilities, name, readRepos, taskChars } = about
      const environments = await making(capabilities)
      const is = {
        ...(environments ? { environments } : {}),
        ...(name ? { name } : {}),
        ...(readRepos === undefined ? {} : { readRepos }),
        taskChars,
      }
      // A provider with no sign-in of its own (it has a key) is ready.
      const ready = ok({ ...is, signedIn: true, signsIn: false })
      if (!capabilities.includes("signin")) return ready
      const result = await call("login_status", {}, loginStatus)
      if (!result.ok) return result.code === "NOT_FOUND" ? ready : result
      const { signed_in, email, plan } = result.data
      const detail = [email, plan].filter(Boolean).join(" · ")
      return ok({
        ...is,
        signedIn: signed_in,
        ...(signed_in && detail ? { detail: oneLine(detail, 120) } : {}),
      })
    },

    usage,

    async loginStart() {
      if (!(await can("signin"))) return lacking()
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
      if (!(await can("signin"))) return lacking()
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
      // Without the list it starts on the provider's default.
      const listed = (await can("models"))
        ? await call("list_models", {}, ModelListSchema.pick({ models: true }))
        : null
      const model = listed?.ok ? pickModel(listed.data.models) : undefined
      const about = await profile()
      const all = run.readRepos ?? []
      const limit = (about.ok ? about.readRepos : undefined) ?? READS_MAX
      const reads = all.slice(0, limit)
      // What does not fit is named in the task: the session can still get it.
      const readsLeft = all.slice(reads.length)
      const told = `${run.task}\n\n${READS.notCloned(readsLeft)}`
      const { taskChars } = about.ok ? about : { taskChars: TASK_CHARS_UNSAID }
      const task =
        readsLeft.length > 0 && told.length <= taskChars ? told : run.task
      const result = await call(
        "start_session",
        {
          repo: run.repo,
          task,
          branch: run.baseBranch,
          // Only named when there are any: a server without it goes on working.
          ...(reads.length > 0 ? { extra_repos: reads } : {}),
          title: oneLine(run.title, 200) || "Kaido fix",
          ...(run.environmentId ? { environment_id: run.environmentId } : {}),
          ...(model ? { model } : {}),
          // The session gets none of the owner's connectors. A provider that
          // has none to give takes this too.
          connectors: false,
        },
        startSession,
      )
      if (!result.ok) {
        const mayRun = fail(
          "CONFLICT",
          reads.length > 0 ? READS.mayStillRun(reads) : FIXERS.mayStillRun,
        )
        if (MAY_HAVE_STARTED.test(result.message)) return mayRun
        // It started without something it was to have, and works on: nobody
        // would watch it.
        const left = STARTED.exec(result.message)?.[1]
        if (!left) return result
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
        if (!stopped.ok || !archived.ok || !archived.data.archived)
          return mayRun
        return fail(
          "INVALID",
          reads.length > 0 ? READS.noAccess(reads) : result.message,
        )
      }
      const { session_id: externalId, url } = result.data
      if (!externalId) {
        return fail("UNAVAILABLE", "The fixer did not name the new session.")
      }
      return ok({
        externalId,
        url: url && /^https:\/\//i.test(url) ? url : null,
        ...(model ? { model } : {}),
        ...(readsLeft.length > 0 ? { readsLeft } : {}),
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
              : reported === "unknown"
                ? "unknown"
                : "working"
      const {
        branch,
        pending_note,
        summary,
        model,
        pending_permission,
        limited,
      } = session.data.session
      // The provider's own word, where it gives one. Else, of a turn that
      // ended (when a limit can have stopped it), what the usage says.
      const limitedUntil = limited
        ? timeOf(limited.until)?.toISOString()
        : state === "turn_ended"
          ? await fullUntil()
          : null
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
        ...(limited && !limitedUntil ? { limited: true } : {}),
        ...(branch
          ? { branch }
          : pending_note?.trim() || state === "unknown"
            ? { unsure: await unsureOf(externalId) }
            : {}),
        ...(model ? { model: oneLine(model, 80) } : {}),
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
      let code: string | undefined
      const result = await call(
        "send_message",
        { session_id: externalId, message },
        z.object({ sent: z.boolean() }),
        (given) => (code = given),
      )
      if (!result.ok) {
        if (result.code !== "INVALID") return result
        const busy = fail("CONFLICT", result.message)
        if (BUSY.test(result.message)) return busy
        // "refused" says that nothing was done. Of a session at work that is
        // taken to be for its turn: it is tried again after that.
        if (code !== "refused") return result
        const status = await call(
          "session_status",
          { session_id: externalId, events: 1, messages: 1 },
          sessionStatus,
        )
        return status.ok && status.data.state === "working" ? busy : result
      }
      return result.data.sent
        ? ok()
        : fail("UNAVAILABLE", "The session did not take the message.")
    },

    async decline(externalId, message, id) {
      if (!(await can("prompts"))) return lacking()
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
        z.object({
          sent: z.boolean(),
          acknowledged: z.boolean().optional().catch(undefined),
        }),
      )
      if (!result.ok) return result
      const { acknowledged } = result.data
      return ok(acknowledged === undefined ? {} : { acknowledged })
    },

    async archive(externalId) {
      if (!(await can("archive"))) return lacking()
      const result = await call(
        "archive_session",
        { session_id: externalId },
        z.object({ archived: z.boolean() }),
      )
      return result.ok ? ok() : result
    },

    async unarchive(externalId) {
      if (!(await can("archive"))) return lacking()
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

    async makeEnvironment({ name, host, repos }) {
      if (!(await can("environments.create"))) return lacking()
      const result = await call(
        "create_environment",
        {
          name,
          // What installs need. Kaido's host is all that is added.
          default_hosts: true,
          allowed_hosts: [host],
          ...(repos ? { repos } : {}),
        },
        madeEnvironment,
        undefined,
        Math.max(timeout, MAKING_MS),
      )
      if (!result.ok) return result
      const { environment, note } = result.data
      return ok({ id: environment.id, note: oneLine(note ?? "", 600) })
    },
  }
}
