import { Card, CardContent } from "@kaperkunde/ui/card"

import { listReadRepositories } from "@/lib/core/actions/reads"
import { runQuery } from "@/lib/server/action"
import { READS } from "@/lib/strings/reads"

import { ReadRepos } from "./read-repos"

/**
 * The repositories fixes for an app may read (app Fix setup), or without one
 * those every session gets (Settings, Fixer).
 */
export async function ReadReposCard({ app }: { app?: string }) {
  const found = await runQuery(listReadRepositories, { app })
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div>
          <h2>{app ? READS.listTitle : READS.everyTitle}</h2>
          <p className="text-muted-foreground text-sm">
            {app ? READS.listHint : READS.everyHint}
          </p>
        </div>
        {found.ok ? (
          <ReadRepos app={app} repositories={found.repositories} />
        ) : (
          <p role="alert">{found.message}</p>
        )}
      </CardContent>
    </Card>
  )
}
