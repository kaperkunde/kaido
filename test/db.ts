import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { PrismaPGlite } from "pglite-prisma-adapter"

import type { Db } from "@/lib/db"
import { PrismaClient } from "@/lib/generated/prisma/client"

/**
 * An in-process Postgres with pgvector, every migration applied, behind a real
 * Prisma client. The first call in a test file migrates; later ones are copies.
 */

export type TestDb = {
  db: Db
  pg: PGlite
  close(): Promise<void>
}

const MIGRATIONS = path.join(import.meta.dirname, "..", "prisma", "migrations")

let snapshot: Promise<File | Blob> | undefined

export async function migrationSql(): Promise<{ name: string; sql: string }[]> {
  const entries = await readdir(MIGRATIONS, { withFileTypes: true })
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  return Promise.all(
    names.map(async (name) => ({
      name,
      sql: await readFile(path.join(MIGRATIONS, name, "migration.sql"), "utf8"),
    })),
  )
}

async function migrated(): Promise<File | Blob> {
  const pg = await PGlite.create({ extensions: { vector } })
  for (const { sql } of await migrationSql()) await pg.exec(sql)
  const dump = await pg.dumpDataDir("none")
  await pg.close()
  return dump
}

export async function createTestDb(): Promise<TestDb> {
  const pg = await PGlite.create({
    extensions: { vector },
    loadDataDir: await (snapshot ??= migrated()),
  })
  const db = new PrismaClient({ adapter: new PrismaPGlite(pg) })
  return {
    db,
    pg,
    async close() {
      await db.$disconnect()
      await pg.close()
    },
  }
}
