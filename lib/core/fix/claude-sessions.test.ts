import { ERROR_KEY, type ProviderInfoSchema } from "@kaperkunde/agent-sessions"
import {
  createMcpHandler,
  McpServer,
  type CallToolResult,
} from "@modelcontextprotocol/server"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { READS } from "@/lib/strings/reads"

import { claudeSessionsFixer } from "./claude-sessions"

/** A claude-sessions-mcp in process: the tools Kaido calls, answered by hand. */
function fakeServer(
  lacks: string[] = [],
  about?: Partial<z.input<typeof ProviderInfoSchema>>,
) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const answers: Record<string, unknown> = {
    ...(about ? { provider_info: about } : {}),
    login_status: { signed_in: true, email: "me@example.org", plan: "max" },
    login_start: {
      url: "https://claude.example/sign-in",
      expires_at: "2030-01-01T00:00:00.000Z",
    },
    login_finish: { signed_in: true },
    start_session: {
      session_id: "cse_1",
      url: "https://claude.example/code/cse_1",
    },
    session_status: { state: "working" },
    get_session: { session: { branch: "claude/task-abc", summary: null } },
    interrupt_session: { sent: true },
    send_message: { sent: true, interrupted: null },
    archive_session: { archived: true },
    answer_permission: { answered: true },
    unarchive_session: { unarchived: true },
    plan_usage: {
      summary: "…",
      five_hour: {
        key: "five_hour",
        label: "5 hours",
        used_percent: 57,
        resets_at: "2030-01-01T18:40:00.000Z",
      },
      weekly: [
        {
          key: "seven_day",
          label: "Week",
          used_percent: 85.5,
          resets_at: null,
        },
        {
          key: "seven_day_opus",
          label: "Opus",
          used_percent: 100,
          resets_at: "soon",
        },
      ],
      extra_usage: {
        enabled: true,
        used_percent: 100,
        used_credits: null,
        monthly_limit: null,
      },
    },
  }
  const errors: Record<string, string> = {}
  const codes: Record<string, string> = {}
  const seen: (string | null)[] = []
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "fake", version: "0" })
      for (const name of Object.keys(answers)) {
        if (lacks.includes(name)) continue
        server.registerTool(
          name,
          { inputSchema: z.looseObject({}) },
          async (args): Promise<CallToolResult> => {
            calls.push({ name, args })
            const error = errors[name]
            if (error) {
              return {
                content: [{ type: "text", text: error }],
                isError: true,
                ...(codes[name]
                  ? { _meta: { [ERROR_KEY]: { code: codes[name] } } }
                  : {}),
              }
            }
            return {
              content: [{ type: "text", text: "ok" }],
              structuredContent: answers[name] as Record<string, unknown>,
            }
          },
        )
      }
      return server
    },
    { legacy: "stateless" },
  )
  const fixer = claudeSessionsFixer({
    url: "http://claude-sessions:8080/mcp",
    token: "test-token-0123456789",
    fetch: async (input, init) => {
      const request = new Request(input as string, init)
      seen.push(request.headers.get("authorization"))
      return handler.fetch(request)
    },
  })
  return { fixer, calls, answers, errors, codes, seen }
}

const run = {
  repo: "acme/app",
  baseBranch: "main",
  task: "Fix it",
  title: "Kaido fix #1\nwith a second line",
}

