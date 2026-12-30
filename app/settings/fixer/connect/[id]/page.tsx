import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { ConnectRequest } from "@/components/fix/connect-request"
import { fixerProposals } from "@/lib/core/fix/proposals"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentAdmin } from "@/lib/server/session"
import { FIXERS } from "@/lib/strings/fixers"

export const metadata: Metadata = { title: FIXERS.request.title }
export const dynamic = "force-dynamic"

/**
 * Where the link of connect_fixer_provider leads. Outside the admin pages, so
 * that signing in comes back here (their layout sends to the overview).
 */
export default async function ConnectProviderPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  if (!(await currentAdmin())) redirect(paths.signInToConnect(id))
  const proposal = (await fixerProposals(getDb())).find((one) => one.id === id)

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <h1>{FIXERS.request.title}</h1>
          <ConnectRequest proposal={proposal ?? null} />
        </CardContent>
      </Card>
    </main>
  )
}
