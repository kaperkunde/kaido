import { CopyableValue } from "@kaperkunde/ui/copy-button"

import { NoOrganization } from "@/components/issues/parts"
import { OutageKeys } from "@/components/outages/outage-keys"
import { OutageMonitors } from "@/components/outages/outage-monitors"
import { PageHeader } from "@/components/shared/page-header"
import { listApps } from "@/lib/core/actions/apps"
import { getOutageSettings } from "@/lib/core/actions/outages"
import { runQuery } from "@/lib/server/action"
import { OUTAGES } from "@/lib/strings/outages"

export default async function OutagesPage() {
  const [settings, list, archived] = await Promise.all([
    runQuery(getOutageSettings, {}),
    runQuery(listApps, {}),
    runQuery(listApps, { archived: true }),
  ])
  if (!settings.ok || !list.ok) return <NoOrganization />
  // One a monitor still belongs to is shown, so that it does not look unset.
  const kept = (archived.ok ? archived.apps : []).filter(({ slug }) =>
    settings.monitors.some((monitor) => monitor.app === slug),
  )
  return (
    <>
      <PageHeader title={OUTAGES.title} description={OUTAGES.lead} />
      <section className="flex flex-col gap-3">
        <h2>{OUTAGES.setup}</h2>
        <ol className="text-muted-foreground flex list-decimal flex-col gap-1 pl-5">
          {OUTAGES.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <p>{OUTAGES.second}</p>
        <div className="flex flex-col gap-1">
          <p className="text-xs font-semibold">{OUTAGES.address}</p>
          <CopyableValue value={settings.webhookUrl} className="break-all" />
        </div>
      </section>
      <OutageKeys keys={settings.keys} />
      <OutageMonitors
        monitors={settings.monitors}
        apps={[
          ...list.apps.map(({ slug, name }) => ({ slug, name })),
          ...kept.map(({ slug, name }) => ({
            slug,
            name: OUTAGES.archived(name),
          })),
        ]}
      />
    </>
  )
}
