"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import Link from "next/link"

import { useAction } from "@/components/admin/use-action"
import { CardList } from "@/components/shared/card-list"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { setOutageMonitorAction } from "@/lib/actions/outages"
import { paths } from "@/lib/core/urls"
import { OUTAGES } from "@/lib/strings/outages"

export type MonitorRow = {
  id: string
  name: string
  address: string | null
  app: string | null
  ignored: boolean
  downSince: string | null
  issueNumber: number | null
  lastSeenAt: string
}

/** Names and addresses come from outside: plain text, never a link. */
export function OutageMonitors({
  monitors,
  apps,
}: {
  monitors: MonitorRow[]
  apps: { slug: string; name: string }[]
}) {
  const { run, pending, error } = useAction(setOutageMonitorAction)
  return (
    <section className="flex flex-col gap-3">
      <h2>{OUTAGES.monitors}</h2>
      <p className="text-muted-foreground">{OUTAGES.monitorsLead}</p>
      <CardList
        rows={monitors}
        rowKey={(monitor) => monitor.id}
        empty={<p className="text-muted-foreground">{OUTAGES.noMonitors}</p>}
        columns={[
          {
            header: OUTAGES.monitor,
            cell: (monitor) => (
              <span className="break-words">
                {monitor.name}
                {monitor.address && (
                  <span className="text-muted-foreground block text-xs font-normal break-all">
                    {monitor.address}
                  </span>
                )}
              </span>
            ),
          },
          {
            header: OUTAGES.state,
            cell: (monitor) => (
              <span className="flex flex-wrap items-center gap-2">
                {monitor.ignored ? (
                  <Pill>{OUTAGES.ignored}</Pill>
                ) : monitor.downSince ? (
                  <Pill tone="danger">{OUTAGES.down}</Pill>
                ) : (
                  <Pill tone="success">{OUTAGES.up}</Pill>
                )}
                {monitor.issueNumber && (
                  <Link
                    href={paths.issue(monitor.issueNumber)}
                    className="inline-flex min-h-11 items-center underline md:min-h-0"
                  >
                    {OUTAGES.issue(monitor.issueNumber)}
                  </Link>
                )}
              </span>
            ),
          },
          {
            header: OUTAGES.lastSeen,
            cell: (monitor) => <RelativeTime date={monitor.lastSeenAt} />,
          },
          {
            header: OUTAGES.app,
            cell: (monitor) => (
              <Select
                aria-label={OUTAGES.appOf(monitor.name)}
                className="h-11 max-w-full"
                value={monitor.app ?? ""}
                disabled={pending}
                onChange={(event) =>
                  run({ id: monitor.id, app: event.target.value })
                }
              >
                <option value="">{OUTAGES.reviewer}</option>
                {apps.map((app) => (
                  <option key={app.slug} value={app.slug}>
                    {app.name}
                  </option>
                ))}
              </Select>
            ),
          },
          {
            header: "",
            cell: (monitor) => (
              <Button
                type="button"
                size="lg"
                variant="outline"
                disabled={pending}
                onClick={() =>
                  run({ id: monitor.id, ignored: !monitor.ignored })
                }
              >
                {monitor.ignored ? OUTAGES.watch : OUTAGES.ignore}
              </Button>
            ),
          },
        ]}
      />
      <FormError error={error?.error} />
    </section>
  )
}
