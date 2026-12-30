import { handleKey } from "@/lib/core/fix/run-key"
import type { Db } from "@/lib/db"

/** A session that gets its key as its task or a message says. */

export const codeIn = (text: string) => /kd_code_[\w-]+/.exec(text)?.[0]

let caller = 0
export async function askKeyCall(db: Db, bearer?: string) {
  const answer = await handleKey(
    db,
    new Request("https://kaido.example/api/v1/key", {
      method: "POST",
      headers: {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        "x-forwarded-for": `198.51.100.${(caller++ % 250) + 1}`,
      },
    }),
  )
  return { status: answer.status, text: (await answer.text()).trim() }
}

/** The key for the code in the text. Undefined: there is none, or it is used. */
export async function keyFor(db: Db, text: string) {
  const code = codeIn(text)
  if (!code) return undefined
  const { text: header } = await askKeyCall(db, code)
  return /^Authorization: Bearer (kd_ask_[\w-]+)$/.exec(header)?.[1]
}
