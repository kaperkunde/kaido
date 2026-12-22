import { readdir } from "node:fs/promises"
import path from "node:path"

import type { Db } from "@/lib/db"

/**
 * next-kit's getMigrationProblem, for Postgres. The entrypoint migrates before
 * the app starts; this is the backstop for a container started another way.
 * Migrations the database has and this build does not are fine (a rollback).
 */
export async function getMigrationProblem(
  db: Db,
  {
    migrationsDir = path.join(
      /* turbopackIgnore: true */ process.cwd(),
      "prisma",
      "migrations",
    ),
  }: { migrationsDir?: string } = {},
): Promise<string | null> {
  let local: string[]
  try {
    const entries = await readdir(/* turbopackIgnore: true */ migrationsDir, {
      withFileTypes: true,
    })
    local = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return "prisma/migrations is missing from this build"
  }

  type Row = {
    migration_name: string
    finished_at: Date | null
    rolled_back_at: Date | null
  }
  let history: Row[]
  try {
    const [table] = await db.$queryRawUnsafe<{ found: boolean }[]>(
      "SELECT to_regclass('_prisma_migrations') IS NOT NULL AS found",
    )
    history = table?.found
      ? await db.$queryRawUnsafe<Row[]>(
          "SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations",
        )
      : []
  } catch (error) {
    console.error("[db] could not read the migration history", error)
    return "could not read the migration history"
  }

  const failed = history
    .filter((row) => !row.finished_at && !row.rolled_back_at)
    .map((row) => row.migration_name)
  if (failed.length > 0) {
    return `migration ${failed.join(", ")} did not finish and has to be resolved by hand (\`prisma migrate resolve\`)`
  }

  const applied = new Set(
    history
      .filter((row) => row.finished_at && !row.rolled_back_at)
      .map((row) => row.migration_name),
  )
  const pending = local.filter((name) => !applied.has(name)).sort()
  return pending.length > 0
    ? `${pending.length} migration(s) not applied: ${pending.join(", ")}`
    : null
}

/** Whether the pgvector extension is installed in this database. */
export async function hasVectorExtension(db: Db): Promise<boolean> {
  const rows = await db.$queryRawUnsafe<unknown[]>(
    "SELECT 1 FROM pg_extension WHERE extname = 'vector'",
  )
  return rows.length > 0
}
