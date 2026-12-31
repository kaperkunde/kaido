import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { OpenInOrg } from "@/components/pcp/open-in-org"
import { PcpRequest } from "@/components/pcp/requests"
import { pcpProposalById } from "@/lib/core/pcp/proposals"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentAdmin, currentOrg } from "@/lib/server/session"
import { PCP } from "@/lib/strings/pcp"

export const metadata: Metadata = { title: PCP.request.title }
export const dynamic = "force-dynamic"

/**
 * Where the link of connect_pcp leads. Outside the admin pages, so that signing
 * in comes back here (their layout sends to the overview).
 */
export default async function ConnectPcpPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const admin = await currentAdmin()
  if (!admin) redirect(paths.signInToPcp(id))
  const asked = await pcpProposalById(getDb(), id)
  // The buttons act in the current organization, so that has to be its own.
  const elsewhere =
    asked && (await currentOrg(admin))?.id !== asked.org.id
      ? paths.openIn(asked.org.slug, paths.connectPcp(id))
      : null

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <h1>{PCP.request.title}</h1>
          {elsewhere ? (
            <OpenInOrg to={elsewhere} />
          ) : (
            <PcpRequest asked={asked} organization={asked?.org.name ?? ""} />
          )}
        </CardContent>
      </Card>
    </main>
  )
}
