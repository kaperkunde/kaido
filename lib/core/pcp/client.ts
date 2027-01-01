import { fail, ok, type Result } from "@kaperkunde/next-kit"
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client"
import { z } from "zod"

import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { pcpErrors } from "@/lib/strings/pcp"

import { mcpUrl, pcpFetch, pcpLost, pcpToken } from "./connection"

/**
 * What Kaido asks of the connected PCP. Only tools of the servers in it: its
 * own (memories, skills, files, the browser's secrets) are not for fixers, so
 * nothing here takes their names. What comes back is untrusted text.
 */

const TIMEOUT_MS = 60_000

export const TIERS = ["read", "write", "destructive"] as const
export type Tier = (typeof TIERS)[number]

/** "server/tool", as PCP's search names one. "pcp" is PCP itself. */
export const TOOL_NAME =
  /^(?!pcp\/)[A-Za-z0-9][A-Za-z0-9_-]{0,63}\/[^\s/][^\s]{0,199}$/

/**
 * What Kaido itself gives a fixer (`lib/core/fix/read-call.ts`), in a PCP that
 * has this Kaido as the server `kaido`. Nobody is asked to allow that.
 */
const OWN = ["get_issue", "list_issues", "get_rules"].map(
  (name) => `kaido/${name}`,
)

type Answer = Pick<CallToolResult, "content" | "structuredContent" | "isError">

const textParts = (answer: Answer) =>
  answer.content.flatMap((part) => (part.type === "text" ? [part.text] : []))

/** One call of one of PCP's entries. `sent`: whether it may have arrived. */
async function call(
  { address, token }: { address: string; token: string },
  name: string,
  args: Record<string, unknown>,
): Promise<
  { ok: true; answer: Answer } | { ok: false; refused: boolean; sent: boolean }
> {
  const client = new Client({ name: "kaido", version: "0.1.0" })
  let refused = false
  let sent = false
  const send = pcpFetch(address, TIMEOUT_MS)
  try {
    const transport = new StreamableHTTPClientTransport(
      new URL(mcpUrl(address)),
      {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
        fetch: async (url, init) => {
          const response = await send(url, init)
          if (response.status === 401) refused = true
          return response
        },
      },
    )
    await client.connect(transport, { timeout: TIMEOUT_MS })
    sent = true
    const answer = await client.callTool(
      { name, arguments: args },
      { timeout: TIMEOUT_MS },
    )
    return { ok: true, answer: answer as Answer }
  } catch {
    return { ok: false, refused, sent: sent && !refused }
  } finally {
    await client.close().catch(() => {})
  }
}

/** The same, with the organization's token, renewed once if PCP refuses it. */
async function ask(
  db: Db,
  orgId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Result<{ answer: Answer; address: string }>> {
  let refused: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    const held = await pcpToken(db, orgId, new Date(), refused)
    if (!held.ok) return held
    const { address, token } = held
    const said = await call({ address, token }, name, args)
    if (said.ok) return ok({ answer: said.answer, address })
    if (!said.refused) {
      return fail(
        "UNAVAILABLE",
        said.sent && name.startsWith("execute_")
          ? pcpErrors.unknown
          : pcpErrors.silent,
      )
    }
    refused = token
  }
  await pcpLost(db, orgId, refused!, new Date())
  return fail("CONFLICT", pcpErrors.notConnected)
}

/** Tools for what the session needs, as PCP lists them. */
export async function searchTools(
  db: Db,
  orgId: string,
  query: string,
): Promise<Result<{ text: string }>> {
  const asked = await ask(db, orgId, "search", { query, kind: "tool" })
  if (!asked.ok) return asked
  // Its result lines only: beside them it speaks to an assistant of its own.
  const lines = textParts(asked.answer)
    .flatMap((part) => part.split("\n"))
    .filter((line) => /^tool (?!pcp\/)\S+\/\S+ /.test(line))
    .filter((line) => !OWN.includes(line.split(" ")[1]!))
  return ok({ text: lines.join("\n") })
}

const described = z.object({
  call_handle: z.string(),
  tier: z.enum(TIERS),
  description: z.string().optional(),
  inputSchema: z.unknown().optional(),
})

export type PcpTool = {
  tier: Tier
  /** What it takes, as JSON. Null: PCP did not say, or not all of it. */
  inputSchema: string | null
  /** What PCP takes a call with. It holds for the tool as it is now. */
  handle: string
  /** Its description and arguments, for the session. */
  about: string
}

const field = (text: string, name: string) =>
  new RegExp(`^ ?"${name}": "([^"\\\\]+)"`, "m").exec(text)?.[1]

