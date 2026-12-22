import { createJobs, sqlTransport, type Jobs } from "@kaperkunde/jobs"

import type { Db } from "@/lib/db"

/**
 * @kaperkunde/jobs over Prisma. The queue lives in the `queue` schema (see its
 * migration). Build a runner with `createJobRunner({ jobs: kaidoJobs(db), … })`.
 * A job's scope is a repository id (a fix), `route:<issue id>` or
 * `import:<repository id>`, and its payload is never a list: what waits is in
 * FixRun, Issue and Repo rows.
 */
export function kaidoJobs(db: Db): Jobs {
  return createJobs({
    transport: sqlTransport({
      schema: "queue",
      sql: {
        transaction: (run) =>
          db.$transaction((tx) =>
            run((sql, params = []) =>
              tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...params),
            ),
          ),
      },
    }),
  })
}
