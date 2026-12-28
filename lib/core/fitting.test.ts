import { afterEach, expect, it, vi } from "vitest"
import { z } from "zod"

import { fitting } from "./fitting"

const row = z.object({ id: z.number().int(), text: z.string().max(3) })
const rows = [
  { id: 1, text: "abc" },
  { id: 2, text: "secret" },
]
const name = ({ id }: { id: number }) => `#${id}`

afterEach(() => vi.restoreAllMocks())

it("leaves out only what does not fit, names it and logs it", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  const fit = fitting({ door: "mcp" }, "list_rows", row, rows, name)
  expect(fit.items).toEqual([rows[0]])
  expect(fit.leftOut).toEqual([
    { name: "#2", problem: expect.stringMatching(/^text: /) },
  ])
  expect(JSON.stringify(log.mock.calls)).toContain("list_rows")
  expect(JSON.stringify([fit.leftOut, log.mock.calls])).not.toContain("secret")
})

it("keeps everything for a screen", () => {
  expect(fitting({}, "list_rows", row, rows, name)).toEqual({
    items: rows,
    leftOut: [],
  })
})