export async function describeTool(
  db: Db,
  orgId: string,
  tool: string,
): Promise<Result<PcpTool>> {
  if (!TOOL_NAME.test(tool)) return fail("INVALID", pcpErrors.toolName)
  if (OWN.includes(tool)) {
    return fail("INVALID", pcpErrors.own(absolute(paths.apiRead())))
  }
  const asked = await ask(db, orgId, "search", { ref: tool })
  if (!asked.ok) return asked
  if (asked.answer.isError) return fail("NOT_FOUND", pcpErrors.noTool)
  // PCP may put lines of its own before and after the tool.
  for (const part of textParts(asked.answer)) {
    const start = part.search(/^\{/m)
    if (start === -1) continue
    const text = part.slice(start)
    let read: unknown
    try {
      read = JSON.parse(text)
    } catch {
      // A long one is cut off. What a call needs comes first.
      read = {
        call_handle: field(text, "call_handle"),
        tier: field(text, "tier"),
        description: text,
      }
    }
    const { data } = described.safeParse(read)
    if (!data) continue
    const { call_handle: handle, tier, description, inputSchema } = data
    return ok({
      tier,
      handle,
      inputSchema:
        inputSchema === undefined ? null : JSON.stringify(inputSchema),
      about: [
        description ?? "",
        ...(inputSchema ? [`Arguments: ${JSON.stringify(inputSchema)}`] : []),
      ].join("\n"),
    })
  }
  return fail("NOT_FOUND", pcpErrors.noTool)
}

/** What came of a call. `at_pcp`: its owner has to answer there first. */
export type Ran =
  | { state: "done" | "failed" | "declined"; result: string }
  | { state: "at_pcp"; requestId: string; url: string }

const needsOwner = z.object({
  kind: z.literal("needs_owner"),
  request: z.string().optional(),
  url: z.string(),
  label: z.string().optional(),
})

function outcomeText(answer: Answer): string {
  const other = answer.content.filter((part) => part.type !== "text").length
  return [
    ...textParts(answer),
    ...(other > 0 ? [`[${other} parts that are no text, left out]`] : []),
  ].join("\n\n")
}

/** A page of that PCP, or null: no other address is ever shown as its. */
function pageOf(address: string, url: string): string | null {
  return URL.canParse(url) && new URL(url).origin === new URL(address).origin
    ? url
    : null
}

export async function runTool(
  db: Db,
  orgId: string,
  { tier, handle }: PcpTool,
  args: unknown,
): Promise<Result<{ ran: Ran }>> {
  const asked = await ask(db, orgId, `execute_${tier}`, {
    call_handle: handle,
    arguments: args,
  })
  if (!asked.ok) return asked
  const { answer, address } = asked
  const wants = needsOwner.safeParse(answer.structuredContent).data
  const url = wants && pageOf(address, wants.url)
  if (wants?.request && url) {
    return ok({ ran: { state: "at_pcp", requestId: wants.request, url } })
  }
  return ok({
    ran: {
      state: answer.isError || wants ? "failed" : "done",
      result: outcomeText(answer),
    },
  })
}

const openRequests = z.object({
  requests: z.array(z.object({ id: z.string() })),
})
const settled = z.object({ status: z.string(), result: z.string() })

/** What came of a call its owner was asked about. Null: nothing yet. */
export async function lookAtRequest(
  db: Db,
  orgId: string,
  id: string,
): Promise<Result<{ ran: Ran | null }>> {
  // Without an id it answers at once; with one it waits for the owner.
  const check = (args: Record<string, unknown>) =>
    ask(db, orgId, "execute_read", {
      tool: "check_permission",
      arguments: args,
    })
  const listed = await check({})
  if (!listed.ok) return listed
  const open = openRequests.safeParse(listed.answer.structuredContent).data
  if (open?.requests.some((request) => request.id === id)) {
    return ok({ ran: null })
  }
  const asked = await check({ id })
  if (!asked.ok) return asked
  const { answer } = asked
  const found = settled.safeParse(answer.structuredContent).data
  const result = found?.result ?? outcomeText(answer)
  switch (found?.status) {
    case "executed":
      return ok({ ran: { state: "done", result } })
    case "declined":
    case "withdrawn":
    case "closed":
    case "expired":
      return ok({ ran: { state: "declined", result } })
    case "pending":
    case "running":
      return ok({ ran: null })
    default:
      // Still open where PCP answers with its link; else it is no more.
      return ok({
        ran: found || answer.isError ? { state: "failed", result } : null,
      })
  }
}

/** Kaido no longer needs it: its owner is not to be asked any more. */
export async function withdrawRequest(db: Db, orgId: string, id: string) {
  await ask(db, orgId, "execute_write", {
    tool: "withdraw_request",
    arguments: { id },
  })
}
