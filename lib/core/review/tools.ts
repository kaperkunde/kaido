import { jsonSchema, tool, type ToolSet } from "ai"

import { mayUseTools } from "@/lib/core/pcp/calls"
import { describeTool, searchTools } from "@/lib/core/pcp/client"
import { quoteUntrusted } from "@/lib/core/security/quote"
import type { Db } from "@/lib/db"

/**
 * Triage finds out which tools of the connected PCP a fix will need. It lists
 * them and reads what one does, under the app's switch for fix sessions, and
 * can call none. Where there is no PCP it hears nothing of tools.
 */

/** For one issue, however often it is asked. */
export const LOOKUPS_MAX = 6
const ANSWER_MAX = 12_000

export type ToolLookup = {
  /** Empty once it has looked often enough. */
  tools: () => ToolSet
  /** The tools it was shown: it may name no other. */
  shown: Set<string>
}

const GONE = "Tools cannot be looked up now. Give your verdict without."

export async function toolLookup(
  db: Db,
  issue: { id: string; orgId: string },
): Promise<ToolLookup | null> {
  if (!(await mayUseTools(db, { issueId: issue.id, orgId: issue.orgId }))) {
    return null
  }
  const shown = new Set<string>()
  let left = LOOKUPS_MAX
  const look = async (find: () => Promise<string>) => {
    if (left <= 0) return "That was the last look. Give your verdict."
    left--
    // What a tool's server says never costs the verdict.
    return find().catch(() => GONE)
  }
  const text = (name: string, description: string) =>
    jsonSchema<Record<string, string>>({
      type: "object",
      properties: { [name]: { type: "string", description } },
      required: [name],
    })
  const said = (input: Record<string, string>, name: string) =>
    String(input[name] ?? "")
      .trim()
      .slice(0, 300)
  const all: ToolSet = {
    search_tools: tool({
      description: "Lists tools that the fixer could use. It calls none.",
      inputSchema: text("query", "A few words."),
      execute: (input) =>
        look(async () => {
          const found = await searchTools(db, issue.orgId, said(input, "query"))
          if (!found.ok) return GONE
          for (const line of found.text.split("\n")) {
            const name = /^tool (\S+)/.exec(line)?.[1]
            if (name) shown.add(name)
          }
          return found.text
            ? quoteUntrusted(found.text, {
                label: "tools",
                maxLength: ANSWER_MAX,
              })
            : "none"
        }),
    }),
    describe_tool: tool({
      description: "Says what one tool does and takes. It does not call it.",
      inputSchema: text("tool", "server/tool, as search_tools lists it."),
      execute: (input) =>
        look(async () => {
          const name = said(input, "tool")
          const found = await describeTool(db, issue.orgId, name)
          if (!found.ok) {
            return found.code === "NOT_FOUND" || found.code === "INVALID"
              ? "There is no such tool."
              : GONE
          }
          shown.add(name)
          return `${found.tier}\n${quoteUntrusted(found.about, { label: "tool", maxLength: ANSWER_MAX })}`
        }),
    }),
  }
  return { shown, tools: () => (left > 0 ? all : {}) }
}