describe("the claude-sessions fixer", () => {
  it("reads what the plan still allows", async () => {
    const { fixer, answers, errors } = fakeServer()
    expect(await fixer.usage()).toEqual({
      ok: true,
      extra: false,
      windows: [
        {
          usedPercent: 57,
          resetsAt: new Date("2030-01-01T18:40:00.000Z"),
          shared: true,
        },
        { usedPercent: 85.5, resetsAt: null, shared: true },
        { usedPercent: 100, resetsAt: null, shared: false },
      ],
    })
    answers.plan_usage = {
      five_hour: null,
      weekly: [],
      extra_usage: {
        enabled: true,
        used_percent: 12,
        used_credits: null,
        monthly_limit: null,
      },
    }
    expect(await fixer.usage()).toMatchObject({ extra: true, windows: [] })
    errors.plan_usage = "Tool plan_usage not found"
    expect(await fixer.usage()).toMatchObject({ ok: false })
  })

  it("says a stopped session is out of usage, as the plan says", async () => {
    const { fixer, answers, calls, errors } = fakeServer()
    const full = {
      five_hour: {
        key: "five_hour",
        label: "5 hours",
        used_percent: 100,
        resets_at: "2030-01-01T18:40:00.000Z",
      },
      weekly: [
        {
          key: "seven_day_opus",
          label: "Opus",
          used_percent: 100,
          resets_at: null,
        },
      ],
      extra_usage: null,
    }
    answers.plan_usage = full
    // At work, its plan is not read.
    expect(await fixer.poll("cse_1")).not.toHaveProperty("limitedUntil")
    expect(calls.map((one) => one.name)).not.toContain("plan_usage")

    answers.session_status = { state: "waiting" }
    expect(await fixer.poll("cse_1")).toMatchObject({
      state: "turn_ended",
      limitedUntil: "2030-01-01T18:40:00.000Z",
    })
    for (const plan of [
      { ...full, five_hour: { ...full.five_hour, used_percent: 99 } },
      {
        ...full,
        extra_usage: {
          enabled: true,
          used_percent: 3,
          used_credits: null,
          monthly_limit: null,
        },
      },
    ]) {
      answers.plan_usage = plan
      expect(await fixer.poll("cse_1")).not.toHaveProperty("limitedUntil")
    }
    errors.plan_usage = "unsupported: usage.plan"
    const poll = await fixer.poll("cse_1")
    expect(poll).toMatchObject({ ok: true, state: "turn_ended" })
    expect(poll).not.toHaveProperty("limitedUntil")
  })

  it("tells nothing pushed from a push that is not known", async () => {
    const { fixer, answers } = fakeServer()
    answers.session_status = { state: "waiting" }
    const see = (branch: string | null, pending_note?: string | null) => {
      answers.get_session = { session: { branch, summary: null, pending_note } }
      return fixer.poll("s-1")
    }
    expect(await see(null)).not.toHaveProperty("unsure")
    expect(await see(null, null)).not.toHaveProperty("unsure")
    const named = await see("codex/s-1", "What is on it is not verified.")
    expect(named).toMatchObject({ branch: "codex/s-1" })
    expect(named).not.toHaveProperty("unsure")
    // Only of Codex cloud is it known where the push would be.
    expect(await see(null, "It is not known.")).toMatchObject({ unsure: {} })

    const codex = fakeServer([], {
      provider: "codex_cloud",
      capabilities: [],
    })
    codex.answers.session_status = { state: "waiting" }
    codex.answers.get_session = {
      session: { branch: null, pending_note: "It is not known." },
    }
    const poll = await codex.fixer.poll("s-1")
    expect(poll).toMatchObject({ unsure: { branch: "codex/s-1" } })
    expect(poll).not.toHaveProperty("branch")

    // One it lost: it need not say that it does not know the branch either.
    codex.answers.session_status = { state: "unknown" }
    codex.answers.get_session = { session: { branch: null } }
    expect(await codex.fixer.poll("s-1")).toMatchObject({
      state: "unknown",
      unsure: { branch: "codex/s-1" },
    })
  })

  it("takes a tool a provider lacks as something it cannot do", async () => {
    const { fixer, errors } = fakeServer([
      "login_status",
      "plan_usage",
      "archive_session",
    ])
    // With no sign-in it is ready.
    expect(await fixer.status()).toEqual({
      ok: true,
      name: "Claude Code cloud",
      taskChars: 20_000,
      signedIn: true,
      signsIn: false,
    })
    for (const result of [await fixer.usage(), await fixer.archive("s")]) {
      expect(result).toMatchObject({ ok: false, code: "NOT_FOUND" })
    }
    errors.unarchive_session = "Unsupported: this provider has no archive."
    expect(await fixer.unarchive("s")).toMatchObject({ code: "NOT_FOUND" })
    errors.unarchive_session = "It asks for a trusted device."
    expect(await fixer.unarchive("s")).toMatchObject({ code: "INVALID" })
  })

  it("starts a session with no connectors, with the bearer token", async () => {
    const server = fakeServer()
    expect(await server.fixer.start(run)).toEqual({
      ok: true,
      externalId: "cse_1",
      url: "https://claude.example/code/cse_1",
    })
    expect(server.calls).toEqual([
      {
        name: "start_session",
        args: {
          repo: "acme/app",
          task: "Fix it",
          branch: "main",
          connectors: false,
          title: "Kaido fix #1 with a second line",
        },
      },
    ])
    expect(new Set(server.seen)).toEqual(
      new Set(["Bearer test-token-0123456789"]),
    )
  })

  it("names the repositories to read, and only when there are any", async () => {
    const server = fakeServer()
    await server.fixer.start({ ...run, readRepos: ["acme/ui"] })
    expect(server.calls[0]?.args.extra_repos).toEqual(["acme/ui"])
    await server.fixer.start({ ...run, readRepos: [] })
    expect(server.calls[1]?.args).not.toHaveProperty("extra_repos")
  })

  it("names no more than five where the provider gives no limit", async () => {
    const server = fakeServer()
    const names = ["a", "b", "c", "d", "e", "f"].map((name) => `acme/${name}`)
    expect(
      await server.fixer.start({ ...run, readRepos: names }),
    ).toMatchObject({ ok: true, readsLeft: ["acme/f"] })
    expect(server.calls[0]?.args.extra_repos).toEqual(names.slice(0, 5))
    expect(server.calls[0]?.args.task).toContain("acme/f: read-only")
  })

  it("puts away a session that started without one of them", async () => {
    const server = fakeServer()
    server.errors.start_session =
      "Session cse_9 started (https://claude.example/code/cse_9), but acme/ui is not attached to it."
    expect(
      await server.fixer.start({ ...run, readRepos: ["acme/ui"] }),
    ).toMatchObject({ ok: false, message: READS.noAccess(["acme/ui"]) })
    expect(server.calls.slice(1)).toEqual([
      { name: "interrupt_session", args: { session_id: "cse_9" } },
      { name: "archive_session", args: { session_id: "cse_9" } },
    ])
  })

  it("says so when it could not put that session away", async () => {
    for (const break_ of [
      (server: ReturnType<typeof fakeServer>) =>
        (server.errors.interrupt_session = "No."),
      (server: ReturnType<typeof fakeServer>) =>
        (server.errors.archive_session = "No."),
      (server: ReturnType<typeof fakeServer>) =>
        (server.answers.archive_session = { archived: false }),
    ]) {
      const server = fakeServer()
      server.errors.start_session = "Session cse_9 started (no url), but not"
      break_(server)
      expect(
        await server.fixer.start({ ...run, readRepos: ["acme/ui"] }),
      ).toMatchObject({
        ok: false,
        code: "CONFLICT",
        message: READS.mayStillRun(["acme/ui"]),
      })
    }
  })

  it.each([
    ["working", "working"],
    ["unknown", "unknown"],
    ["waiting", "turn_ended"],
    ["done", "gone"],
    ["needs_permission", "blocked"],
    ["needs_answer", "blocked"],
    ["stalled", "blocked"],
  ])("reads %s as %s", async (reported, state) => {
    const server = fakeServer()
    server.answers.session_status = { state: reported }
    const poll = await server.fixer.poll("cse_1")
    expect(poll).toMatchObject({ ok: true, state, branch: "claude/task-abc" })
    // It only ever reads: no prompt is answered.
    expect(server.calls.map((call) => call.name)).toEqual([
      "session_status",
      "get_session",
      ...(state === "turn_ended" ? ["plan_usage"] : []),
    ])
  })

  it("reads what a session wants to be allowed, also where little is said", async () => {
    const server = fakeServer()
    const ask = async (pending_permission?: unknown) => {
      server.answers.session_status = {
        state: "needs_permission",
        ...(pending_permission === undefined ? {} : { pending_permission }),
      }
      const poll = await server.fixer.poll("cse_1")
      return poll.ok && poll.permission
    }
    expect(
      await ask({
        request_id: "req_1",
        tool_name: "Bash",
        input: { command: "rm -f a.mjs" },
        reason: "It deletes a file.",
      }),
    ).toEqual({
      id: "req_1",
      tool: "Bash",
      wants: "rm -f a.mjs",
      why: "It deletes a file.",
    })
    expect(await ask({ request_id: "req_2", tool_name: "Bash" })).toEqual({
      id: "req_2",
      tool: "Bash",
    })
    const description = "Clean up"
    for (const [given, wants] of [
      [{ input: "rm -f a.mjs" }, "rm -f a.mjs"],
      [{ input: '{"command":"rm -f a.mjs"}' }, "rm -f a.mjs"],
      [{ input: '{"file_path":"a.mjs"}' }, '{"file_path":"a.mjs"}'],
      [{ input_withheld: "Too long to show." }, "Too long to show. Clean up"],
      [{ input: " " }, "Clean up"],
    ] as const) {
      expect(await ask({ ...given, description })).toEqual({ wants })
    }
    for (const unread of [undefined, null, "Bash", { input: 3 }]) {
      expect(await ask(unread)).toEqual({})
    }
    server.answers.session_status = { state: "needs_answer" }
    expect(await server.fixer.poll("cse_1")).not.toHaveProperty("permission")
  })

  it("answers a permission with a no, naming the request", async () => {
    const server = fakeServer()
    expect(await server.fixer.decline("cse_1", "Go on", "req_1")).toEqual({
      ok: true,
    })
    // With no id, the one the session shows is named.
    server.answers.get_session = {
      session: { pending_permission: { request_id: "req_2" } },
    }
    expect(await server.fixer.decline("cse_1", "Go on")).toEqual({ ok: true })
    const args = { session_id: "cse_1", decision: "deny", message: "Go on" }
    expect(
      server.calls.filter((one) => one.name === "answer_permission"),
    ).toEqual([
      { name: "answer_permission", args: { ...args, request_id: "req_1" } },
      { name: "answer_permission", args: { ...args, request_id: "req_2" } },
    ])
    // Nothing shown: nothing is sent.
    server.answers.get_session = { session: { pending_permission: null } }
    server.calls.length = 0
    expect(await server.fixer.decline("cse_1", "Go on")).toMatchObject({
      ok: false,
    })
    expect(server.calls.map((one) => one.name)).toEqual(["get_session"])
    server.errors.answer_permission = "It was answered already."
    expect(await server.fixer.decline("cse_1", "Go on", "req_1")).toMatchObject(
      { ok: false },
    )
  })

  it("sends a message into a session", async () => {
    const server = fakeServer()
    expect(await server.fixer.send("cse_1", "Use the old API")).toEqual({
      ok: true,
    })
    expect(server.calls).toEqual([
      {
        name: "send_message",
        args: { session_id: "cse_1", message: "Use the old API" },
      },
    ])
  })

  it("says when a message did not go in", async () => {
    const server = fakeServer()
    server.answers.send_message = { sent: false, interrupted: null }
    expect(await server.fixer.send("cse_1", "Hello")).toMatchObject({
      ok: false,
    })
  })

  it("reads the last thing the session wrote, once its turn ended", async () => {
    const server = fakeServer()
    server.answers.session_status = {
      state: "waiting",
      messages: [
        {
          text: "KAIDO-ABANDON: already_fixed\nFixed in an earlier change.",
          at: "2030-01-01T00:00:00Z",
        },
      ],
    }
    expect(await server.fixer.poll("cse_1")).toMatchObject({
      lastMessage: {
        text: "KAIDO-ABANDON: already_fixed\nFixed in an earlier change.",
        at: "2030-01-01T00:00:00Z",
      },
    })
    expect(server.calls[0]!.args).toMatchObject({ messages: 1 })
  })

  it("reads what a session at work wrote last, but not of one that is blocked", async () => {
    const server = fakeServer()
    const messages = [{ text: "Looking", at: "2030-01-01T00:00:00Z" }]
    server.answers.session_status = { state: "working", messages }
    expect(await server.fixer.poll("cse_1")).toMatchObject({
      state: "working",
      lastMessage: messages[0],
    })
    server.answers.session_status = { state: "needs_answer", messages }
    expect(await server.fixer.poll("cse_1")).not.toHaveProperty("lastMessage")
  })

  it("signs in, stops and archives", async () => {
    const server = fakeServer()
    expect(await server.fixer.status()).toEqual({
      ok: true,
      name: "Claude Code cloud",
      taskChars: 20_000,
      signedIn: true,
      detail: "me@example.org · max",
    })
    expect(await server.fixer.loginStart()).toMatchObject({
      ok: true,
      url: "https://claude.example/sign-in",
    })
    expect(await server.fixer.loginFinish("code#state")).toEqual({ ok: true })
    expect(await server.fixer.stop("cse_1")).toEqual({ ok: true })
    expect(await server.fixer.archive("cse_1")).toEqual({ ok: true })
  })

  it("brings an archived session back, or says why not", async () => {
    const server = fakeServer()
    expect(await server.fixer.unarchive("cse_1")).toEqual({ ok: true })
    server.errors.unarchive_session = "It asks for a trusted device."
    expect(await server.fixer.unarchive("cse_1")).toEqual({
      ok: false,
      code: "INVALID",
      message: "It asks for a trusted device.",
    })
  })

  it("does not repeat what the server said about a code", async () => {
    const server = fakeServer()
    server.errors.login_finish = "Bad code secret-code-123"
    const result = await server.fixer.loginFinish("secret-code-123")
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain("secret-code-123")
  })

  it("returns a tool's refusal and a dead server as failures", async () => {
    const server = fakeServer()
    server.errors.start_session = "Not signed in."
    expect(await server.fixer.start(run)).toMatchObject({
      ok: false,
      message: "Not signed in.",
    })

    const dead = claudeSessionsFixer({
      url: "http://claude-sessions:8080/mcp",
      token: "test-token-0123456789",
      fetch: async () => {
        throw new Error("connect ECONNREFUSED")
      },
    })
    for (const result of [
      await dead.status(),
      await dead.start(run),
      await dead.poll("cse_1"),
      await dead.stop("cse_1"),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "UNAVAILABLE" })
    }
  })
})

