"use client"

import Link from "next/link"
import { useState } from "react"

import { paths } from "@/lib/core/urls"
import { FIXERS } from "@/lib/strings/fixers"

import { Proposal, type ProposalRow } from "./providers"

/** One request to connect a provider, and what became of it. */
export function ConnectRequest({ proposal }: { proposal: ProposalRow | null }) {
  // The request is gone once it is answered: this outlives the refresh.
  const [said, setSaid] = useState<string | null>(null)

  if (proposal && said === null) {
    return (
      <>
        <p className="text-muted-foreground text-sm">{FIXERS.proposedHint}</p>
        <Proposal
          proposal={proposal}
          onDone={(name) =>
            setSaid(
              name === null
                ? FIXERS.request.discarded
                : FIXERS.request.connected(name),
            )
          }
        />
      </>
    )
  }
  return (
    <>
      <p role="status" className="wrap-anywhere">
        {said ?? FIXERS.request.over}
      </p>
      <Link
        href={paths.settings("fixer")}
        className="inline-flex min-h-11 items-center underline"
      >
        {FIXERS.request.settings}
      </Link>
    </>
  )
}
