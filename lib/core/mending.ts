import { validate } from "@kaperkunde/mcp"

import { cutShort } from "@/lib/core/fix/cut"

/**
 * `@kaperkunde/mcp` refuses an answer that does not fit its tool's output
 * schema as a whole. On a live install one key too many, or a text too long,
 * must not take the tool down: the key is dropped, the text cut, and both are
 * logged. All else that does not fit is still refused. Tests and `next dev` do
 * not mend, so that the fault shows there.
 */

type Json = Record<string, unknown>
/** Where something was dropped or cut. Never what it held. */
type Changes = { dropped: string[]; cut: string[] }

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const under = (at: string, key: string) => (at ? `${at}/${key}` : key)

function mend(
  schema: unknown,
  value: unknown,
  at: string,
  changes: Changes,
): unknown {
  if (!isRecord(schema)) return value

  const options = schema.anyOf ?? schema.oneOf
  if (Array.isArray(options)) {
    // Of the options it can be made to fit, the one that loses the least.
    let best: { value: unknown; changes: Changes } | null = null
    const size = ({ dropped, cut }: Changes) => dropped.length + cut.length
    for (const option of options as unknown[]) {
      const own: Changes = { dropped: [], cut: [] }
      const fit = mend(option, value, at, own)
      if (isRecord(option) && validate(option, fit).length > 0) continue
      if (!best || size(own) < size(best.changes)) {
        best = { value: fit, changes: own }
      }
    }
    if (!best) return value
    changes.dropped.push(...best.changes.dropped)
    changes.cut.push(...best.changes.cut)
    return best.value
  }

  if (typeof value === "string" && typeof schema.maxLength === "number") {
    const text = cutShort(value, schema.maxLength)
    if (text !== value) changes.cut.push(at)
    return text
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      mend(schema.items, item, under(at, "*"), changes),
    )
  }
  if (!isRecord(value)) return value

  const properties = isRecord(schema.properties) ? schema.properties : {}
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (Object.hasOwn(properties, key)) {
        return [[key, mend(properties[key], item, under(at, key), changes)]]
      }
      if (schema.additionalProperties === false) {
        changes.dropped.push(under(at, key))
        return []
      }
      // The keys of a map are data, so they stay out of the log.
      const rest = schema.additionalProperties
      return [[key, mend(rest, item, under(at, "*"), changes)]]
    }),
  )
}

/** The answer as its schema allows it, where dropping and cutting is enough. */
export function mended<T extends Json>(
  tool: string,
  schema: Json | undefined,
  answer: T,
): T {
  if (!schema || validate(schema, answer).length === 0) return answer
  const changes: Changes = { dropped: [], cut: [] }
  const fit = mend(schema, answer, "", changes) as T
  const dropped = [...new Set(changes.dropped)]
  const cut = [...new Set(changes.cut)]
  if (dropped.length + cut.length > 0) {
    console.error("[mcp] answer mended to fit the output schema", {
      tool,
      dropped,
      cut,
    })
  }
  return fit
}
