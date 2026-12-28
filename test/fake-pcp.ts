import { createHash, randomUUID } from "node:crypto"

import {
  createMcpHandler,
  McpServer,
  type CallToolResult,
} from "@modelcontextprotocol/server"
import { z } from "zod"

/**
 * A PCP to test against: its sign-in (a client that registers itself, PKCE,
 * refresh tokens that work once) and the entries of its `/mcp` that Kaido uses.
 */

const ADDRESS = "https://pcp.example"

type FakeTool = {
  tier: "read" | "write" | "destructive"
  description?: string
  /** Of its arguments. Null: PCP leaves it out. */
  schema?: Record<string, unknown> | null
  run?: (args: Record<string, unknown>) => string
  /** Its owner is asked for each call. */
  asks?: boolean
}

export function fakePcp() {
  const codes = new Map<string, { challenge: string }>()
  const requests = new Map<
    string,
    {
      tool: string
      args: Record<string, unknown>
      status: string
      result: string
    }
  >()
  let access: string | null = null
  let refresh: string | null = null

  const pcp = {
    address: ADDRESS,
    down: false,
    /** Renewals so far. */
    renewed: 0,
    /** Calls that ran, in order. */
    ran: [] as { tool: string; args: Record<string, unknown> }[],
    /** Everything that reached it: "POST /mcp". */
    asked: [] as string[],
    withdrawn: [] as string[],
    tools: new Map<string, FakeTool>([
      ["docs/find", { tier: "read", run: () => "The limit is 40." }],
      ["shop/refund", { tier: "write", run: () => "Refunded." }],
    ]),
    /** Its owner ends the connection there. */
    revoke() {
      access = null
      refresh = null
    },
    /** The access token runs out. */
    expire() {
      access = null
    },
    connected: () => refresh !== null,
    /** Its owner says yes to Kaido: the address they are sent back to. */
    agree(url: string) {
      const asked = new URL(url)
      const code = randomUUID()
      codes.set(code, {
        challenge: asked.searchParams.get("code_challenge")!,
      })
      const back = new URL(asked.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", code)
      back.searchParams.set("state", asked.searchParams.get("state")!)
      back.searchParams.set("iss", ADDRESS)
      return back
    },
    /** Its owner answers what it asked about a call. */
    answer(yes: boolean) {
      for (const request of requests.values()) {
        if (request.status !== "pending") continue
        request.status = yes ? "executed" : "declined"
        request.result = yes
          ? run(request.tool, request.args)
          : "The owner declined."
      }
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init)
      const { pathname } = new URL(request.url)
      pcp.asked.push(`${request.method} ${pathname}`)
      if (pcp.down) throw new TypeError("fetch failed")
      return answerTo(request, pathname)
    }) as typeof fetch,
  }

  function run(tool: string, args: Record<string, unknown>) {
    pcp.ran.push({ tool, args })
    return pcp.tools.get(tool)?.run?.(args) ?? "Done."
  }

  const issue = () => {
    access = `pcp_at_${randomUUID()}`
    refresh = `pcp_rt_${randomUUID()}`
    return Response.json({
      access_token: access,
      refresh_token: refresh,
      token_type: "Bearer",
      expires_in: 3600,
    })
  }
  const no = (error: string) => Response.json({ error }, { status: 400 })

  async function answerTo(request: Request, path: string): Promise<Response> {
    if (path === "/.well-known/oauth-protected-resource/mcp") {
      return Response.json({
        resource: `${ADDRESS}/mcp`,
        authorization_servers: [ADDRESS],
      })
    }
    if (path === "/.well-known/oauth-authorization-server") {
      return Response.json({
        issuer: ADDRESS,
        authorization_endpoint: `${ADDRESS}/oauth/authorize`,
        token_endpoint: `${ADDRESS}/oauth/token`,
        registration_endpoint: `${ADDRESS}/oauth/register`,
        revocation_endpoint: `${ADDRESS}/oauth/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        authorization_response_iss_parameter_supported: true,
      })
    }
    if (path === "/oauth/register") {
      return Response.json(
        { ...(await request.json()), client_id: "client-1" },
        { status: 201 },
      )
    }
    if (path === "/oauth/token") {
      const form = new URLSearchParams(await request.text())
      if (form.get("grant_type") === "refresh_token") {
        if (form.get("refresh_token") !== refresh) {
          // Used before: every sign-in ends.
          pcp.revoke()
          return no("invalid_grant")
        }
        pcp.renewed += 1
        return issue()
      }
      const code = codes.get(form.get("code") ?? "")
      codes.delete(form.get("code") ?? "")
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url")
      return code?.challenge === challenge ? issue() : no("invalid_grant")
    }
    if (path === "/oauth/revoke") {
      const form = new URLSearchParams(await request.text())
      if (form.get("token") === refresh) pcp.revoke()
      return Response.json(null)
    }
    if (path === "/mcp") {
      const bearer = request.headers.get("authorization")
      if (!access || bearer !== `Bearer ${access}`) {
        return new Response(null, { status: 401 })
      }
      return createMcpHandler(() => server()).fetch(request)
    }
    return new Response(null, { status: 404 })
  }

  const text = (...parts: string[]): CallToolResult => ({
    content: parts.map((part) => ({ type: "text", text: part })),
  })
  const refused = (said: string): CallToolResult => ({
    ...text(said),
    isError: true,
  })

  function server() {
    const mcp = new McpServer({ name: "pcp", version: "0.0.0" })
    mcp.registerTool(
      "search",
      {
        inputSchema: z.object({
          query: z.string().optional(),
          kind: z.string().optional(),
          ref: z.string().optional(),
        }),
      },
      async ({ ref }) => {
        if (!ref) {
          return text(
            [
              ...[...pcp.tools].map(
                ([name, { tier, description }]) =>
                  `tool ${name} [${tier}: execute_${tier}] — ${description ?? name}`,
              ),
              "memory /memories/private.md — not for a fixer",
              "",
              "search takes a ref as it is here, as ref.",
            ].join("\n"),
          )
        }
        const tool = pcp.tools.get(ref)
        if (!tool) return refused("There is no such tool.")
        // As PCP answers: with lines of its own around the tool.
        return text(
          "Answered by the owner since PCP last told you: nothing.",
          JSON.stringify(
            {
              call_handle: `handle:${ref}`,
              server: ref.split("/")[0],
              tool: ref.split("/")[1],
              description: tool.description ?? ref,
              tier: tool.tier,
              ...(tool.schema === null
                ? {}
                : { inputSchema: tool.schema ?? { type: "object" } }),
            },
            null,
            1,
          ),
          "Something else for an assistant.",
        )
      },
    )
    for (const tier of ["read", "write", "destructive"] as const) {
      mcp.registerTool(
        `execute_${tier}`,
        {
          inputSchema: z.object({
            call_handle: z.string().optional(),
            tool: z.string().optional(),
            arguments: z.record(z.string(), z.unknown()),
          }),
        },
        async ({ call_handle, tool: own, arguments: args }) =>
          own ? ownTool(own, args) : call(tier, call_handle ?? "", args),
      )
    }
    return mcp
  }

  function call(
    tier: string,
    handle: string,
    args: Record<string, unknown>,
  ): CallToolResult {
    const name = handle.replace(/^handle:/, "")
    const tool = pcp.tools.get(name)
    if (!tool || tool.tier !== tier) return refused("Not with this entry.")
    if (!tool.asks) return text(run(name, args))
    const id = `request-${requests.size + 1}`
    requests.set(id, { tool: name, args, status: "pending", result: "" })
    return {
      ...text("The owner has to answer."),
      structuredContent: {
        kind: "needs_owner",
        reason: "permission",
        request: id,
        url: `${ADDRESS}/permissions/${id}`,
        label: "Allow it",
      },
    }
  }

  function ownTool(
    name: string,
    args: Record<string, unknown>,
  ): CallToolResult {
    const id = typeof args.id === "string" ? args.id : null
    if (name === "withdraw_request" && id) {
      requests.get(id)!.status = "withdrawn"
      pcp.withdrawn.push(id)
      return text("Withdrawn.")
    }
    if (name !== "check_permission") return refused("No such tool.")
    if (!id) {
      return {
        ...text("Your requests."),
        structuredContent: {
          kind: "requests",
          requests: [...requests]
            .filter(([, { status }]) => status === "pending")
            .map(([open]) => ({ id: open })),
          answered: [],
        },
      }
    }
    const { status, result } = requests.get(id)!
    return {
      ...text(result),
      structuredContent: { kind: "done", request: id, status, result },
    }
  }

  return pcp
}
