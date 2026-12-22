import { z } from "zod"

const headersSchema = z.record(z.string(), z.string())

/** A `*_HEADERS` setting: a JSON object of extra request headers. */
export function parseHeaders(
  name: string,
  json: string,
): Record<string, string> {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    value = undefined
  }
  const parsed = headersSchema.safeParse(value)
  if (!parsed.success) {
    // The value is not repeated: it may hold a secret.
    throw new Error(`${name} is not a JSON object of strings`)
  }
  return parsed.data
}
