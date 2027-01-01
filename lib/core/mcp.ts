import {
  annotationsFor,
  defineTool,
  ok,
  registerTools,
  toolError,
  type CallLine,
  type Tool,
} from "@kaperkunde/mcp"
import { statelessMcp } from "@kaperkunde/mcp/next"
import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"

import { registry, servedActions } from "@/lib/core/actions/registry"
import type { ActionCtx, AnyAction } from "@/lib/core/contracts/action"
import { mended } from "@/lib/core/mending"

/** The MCP server, built from the action registry. */

export type McpCaller = Pick<ActionCtx, "db" | "admin" | "clientId">

const organization = z
  .string()
  .optional()
  .describe("Organization slug. Needed only when there are several.")

async function orgFor(
  caller: McpCaller,
  slug: string | undefined,
): Promise<{ orgId: string | null } | { unknown: string }> {
  if (slug) {
    const org = await caller.db.organization.findUnique({ where: { slug } })
    return org ? { orgId: org.id } : { unknown: slug }
  }
  const orgs = await caller.db.organization.findMany({ take: 2 })
  return { orgId: orgs.length === 1 ? (orgs[0]?.id ?? null) : null }
}

export function toolFor(action: AnyAction): Tool<McpCaller> {
  const tool: Tool<McpCaller> = defineTool<z.ZodObject, McpCaller>({
    name: action.name,
    title: action.title,
    description: action.description,
    input: action.input.extend({ organization }),
    output: action.output,
    annotations: annotationsFor({
      write: action.kind === "write",
      destructive: action.destructive,
      idempotent: action.idempotent,
      openWorld: action.openWorld,
    }),
    async run(args, ctx) {
      const { organization: slug, ...input } = args as Record<string, unknown>
      const org = await orgFor(ctx.app, slug as string | undefined)
      if ("unknown" in org) {
        return toolError(`There is no organization "${org.unknown}".`, {
          code: "not_found",
        })
      }
      const parsed = action.input.parse(input)
      const result = await action.run(
        { ...ctx.app, orgId: org.orgId, now: new Date(), door: "mcp" },
        parsed,
      )
      if (!result.ok) {
        return toolError(result.message, { code: result.code.toLowerCase() })
      }
      const { ok: _ok, ...data } = result
      return ok(
        process.env.NODE_ENV === "production"
          ? mended(action.name, tool.outputSchema(), data)
          : data,
      )
    },
  })
  return tool
}

/**
 * A refusal is an answer, not a fault, so nothing else notes it. Its words can
 * quote what was sent and stay out. What threw, or did not fit the output
 * schema, is `internal`: the package has logged it with its cause.
 */
function logRefusal({ tool, ok, code, ms }: CallLine) {
  if (ok || code === "internal") return
  console.warn("[mcp] call refused", { tool, code, ms })
}

/** What a client reads about the server before it knows any tool. */
const INSTRUCTIONS =
  "Kaido is the issue tracker for the apps in list_apps: it collects bug reports and feature requests, finds duplicates, triages each issue (decides what happens with it) and has a fixer fix what was chosen. File an admin's own issue about one of these apps with create_request, not directly in its GitHub or Forgejo repository: Kaido can copy it there. What somebody else reported goes to file_report."

export function createMcpServerFor(
  caller: McpCaller,
  actions: readonly AnyAction[] = registry,
): McpServer {
  const server = new McpServer(
    { name: "kaido", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  )
  registerTools(server, actions.map(toolFor), {
    app: caller,
    log: logRefusal,
  })
  // With no tool registered the SDK would not answer tools/list at all.
  if (actions.length === 0) throw new Error("The action registry is empty")
  return server
}

const answer = statelessMcp<{
  caller: McpCaller
  actions: readonly AnyAction[]
}>({
  serverFor: ({ caller, actions }) => createMcpServerFor(caller, actions),
  onError: (error) => console.error("[mcp]", error),
})

/** Answers one stateless MCP request from an admitted caller. */
export async function handleMcp(
  request: Request,
  caller: McpCaller,
): Promise<Response> {
  return answer(request, { caller, actions: await servedActions(caller.db) })
}
