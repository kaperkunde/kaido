import { readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

import { ENV_NAMES } from "@/lib/env"

const read = (file: string) =>
  readFile(path.join(import.meta.dirname, "..", file), "utf8")

describe(".env.example and the compose files", () => {
  it("list every variable Kaido reads", async () => {
    const listed = [
      ...(await read(".env.example")).matchAll(/^(KAIDO_\w+|DATABASE_URL)=/gm),
    ]
      .map((match) => match[1])
      .sort()
    expect(listed).toEqual([...ENV_NAMES].sort())
    for (const file of ["docker-compose.yaml", "docker-compose.coolify.yml"]) {
      const compose = await read(file)
      for (const name of ENV_NAMES) expect(compose).toContain(`      ${name}: `)
    }
  })
})
