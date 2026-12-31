import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

const root = path.join(import.meta.dirname, "..")
const read = (file: string) => readFile(path.join(root, file), "utf8")

describe("the code map in CLAUDE.md", () => {
  it("names only files, folders and sections that exist", async () => {
    const map = /^## Find your way\n([\s\S]*?)^## /m.exec(
      await read("CLAUDE.md"),
    )![1]!
    const headings = [
      ...(await read("ARCHITECTURE.md")).matchAll(/^## (.+)$/gm),
    ]
    const sections = headings.map((match) => match[1])

    // A bare file name is in the folder that its area starts with.
    let folder = "lib/core"
    const missing: string[] = []
    let files = 0
    for (const item of map.split(/^(?=- |### )/m)) {
      folder = /^- \*\*.*?`(lib\/core[^`.]*)`/s.exec(item)?.[1] ?? "lib/core"
      for (const [, name] of item.matchAll(/`([\w./()-]+)`/g)) {
        if (!/\/|\.\w+$/.test(name!)) continue
        files++
        const places = [name!, path.join(folder, name!)]
        if (!places.some((place) => existsSync(path.join(root, place))))
          missing.push(name!)
      }
    }
    const named = [...map.matchAll(/"([^"]+)"/g)].map((match) =>
      match[1]!.replace(/\s+/g, " "),
    )
    missing.push(...named.filter((name) => !sections.includes(name)))

    expect(missing).toEqual([])
    expect(files).toBeGreaterThan(50)
    expect(named.length).toBeGreaterThan(30)
  })
})
