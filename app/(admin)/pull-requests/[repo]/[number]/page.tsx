import Link from "next/link"
import { notFound } from "next/navigation"

import { WorkCard } from "@/components/cards/work-card"
import { KeepFresh } from "@/components/pulls/keep-fresh"
import { PullDetails } from "@/components/pulls/pull-details"
import { Talk } from "@/components/cards/talk"
import { pullPage } from "@/lib/core/cards/read"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { PULLS } from "@/lib/strings/pulls"

export default async function PullRequestPage({
  params,
}: {
  params: Promise<{ repo: string; number: string }>
}) {
  const { repo, number: given } = await params
  const org = await currentOrg(await requireAdmin())
  const number = Number(given)
  if (!org || !Number.isSafeInteger(number) || number < 1) notFound()
  const target = { repoId: decodeURIComponent(repo), number }
  const found = await pullPage(getDb(), org.id, target)
  if (!found) notFound()
  return (
    <>
      <KeepFresh />
      <Link
        href={paths.pullRequests()}
        className="text-muted-foreground inline-flex min-h-11 items-center self-start text-sm hover:underline md:min-h-8"
      >
        ← {PULLS.title}
      </Link>
      <WorkCard card={found.card} page />
      <PullDetails pull={found.pull} />
      <Talk orgId={org.id} target={target} />
    </>
  )
}
