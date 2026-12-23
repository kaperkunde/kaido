import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"
import { notFound } from "next/navigation"

import { ConnectRepoForm } from "@/components/forge/connect-repo-form"
import { RepositoryHeading } from "@/components/forge/repository-heading"
import { UnlinkButton, UseButton } from "@/components/forge/row-actions"
import { EmptyState } from "@/components/shared/empty-state"
import { listRepositories } from "@/lib/core/actions/forge"
import { KAIDO_APP_SLUG } from "@/lib/core/trust/kaido"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { findApp } from "@/lib/server/apps"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"
import { kaidoCopy } from "@/lib/strings/trust"

const CARD = "border-border bg-card rounded-card border p-4"

export default async function AppRepositoriesPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const app = await findApp((await params).app)
  if (!app) notFound()
  const all = await runQuery(listRepositories, {})
  if (!all.ok) return <FormError error={all.message} />
  const uses = all.repositories.filter((repo) =>
    repo.apps.some((used) => used.id === app.id),
  )
  const others = all.repositories.filter((repo) => !uses.includes(repo))

  return (
    <div className="flex flex-col gap-4">
      {uses.length === 0 ? (
        <EmptyState
          title={forgeCopy.noneHere}
          description={app.slug === KAIDO_APP_SLUG && kaidoCopy.fork}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {uses.map((repo) => (
            <li key={repo.id} className={`${CARD} flex flex-col gap-3`}>
              <RepositoryHeading repo={repo} />
              <UnlinkButton
                app={app.id}
                repositoryId={repo.id}
                label={forgeCopy.unlink}
                confirm={forgeCopy.removeFromAppConfirm(
                  repo.fullName,
                  app.name,
                )}
              />
            </li>
          ))}
        </ul>
      )}

      {others.length > 0 && (
        <section className={`${CARD} flex flex-col gap-3`}>
          <h2>{forgeCopy.useTitle}</h2>
          <ul className="flex flex-col gap-2">
            {others.map((repo) => (
              <li
                key={repo.id}
                className="flex items-center justify-between gap-2"
              >
                <span className="min-w-0">
                  <span className="block break-all">{repo.fullName}</span>
                  <span className="text-muted-foreground block text-xs">
                    {forgeNames[repo.provider]}
                    {repo.apps.length > 0 &&
                      ` · ${forgeCopy.usedBy(repo.apps.map((a) => a.name).join(", "))}`}
                  </span>
                </span>
                <UseButton app={app.id} repositoryId={repo.id} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={`${CARD} flex flex-col gap-3`}>
        <h2>{forgeCopy.addTitle}</h2>
        <ConnectRepoForm appId={app.id} />
      </section>

      <Link
        href={paths.repositories()}
        className="text-primary inline-flex min-h-11 items-center self-start font-semibold"
      >
        {forgeCopy.manage}
      </Link>
    </div>
  )
}
