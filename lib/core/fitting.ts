import { z } from "zod"

import type { ActionCtx } from "@/lib/core/contracts/action"

/**
 * An MCP answer that does not fit its output schema is refused as a whole. A
 * list therefore leaves out the item that does not fit, and says so.
 */

export const leftOut = z
  .array(
    z.object({
      name: z.string(),
      problem: z.string().describe("Which field does not fit, and why."),
    }),
  )
  .describe(
    "Items that belong here but could not be given, through a fault of Kaido's. The counts include them. Tell the person: they are on the screen in Kaido.",
  )

export function fitting<T>(
  ctx: Pick<ActionCtx, "door">,
  tool: string,
  schema: z.ZodType,
  all: T[],
  nameOf: (item: T) => string,
): { items: T[]; leftOut: z.output<typeof leftOut> } {
  // A screen shows what there is: only an agent's answer is checked.
  if (ctx.door !== "mcp") return { items: all, leftOut: [] }
  const items: T[] = []
  const left: z.output<typeof leftOut> = []
  for (const item of all) {
    const { error } = schema.safeParse(item)
    if (!error) {
      items.push(item)
      continue
    }
    const problem = error.issues
      .slice(0, 5)
      .map(({ path, message }) => `${path.join(".")}: ${message}`)
      .join("; ")
    left.push({ name: nameOf(item), problem })
  }
  if (left.length > 0) {
    console.error("[mcp] items left out of an answer", { tool, items: left })
  }
  return { items, leftOut: left }
}
