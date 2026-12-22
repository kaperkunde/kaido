import { cachedClient } from "@kaperkunde/next-kit/prisma"
import { PrismaPg } from "@prisma/adapter-pg"

import { env } from "@/lib/env"
import { PrismaClient, type Prisma } from "@/lib/generated/prisma/client"

/** What every domain function takes. Tests pass the one from test/db.ts. */
export type Db = PrismaClient
/** A Db or an open transaction of one. */
export type DbTx = PrismaClient | Prisma.TransactionClient

let client: Db | undefined

export function getDb(): Db {
  return (client ??= cachedClient(
    "kaido.prisma",
    () =>
      new PrismaClient({
        adapter: new PrismaPg({ connectionString: env().DATABASE_URL }),
      }),
  ))
}
