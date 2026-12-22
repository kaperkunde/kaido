import { readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { ENV_NAMES, readEnv } from "./env"

describe("the environment", () => {
  it("is all listed in .env.example", async () => {
    const example = await readFile(
      path.join(import.meta.dirname, "..", ".env.example"),
      "utf8",
    )
    const listed = [...example.matchAll(/^#? ?([A-Z][A-Z0-9_]+)=/gm)].map(
      (match) => match[1],
    )
    expect(ENV_NAMES.filter((name) => !listed.includes(name))).toEqual([])
  })

  it("treats an empty value as unset", () => {
    const env = readEnv({ DATABASE_URL: "postgres://x", KAIDO_URL: "" })
    expect(env.KAIDO_URL).toBe("http://localhost:3000")
  })

  it("refuses more dimensions than the column holds", () => {
    expect(() =>
      readEnv({
        DATABASE_URL: "postgres://x",
        KAIDO_EMBEDDINGS_DIMENSIONS: "1536",
      }),
    ).toThrow(/KAIDO_EMBEDDINGS_DIMENSIONS/)
  })
})
