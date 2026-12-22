import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"

import { listRepositories } from "@/lib/core/actions/forge"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"

import { ImportNote } from "./import-note"
import { PushSwitch, RepositorySwitches } from "./sync-switches"
import { SyncPill } from "./sync-pill"

export type ForgeInputsCardProps = { appId: string }

const CARD = "border-border bg-card rounded-card flex flex-col gap-3 border p-4"

/** A card for each repository's issues on an app's Inputs tab (screen 05). */
export async function ForgeInputsCard({ appId }: ForgeInputsCardProps) {
  // The query checks the app is in the current organization.
  const found = await runQuery(listRepositories, { app: appId })
  if (!found.ok) return <FormError error={found.message} />
  const app = await getDb().app.findUniqueOrThrow({
    where: { id: appId },
    select: { slug: true, pushIssuesToForge: true },
  })

  if (found.repositories.length === 0) {
    return (
      <section className={CARD}>
        <h2>{forgeCopy.repositories}</h2>
        <Link
          href={paths.app(app.slug, "repositories")}
          className="text-primary inline-flex min-h-11 items-center font-semibold"
        >
          {forgeCopy.connectTitle}
        </Link>
      </section>
    )
  }

  return (
    <>
      {found.repositories.map((repo) => (
        <section key={repo.id} className={CARD}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2>{forgeCopy.issuesTitle(forgeNames[repo.provider])}</h2>
              <p className="font-mono text-sm break-all">{repo.fullName}</p>
              {repo.apps.length > 1 && (
                <p className="text-muted-foreground text-sm">
                  {forgeCopy.usedBy(repo.apps.map((a) => a.name).join(", "))}.{" "}
                  {forgeCopy.issueNote}
                </p>
              )}
            </div>
            <SyncPill sync={repo.sync} error={repo.error} />
          </div>
          <ImportNote importing={repo.importing} error={repo.importError} />
          <RepositorySwitches
            repositoryId={repo.id}
            pullIssues={repo.pullIssues}
            pullBotIssues={repo.pullBotIssues}
          />
        </section>
      ))}
      <section className={CARD}>
        <PushSwitch app={app.slug} pushIssues={app.pushIssuesToForge} />
      </section>
    </>
  )
}
