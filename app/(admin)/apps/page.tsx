import { ButtonLink } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormError } from "@kaperkunde/ui/form-status"

import { SetupHint } from "@/components/admin/setup-hint"
import { CardList } from "@/components/shared/card-list"
import { PageHeader } from "@/components/shared/page-header"
import { listApps } from "@/lib/core/actions/apps"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import {
  appStrings,
  orgStrings,
  removalStrings,
  trustStrings,
} from "@/lib/strings/admin"

export default async function AppsPage() {
  const org = await currentOrg(await requireAdmin())
  if (!org) {
    return (
      <>
        <PageHeader title={appStrings.title} />
        <SetupHint step={1} title={orgStrings.none} />
      </>
    )
  }
  const [result, archived] = await Promise.all([
    runQuery(listApps, {}),
    runQuery(listApps, { archived: true }),
  ])
  if (!result.ok) return <FormError error={result.message} />

  return (
    <>
      <PageHeader
        title={appStrings.title}
        description={appStrings.lead}
        actions={
          <ButtonLink href={paths.newApp()} size="lg">
            {appStrings.add}
          </ButtonLink>
        }
      />
      <CardList
        rows={result.apps}
        rowKey={(app) => app.slug}
        href={(app) => paths.app(app.slug)}
        empty={<SetupHint step={2} title={appStrings.none} />}
        columns={[
          {
            header: appStrings.columns.app,
            cell: (app) => (
              <>
                {app.name}
                <span className="text-muted-foreground block font-mono text-xs font-normal">
                  {app.slug}
                </span>
              </>
            ),
          },
          {
            header: appStrings.columns.repositories,
            cell: (app) =>
              app.repositories.length === 0
                ? appStrings.noRepositories
                : app.repositories.map((repo) => (
                    <span key={repo.fullName} className="block break-all">
                      {repo.fullName}
                      {repo.provider === "forgejo" && " (Forgejo)"}
                    </span>
                  )),
          },
          { header: appStrings.columns.open, cell: (app) => app.openIssues },
          {
            header: appStrings.columns.accepts,
            cell: (app) =>
              app.acceptedTrust
                .map((level) => trustStrings.summary[level])
                .join(", "),
          },
          {
            header: appStrings.columns.portal,
            cell: (app) => (app.portalEnabled ? appStrings.on : appStrings.off),
          },
          {
            header: appStrings.columns.fixing,
            cell: (app) => {
              const on = app.repositories.filter((r) => r.fixingEnabled).length
              return on
                ? appStrings.fixing(on, app.repositories.length)
                : appStrings.fixingNone
            },
          },
        ]}
      />
      {archived.ok && archived.apps.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2>{removalStrings.archivedTitle}</h2>
          <CardList
            rows={archived.apps}
            rowKey={(app) => app.slug}
            href={(app) => paths.app(app.slug)}
            columns={[
              { header: appStrings.columns.app, cell: (app) => app.name },
              {
                header: appStrings.columns.open,
                cell: (app) => app.openIssues,
              },
            ]}
          />
        </section>
      )}
      <Card>
        <CardContent className="flex flex-col items-start gap-2">
          <h2>{appStrings.agentsTitle}</h2>
          <p className="text-muted-foreground">{appStrings.agentsText}</p>
          <ButtonLink href={paths.agents()} variant="outline" size="lg">
            {appStrings.agentsLink}
          </ButtonLink>
        </CardContent>
      </Card>
    </>
  )
}
