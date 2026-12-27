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
function fakeServer() {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const answers: Record<string, unknown> = {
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
        used_percent: 57,
        resets_at: "2030-01-01T18:40:00.000Z",
      },
      weekly: [
        { key: "seven_day", used_percent: 85.5, resets_at: null },
        { key: "seven_day_opus", used_percent: 100, resets_at: "soon" },
      ],
      extra_usage: { enabled: true, used_percent: 100 },
    },
  }
  const errors: Record<string, string> = {}
  const seen: (string | null)[] = []
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "fake", version: "0" })
      for (const name of Object.keys(answers)) {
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
  return { fixer, calls, answers, errors, seen }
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
      extra_usage: { enabled: true, used_percent: 12 },
    }
    expect(await fixer.usage()).toMatchObject({ extra: true, windows: [] })
    errors.plan_usage = "Tool plan_usage not found"
    expect(await fixer.usage()).toMatchObject({ ok: false })
  })

  it("passes on that a session is out of usage, where the server says so", async () => {
    const { fixer, answers } = fakeServer()
    const say = (status: string) => {
      answers.get_session = {
        session: {
          branch: null,
          summary: null,
          usage_limit: { status, resets_at: "2030-01-01T18:40:00.000Z" },
        },
      }
    }
    say("allowed_warning")
    expect(await fixer.poll("cse_1")).not.toHaveProperty("limitedUntil")
    say("rejected")
    expect(await fixer.poll("cse_1")).toMatchObject({
      limitedUntil: "2030-01-01T18:40:00.000Z",
    })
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
    ["unknown", "working"],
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

  it("answers a permission with a no, and never with anything else", async () => {
    const server = fakeServer()
    expect(await server.fixer.decline("cse_1", "Go on", "req_1")).toEqual({
      ok: true,
    })
    expect(await server.fixer.decline("cse_1", "Go on")).toEqual({ ok: true })
    const args = { session_id: "cse_1", decision: "deny", message: "Go on" }
    expect(server.calls).toEqual([
      { name: "answer_permission", args: { ...args, request_id: "req_1" } },
      { name: "answer_permission", args },
    ])
    server.errors.answer_permission = "It was answered already."
    expect(await server.fixer.decline("cse_1", "Go on")).toMatchObject({
      ok: false,
    })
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
