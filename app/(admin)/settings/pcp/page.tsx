import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormStatus } from "@kaperkunde/ui/form-status"
import Link from "next/link"

import { ConnectPcp, DisconnectPcp } from "@/components/pcp/connect-pcp"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { getPcp } from "@/lib/core/actions/pcp"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { PCP } from "@/lib/strings/pcp"

export const dynamic = "force-dynamic"

const LOOK = {
  none: ["neutral", PCP.notConnected],
  connected: ["success", PCP.connected],
  lost: ["warning", PCP.lost],
} as const

export default async function PcpPage({
  searchParams,
}: {
  searchParams: Promise<{ pcp?: string | string[] }>
}) {
  const { pcp: back } = await searchParams
  const result = await runQuery(getPcp, {})
  if (!result.ok) return <p role="alert">{result.message}</p>
  const { state, address, connectedBy, connectedAt, waiting } = result
  const [tone, label] = LOOK[state]
  const note = Object.entries(PCP.back).find(([key]) => key === back)
  // What was so when the admin came back can be over by now.
  const said =
    note && (back === "connected") === (state === "connected") ? note[1] : null
  const good = back === "connected" || back === "disconnected"

  return (
    <>
      <PageHeader title={PCP.title} description={PCP.intro} />
      <Card>
        <CardContent className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2">
            <Pill tone={tone}>{label}</Pill>
            {state !== "none" && (
              <span className="min-w-0 break-all">{address}</span>
            )}
          </p>
          <FormStatus error={good ? null : said} message={good ? said : null} />
          {state === "lost" && <p>{PCP.lostHint}</p>}
          {waiting && state !== "connected" && (
            <div className="text-sm">
              <p>
                {PCP.request.waits}{" "}
                <span className="break-all">{waiting.address}</span>
              </p>
              <Link
                href={paths.connectPcp(waiting.proposal)}
                className="inline-flex min-h-11 items-center underline"
              >
                {PCP.request.open}
              </Link>
            </div>
          )}
          {state === "connected" ? (
            <>
              {connectedAt && (
                <p className="text-muted-foreground text-sm">
                  {PCP.by} {connectedBy}, <RelativeTime date={connectedAt} />
                </p>
              )}
              <p className="text-sm">{PCP.next}</p>
              <DisconnectPcp />
            </>
          ) : (
            <>
              <ConnectPcp address={address ?? ""} again={state === "lost"} />
              {state === "lost" && <DisconnectPcp />}
            </>
          )}
        </CardContent>
      </Card>
    </>
  )
}
