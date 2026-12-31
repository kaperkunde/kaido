import { type messages, type PGlite, protocol } from "@electric-sql/pglite"

/**
 * PGlite parses, plans and describes a query each time it runs, and reads its
 * list of columns twice. The tables are wide, and a test file sends the same
 * few hundred queries thousands of times. With this, PGlite prepares a query
 * the first time, and only binds and runs it after that.
 */

type Answer = messages.BackendMessage[]
type Statement = {
  name: string
  parsed: Answer
  parameters?: Answer
  columns?: Answer
}

const [PARSE, DESCRIBE, BIND, SIMPLE, SYNC] = [..."PDBQS"].map((letter) =>
  letter.charCodeAt(0),
)
const STATEMENT = SYNC

/** A message is a letter, its length in 4 bytes, and its fields. */
const FIELDS = 5

/** Where PGlite leaves the name of the statement empty: a single zero byte. */
function named(message: Uint8Array, at: number, name: string): Uint8Array {
  const out = Buffer.concat([
    message.subarray(0, at),
    Buffer.from(name),
    message.subarray(at),
  ])
  out.writeInt32BE(out.length - 1, 1)
  return out
}

/** A changed table changes what a query on it answers with. */
const CHANGES_TABLES = /\b(?:alter|create|drop)\b/i

export function reuseStatements(pg: PGlite): void {
  const send = pg.execProtocolStream.bind(pg)
  const known = new Map<string, Statement>()
  let count = 0
  /** What the messages up to the next sync are about. */
  let current: Statement | undefined

  pg.execProtocolStream = async (message, options) => {
    const kind = message[0]
    if (kind === PARSE || kind === SIMPLE) {
      current = undefined
      // With the types of the parameters, where they are given.
      const query = Buffer.from(message.subarray(FIELDS)).toString("latin1")
      if (CHANGES_TABLES.test(query)) known.clear()
      else if (kind === PARSE) {
        current = known.get(query)
        if (current) return current.parsed
        const name = `s${++count}`
        const parsed = await send(named(message, FIELDS, name), options)
        current = { name, parsed }
        known.set(query, current)
        return parsed
      }
    } else if (kind === SYNC) {
      current = undefined
    } else if (current && kind === BIND) {
      // After the name of the portal, which is empty too.
      return send(named(message, FIELDS + 1, current.name), options)
    } else if (current && kind === DESCRIBE) {
      if (message[FIELDS] !== STATEMENT) {
        return (current.columns ??= await send(message, options))
      }
      const ask = protocol.serialize.describe({ type: "S", name: current.name })
      return (current.parameters ??= await send(ask, options))
    }
    return send(message, options)
  }
}
