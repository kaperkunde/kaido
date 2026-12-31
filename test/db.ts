import { createHash } from "node:crypto"
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { PrismaPGlite } from "pglite-prisma-adapter"

import type { Db } from "@/lib/db"
import { PrismaClient } from "@/lib/generated/prisma/client"

import { reuseStatements } from "./statements"

/**
 * An in-process Postgres with pgvector, every migration applied, behind a real
 * Prisma client. Each is a copy of one that is migrated once and kept on disk
 * until a migration, PGlite or this file changes.
 */

export type TestDb = {
  db: Db
  pg: PGlite
  close(): Promise<void>
}

const ROOT = path.join(import.meta.dirname, "..")
const MIGRATIONS = path.join(ROOT, "prisma", "migrations")
const MODULES = path.join(ROOT, "node_modules")
const KEPT = path.join(MODULES, ".cache", "kaido-test-db")

let snapshot: Promise<Blob> | undefined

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

async function migrated(): Promise<Blob> {
  const pg = await PGlite.create({ extensions: { vector } })
  for (const { sql } of await migrationSql()) await pg.exec(sql)
  const dump = await pg.dumpDataDir("none")
  await pg.close()
  return dump
}

/** Named after all that it is made from, so an old one is never read. */
async function snapshotName(): Promise<string> {
  const hash = createHash("sha256").update(JSON.stringify(await migrationSql()))
  for (const file of [
    import.meta.filename,
    path.join(MODULES, "@electric-sql/pglite/package.json"),
    path.join(MODULES, "@electric-sql/pglite-pgvector/package.json"),
  ]) {
    hash.update(await readFile(file))
  }
  return `${hash.digest("hex")}.tar`
}

async function loadSnapshot(): Promise<Blob> {
  const name = await snapshotName()
  const kept = await readFile(path.join(KEPT, name)).catch(() => undefined)
  if (kept) return new Blob([kept])
  const made = await migrated()
  // Without a place to keep it, the next test file migrates again.
  await keep(name, made).catch(() => undefined)
  return made
}

/** Test files run side by side: none may read one that is half written. */
async function keep(name: string, made: Blob): Promise<void> {
  await mkdir(KEPT, { recursive: true })
  const old = (await readdir(KEPT)).filter(
    (file) => file.endsWith(".tar") && file !== name,
  )
  const own = await mkdtemp(path.join(KEPT, "new-"))
  try {
    await writeFile(path.join(own, name), await made.bytes())
    await rename(path.join(own, name), path.join(KEPT, name))
  } finally {
    await rm(own, { recursive: true, force: true })
  }
  await Promise.all(
    old.map((file) => rm(path.join(KEPT, file), { force: true })),
  )
}

export async function createTestDb(): Promise<TestDb> {
  const pg = await PGlite.create({
    extensions: { vector },
    loadDataDir: await (snapshot ??= loadSnapshot()),
  })
  reuseStatements(pg)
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
