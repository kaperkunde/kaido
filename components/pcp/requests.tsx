"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState, type ReactNode } from "react"

import { useRun } from "@/components/review/use-run"
import {
  approveFixerToolsAction,
  approvePcpAction,
  discardPcpProposalAction,
} from "@/lib/actions/pcp"
import { shown } from "@/lib/core/pcp/shown"
import { paths } from "@/lib/core/urls"
import { FIXERS } from "@/lib/strings/fixers"
import { PCP } from "@/lib/strings/pcp"

type Asked = { proposal: string; proposedBy: string; throughAgent: boolean }

/** What became of a request, and the way on. */
function Over({
  said,
  to,
  label,
}: {
  said: string
  to: string
  label: string
}) {
  return (
    <>
      <p role="status">{said}</p>
      <Link href={to} className="inline-flex min-h-11 items-center underline">
        {label}
      </Link>
    </>
  )
}

const AskedBy = ({ proposedBy, throughAgent }: Asked) => (
  <p className="text-muted-foreground text-sm">
    {FIXERS.proposedBy(proposedBy, throughAgent)}
  </p>
)

/** Yes or no, both 44 px high at any width. */
function Answer({
  proposal,
  yes,
  onYes,
  onDiscarded,
  pending,
  error,
  run,
}: {
  proposal: string
  yes: string
  onYes: () => void
  onDiscarded: () => void
} & ReturnType<typeof useRun>) {
  return (
    <>
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={pending} onClick={onYes}>
          {yes}
        </Button>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            run(() => discardPcpProposalAction({ proposal }), onDiscarded)
          }
        >
          {FIXERS.discard}
        </Button>
      </div>
    </>
  )
}

/** To connect a PCP: one yes, then its own sign-in. */
export function PcpRequest({
  asked,
  organization,
}: {
  asked: (Asked & { address: string }) | null
  organization: string
}) {
  const router = useRouter()
  const state = useRun()
  // The request is gone once it is answered: this outlives the refresh.
  const [said, setSaid] = useState<string | null>(null)
  const copy = PCP.request
  if (!asked || said !== null) {
    return (
      <Over
        said={said ?? copy.over}
        to={paths.settings("pcp")}
        label={copy.settings}
      />
    )
  }
  const { proposal, address } = asked
  return (
    <>
      <p className="font-mono text-sm break-all">{address}</p>
      <p className="text-sm">{copy.organization(organization)}</p>
      <AskedBy {...asked} />
      <div className="text-sm">
        <h2>{copy.gets}</h2>
        <ul className="list-disc pl-5">
          {copy.getsList.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      <p className="text-sm">{copy.next}</p>
      <Answer
        {...state}
        proposal={proposal}
        yes={copy.yes}
        onYes={() =>
          state.run(
            () => approvePcpAction({ proposal }),
            ({ url }) => window.location.assign(url),
          )
        }
        onDiscarded={() => {
          setSaid(copy.discarded)
          router.refresh()
        }}
      />
    </>
  )
}

export type ToolsAsked = Asked & {
  apps: {
    slug: string
    name: string
    enabled: boolean
    private: boolean | null
    tools: { tool: string; tier: string }[]
  }[]
}

/** To give apps' fixers tools: all of it on one page, with one yes. */
export function ToolsRequest({ asked }: { asked: ToolsAsked | null }) {
  const router = useRouter()
  const state = useRun()
  const [said, setSaid] = useState<string | null>(null)
  const copy = PCP.give
  if (!asked || said !== null) {
    return <Over said={said ?? copy.over} to={paths.apps()} label={copy.apps} />
  }
  const { proposal, apps } = asked
  const done = (what: string) => {
    setSaid(what)
    router.refresh()
  }
  const line = (text: ReactNode) => <p>{text}</p>
  return (
    <>
      <AskedBy {...asked} />
      <ul className="flex flex-col gap-4 text-sm">
        {apps.map((app) => (
          <li key={app.slug} className="flex flex-col gap-1">
            <h2 className="wrap-anywhere">{shown(app.name)}</h2>
            <p className="text-muted-foreground font-mono wrap-anywhere">
              {app.slug}
            </p>
            {line(app.enabled ? copy.isOn : copy.turnsOn)}
            {line(app.tools.length > 0 ? copy.without : copy.none)}
            {app.tools.length > 0 && (
              <ul className="flex flex-col gap-1">
                {app.tools.map(({ tool, tier }) => (
                  <li key={tool}>
                    <span className="font-mono wrap-anywhere">
                      {shown(tool)}
                    </span>{" "}
                    <span className="text-muted-foreground">
                      {PCP.tier[tier] ?? tier}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {app.private !== true &&
              line(
                app.private === false ? PCP.publicRepo : PCP.maybePublicRepo,
              )}
          </li>
        ))}
      </ul>
      {apps.some((app) => app.tools.length > 0) && (
        <p className="text-muted-foreground text-sm">{PCP.allowedHint}</p>
      )}
      <Answer
        {...state}
        proposal={proposal}
        yes={copy.yes}
        onYes={() =>
          state.run(
            () => approveFixerToolsAction({ proposal }),
            () => done(copy.given),
          )
        }
        onDiscarded={() => done(copy.discarded)}
      />
    </>
  )
}
