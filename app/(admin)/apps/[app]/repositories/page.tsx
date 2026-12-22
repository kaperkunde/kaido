import { FormError } from "@kaperkunde/ui/form-status"
import { notFound } from "next/navigation"

import { ConnectRepoForm } from "@/components/forge/connect-repo-form"
import {
  DisconnectButton,
  RepositoryActions,
} from "@/components/forge/row-actions"
import { SyncPill } from "@/components/forge/sync-pill"
import { EmptyState } from "@/components/shared/empty-state"
import { Pill } from "@/components/shared/pill"
import {
  listForgeConnections,
  listRepositories,
} from "@/lib/core/actions/forge"
import { runQuery } from "@/lib/server/action"
import { findApp } from "@/lib/server/apps"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"

const CARD = "border-border bg-card rounded-card border p-4"

export default async function RepositoriesPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const app = await findApp((await params).app)
  if (!app) notFound()
  const [repos, forges] = await Promise.all([
    runQuery(listRepositories, { app: app.id }),
    runQuery(listForgeConnections, {}),
  ])
  if (!repos.ok) return <FormError error={repos.message} />

  return (
    <div className="flex flex-col gap-4">
      {repos.repositories.length === 0 ? (
        <EmptyState title={forgeCopy.none} />
      ) : (
        <ul className="flex flex-col gap-2">
          {repos.repositories.map((repo) => (
            <li key={repo.id} className={`${CARD} flex flex-col gap-3`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-semibold break-all">
                    {repo.url ? (
                      <a
                        href={repo.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="hover:underline"
                      >
                        {repo.fullName}
                      </a>
                    ) : (
                      repo.fullName
                    )}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {forgeNames[repo.provider]}
                  </p>
                </div>
                <div className="flex flex-wrap items-start gap-2">
                  <Pill tone={repo.fixing ? "success" : "neutral"}>
                    {!repo.fixingAvailable
                      ? forgeCopy.noFixing
                      : repo.fixing
                        ? forgeCopy.fixingOn
                        : forgeCopy.fixingOff}
                  </Pill>
                  <SyncPill sync={repo.sync} error={repo.error} />
                </div>
              </div>
              <RepositoryActions repositoryId={repo.id} name={repo.fullName} />
            </li>
          ))}
        </ul>
      )}

      <section className={`${CARD} flex flex-col gap-3`}>
        <h2>{forgeCopy.connectTitle}</h2>
        <ConnectRepoForm appId={app.id} />
      </section>

      {forges.ok && forges.connections.length > 0 && (
        <section className={`${CARD} flex flex-col gap-3`}>
          <h2>{forgeCopy.connections}</h2>
          <ul className="flex flex-col gap-2">
            {forges.connections.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span className="min-w-0 break-all">{row.label}</span>
                {row.repositories === 0 && (
                  <DisconnectButton connectionId={row.id} />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
