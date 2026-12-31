import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

import type { FullConfig } from "@playwright/test"

import { getDb } from "@/lib/db"
import { seedDemo, signInDemo } from "@/test/demo"

/** Fills the empty database and keeps the admin's session for the pages. */
export default async function seed(config: FullConfig) {
  const db = getDb()
  await seedDemo(db)
  const cookies = await signInDemo(db)
  await db.$disconnect()

  const file = config.projects[0]?.use.storageState as string
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(
    file,
    JSON.stringify({
      cookies: cookies.map((cookie) => ({
        ...cookie,
        domain: "localhost",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      })),
      origins: [],
    }),
  )
}
