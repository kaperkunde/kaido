import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { OpenInOrg } from "@/components/pcp/open-in-org"
import { ToolsRequest } from "@/components/pcp/requests"
import { toolProposals } from "@/lib/core/pcp/proposals"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentAdmin, currentOrg } from "@/lib/server/session"
import { PCP } from "@/lib/strings/pcp"

export const metadata: Metadata = { title: PCP.give.title }
export const dynamic = "force-dynamic"

/** Where the link of propose_fixer_tools leads, as for connecting a PCP. */
export default async function GiveToolsPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const admin = await currentAdmin()
  if (!admin) redirect(paths.signInToTools(id))
  const [asked] = await toolProposals(getDb(), { id })
  const elsewhere =
    asked && (await currentOrg(admin))?.id !== asked.org.id
      ? paths.openIn(asked.org.slug, paths.giveTools(id))
      : null

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <h1>{PCP.give.title}</h1>
          {elsewhere ? (
            <OpenInOrg to={elsewhere} />
          ) : (
            <ToolsRequest asked={asked ?? null} />
          )}
        </CardContent>
      </Card>
    </main>
  )
}
