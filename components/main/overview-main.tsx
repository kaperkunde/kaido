import Link from "next/link"

import { WorkCards } from "@/components/cards/work-card"
import { mainBranches } from "@/lib/core/actions/main"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { MAIN } from "@/lib/strings/main"

import { MainUnreadable, readMainCards } from "./main-branch-cards"

/**
 * What fails on a main branch, on the overview. Nothing when nothing does, or
 * when the cards `above` say it all: each piece of work has one card.
 */
export async function OverviewMain({ above = [] }: { above?: string[] }) {
  const result = await runQuery(mainBranches, { failing: true })
  if (!result.ok || result.failing === 0) return null
  const repos = (await readMainCards(result.repositories))
    .map((repo) => ({
      ...repo,
      cards: repo.checks.flatMap(({ card }) =>
        card && !above.includes(card.key) ? card : [],
      ),
    }))
    .filter(({ cards }) => cards.length > 0)
  if (repos.length === 0) return null
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h2>{MAIN.failing}</h2>
        <Link
          href={paths.mainBranches()}
          className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
        >
          {MAIN.all}
        </Link>
      </div>
      {repos.map((repo) => (
        <MainUnreadable key={repo.id} repo={repo} />
      ))}
      <WorkCards cards={repos.flatMap(({ cards }) => cards)} />
    </section>
  )
}
