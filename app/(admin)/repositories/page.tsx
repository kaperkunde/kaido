import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError } from "@kaperkunde/ui/form-status"
import type { Metadata } from "next"
import { Suspense } from "react"

import { SetupHint } from "@/components/admin/setup-hint"
import { FixSetupForm } from "@/components/fix/fix-setup-form"
import { RepoHolds } from "@/components/fix/repo-holds"
import { AppCheckCard } from "@/components/forge/app-check-card"
import { ConnectRepoForm } from "@/components/forge/connect-repo-form"
import { RepositoryHeading } from "@/components/forge/repository-heading"
import {
  AddAppForm,
  DisconnectButton,
  RepositoryActions,
  UnlinkButton,
} from "@/components/forge/row-actions"
import { RepositorySwitches } from "@/components/forge/sync-switches"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listApps } from "@/lib/core/actions/apps"
import {
  listForgeConnections,
  listRepositories,
} from "@/lib/core/actions/forge"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { orgStrings } from "@/lib/strings/admin"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"
import { READS } from "@/lib/strings/reads"

export const metadata: Metadata = { title: "Repositories · Kaido" }

const CARD = "border-border bg-card rounded-card border p-4"

export default async function RepositoriesPage({
  searchParams,
}: {
  /** `setup`: the repository whose fix setup is open. */
  searchParams: Promise<{ setup?: string | string[] }>
}) {
  const { setup } = await searchParams
  const org = await currentOrg(await requireAdmin())
  if (!org) {
    return (
      <>
        <PageHeader title={forgeCopy.repositories} />
        <SetupHint step={1} title={orgStrings.none} />
      </>
    )
  }
  const [repos, forges, apps] = await Promise.all([
    runQuery(listRepositories, {}),
    runQuery(listForgeConnections, {}),
    runQuery(listApps, {}),
  ])
  if (!repos.ok) return <FormError error={repos.message} />

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={forgeCopy.repositories}
        description={forgeCopy.pageIntro}
      />
      {/* It asks GitHub: the page does not wait for that. */}
      <Suspense>
        <AppCheckCard />
      </Suspense>
      {repos.repositories.length === 0 ? (
        <EmptyState title={forgeCopy.none} />
      ) : (
        <ul className="flex flex-col gap-3">
          {repos.repositories.map((repo) => {
            const others = apps.ok
              ? apps.apps.filter(
                  (app) => !repo.apps.some((used) => used.slug === app.slug),
                )
              : []
            return (
              <li key={repo.id} className={`${CARD} flex flex-col gap-4`}>
                <RepositoryHeading repo={repo} />

                <Disclosure
                  title={forgeCopy.appsAndIssues}
                  description={[
                    repo.apps.length
                      ? repo.apps.map((app) => app.name).join(", ")
                      : forgeCopy.noApps,
                    repo.pullIssues
                      ? forgeCopy.pullingOn
                      : forgeCopy.pullingOff,
                  ].join(" · ")}
                  defaultOpen={repo.apps.length === 0}
                >
                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">{forgeCopy.apps}</h3>
                    {repo.apps.length === 0 && (
                      <p className="text-muted-foreground text-sm">
                        {forgeCopy.noApps}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {repo.apps.map((app) => (
                        <UnlinkButton
                          key={app.id}
                          app={app.id}
                          repositoryId={repo.id}
                          label={`${app.name} ✕`}
                          confirm={forgeCopy.removeFromAppConfirm(
                            repo.fullName,
                            app.name,
                          )}
                        />
                      ))}
                    </div>
                    <AddAppForm
                      repositoryId={repo.id}
                      apps={others.map(({ slug, name }) => ({ slug, name }))}
                    />
                  </section>

                  <section className="flex flex-col gap-2">
                    <h3 className="font-semibold">
                      {forgeCopy.issuesTitle(forgeNames[repo.provider])}
                    </h3>
                    <RepositorySwitches
                      repositoryId={repo.id}
                      pullIssues={repo.pullIssues}
                      pullBotIssues={repo.pullBotIssues}
                    />
                  </section>
                </Disclosure>

                {/* A fix reads only what is on GitHub. */}
                {repo.provider === "github" && (
                  <Disclosure
                    title={READS.holds}
                    description={repo.holds || repo.about || READS.noHolds}
                  >
                    <RepoHolds
                      repositoryId={repo.id}
                      holds={repo.holds}
                      about={repo.about}
                    />
                  </Disclosure>
                )}

                {repo.fixingAvailable && (
                  <Disclosure
                    title={forgeCopy.fixSetup}
                    defaultOpen={setup === repo.id}
                  >
                    <FixSetupForm
                      repoId={repo.id}
                      openPaths={setup === repo.id}
                    />
                  </Disclosure>
                )}
                <RepositoryActions
                  repositoryId={repo.id}
                  name={repo.fullName}
                />
              </li>
            )
          })}
        </ul>
      )}

      <Disclosure
        title={forgeCopy.addTitle}
        defaultOpen={repos.repositories.length === 0}
      >
        <ConnectRepoForm />
      </Disclosure>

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
