import { ButtonLink, buttonVariants } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { CopyButton } from "@kaperkunde/ui/copy-button"
import { notFound } from "next/navigation"

import { PortalSwitches } from "@/components/admin/portal-switches"
import { ForgeInputsCard } from "@/components/forge/forge-inputs-card"
import { getApp } from "@/lib/core/actions/apps"
import { listRepositories } from "@/lib/core/actions/forge"
import { absolute, paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { inputStrings } from "@/lib/strings/admin"
import { forgeNames } from "@/lib/strings/forge"

const SAMPLE = `POST /api/v1/reports
Authorization: Bearer kd_live_…

{ "reporter": "u_8c1f…",
  "emailTrusted": false,
  "text": "Streak resets…" }`

export default async function InputsPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const { app: slug } = await params
  const org = await currentOrg(await requireAdmin())
  const found = await runQuery(getApp, { app: slug })
  if (!org || !found.ok) notFound()
  const { app } = found
  const portal = paths.portal(org.slug, app.slug)
  const counts = app.reportsLast30Days
  const total = counts.api + counts.forge + counts.portal + counts.monitor
  // Named after the host when the app's repositories are all on one.
  const repos = await runQuery(listRepositories, { app: app.id })
  const hosts = new Set(
    repos.ok ? repos.repositories.map((repo) => repo.provider) : [],
  )
  const [host] = hosts
  const via = {
    ...inputStrings.via,
    ...(host && hosts.size === 1 ? { forge: `via ${forgeNames[host]}` } : {}),
  }
  const share = (n: number) => (total ? Math.round((n / total) * 100) : 0)

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{inputStrings.api}</h2>
          <p className="text-muted-foreground">{inputStrings.apiText}</p>
          <pre className="bg-muted overflow-x-auto rounded-lg p-3 font-mono text-xs">
            {SAMPLE}
          </pre>
          <div className="flex flex-wrap gap-2">
            {/* A file, not a page: a plain link, so nothing prefetches it. */}
            <a
              href={paths.openapi()}
              className={buttonVariants({ variant: "outline", size: "lg" })}
            >
              {inputStrings.openapi}
            </a>
            <CopyButton
              value={absolute(paths.openapi())}
              label={inputStrings.copyLink}
              variant="outline"
              size="lg"
            />
          </div>
          <p className="text-muted-foreground text-xs">
            {inputStrings.apiNote}
          </p>
        </CardContent>
      </Card>

      <ForgeInputsCard appId={app.id} />

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{inputStrings.portal}</h2>
          <p className="text-muted-foreground">{inputStrings.portalText}</p>
          <code className="font-mono text-xs break-all">
            {absolute(portal)}
          </code>
          <div className="flex flex-wrap gap-2">
            {app.portalEnabled && (
              <ButtonLink href={portal} variant="outline" size="lg">
                {inputStrings.open}
              </ButtonLink>
            )}
            <CopyButton
              value={absolute(portal)}
              label={inputStrings.copy}
              variant="outline"
              size="lg"
            />
          </div>
          <PortalSwitches app={app.slug} values={app} />
          <p className="text-muted-foreground text-xs">
            {inputStrings.limited}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-2">
          <h2>{inputStrings.total(total)}</h2>
          <ul className="flex flex-wrap gap-x-6 gap-y-1">
            {(["api", "forge", "portal", "monitor"] as const).map((channel) => (
              <li key={channel}>
                <span className="font-semibold">{share(counts[channel])}%</span>{" "}
                <span className="text-muted-foreground">{via[channel]}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