describe("a provider that takes one message a turn and cannot end one", () => {
  const busy =
    "Session is busy: Codex cloud takes no message while a turn runs. Wait until session_status says waiting."

  it("says that a message was refused for the turn", async () => {
    const { fixer, errors } = fakeServer()
    errors.send_message = busy
    expect(await fixer.send("cse_1", "Hi")).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
  })

  it.each([
    ["refused", "working", "CONFLICT"],
    ["refused", "waiting", "INVALID"],
    // It may have arrived.
    ["backend", "working", "INVALID"],
  ])("reads %s of a session that is %s as %s", async (code, state, is) => {
    const { fixer, answers, errors, codes } = fakeServer()
    errors.send_message = "Not now."
    codes.send_message = code
    answers.session_status = { state }
    expect(await fixer.send("cse_1", "Hi")).toMatchObject({
      ok: false,
      code: is,
    })
  })

  it("passes on whether a stop was acknowledged", async () => {
    const { fixer, answers } = fakeServer()
    expect(await fixer.stop("cse_1")).toEqual({ ok: true })
    for (const acknowledged of [true, false]) {
      answers.interrupt_session = { sent: true, acknowledged }
      expect(await fixer.stop("cse_1")).toEqual({ ok: true, acknowledged })
    }
  })
})
