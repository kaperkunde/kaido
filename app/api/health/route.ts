import { healthRoute } from "@kaperkunde/next-kit"

import { getMigrationProblem, hasVectorExtension } from "@/lib/core/migrations"
import { getDb } from "@/lib/db"
import { env } from "@/lib/env"

export const dynamic = "force-dynamic"

const check = healthRoute({
  checks: {
    database: async () => getDb().$queryRawUnsafe("SELECT 1"),
    migrations: async () => (await getMigrationProblem(getDb())) === null,
    vector: async () => hasVectorExtension(getDb()),
  },
})

/** Public: names checks and the embeddings provider's id, never errors. */
export async function GET(): Promise<Response> {
  const response = await check()
  const body = (await response.json()) as object
  return Response.json(
    { ...body, embeddings: env().KAIDO_EMBEDDINGS_PROVIDER },
    { status: response.status, headers: { "cache-control": "no-store" } },
  )
}
