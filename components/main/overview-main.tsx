import Link from "next/link"

import { mainBranches } from "@/lib/core/actions/main"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { MAIN } from "@/lib/strings/main"

import { MainBranchCards } from "./main-branch-cards"

/** What fails on a main branch, on the overview. Nothing when nothing does. */
export async function OverviewMain() {
  const result = await runQuery(mainBranches, { failing: true })
  if (!result.ok || result.failing === 0) return null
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
      <MainBranchCards repos={result.repositories} />
    </section>
  )
}
