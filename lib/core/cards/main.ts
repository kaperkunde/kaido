import { shortRepo } from "@/lib/core/issues/labels"
import type { listMainBranches } from "@/lib/core/main/list"
import { stateView } from "@/lib/core/state/issue"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { BUTTON, QUESTION } from "@/lib/strings/cards"
import { MAIN } from "@/lib/strings/main"

import { actButton, https } from "./issue"
import { issueCards } from "./read"
import type { CardView } from "./types"
import { joined } from "./words"

/**
 * What fails on a main branch, as a card: that of its issue where the issue
 * says it all, else one of its own.
 */

type Repo = Awaited<ReturnType<typeof listMainBranches>>["repositories"][number]
type Check = Repo["checks"][number]

/** Before there is an open issue, or after it was closed as fixed. */
export function mainCard(
  repo: Pick<Repo, "id" | "fullName">,
  check: Check,
): CardView {
  const words = MAIN.card
  const { name, branch, fix, issueNumber, newerRunning } = check
  const run = https(check.latest.url)
  const waits = fix === "next_run"
  const noApp = fix === "no_app"
  const step = check.step && MAIN.step(check.step)
  return {
    of: "main",
    key: `main-${repo.id}-${branch}-${check.workflow}-${name}`,
    name: shortRepo(repo.fullName),
    href: paths.mainBranches(),
    badge: null,
    title: (waits ? words.failed : words.fails)(name, branch),
    state: stateView({
      state: noApp ? "needs_you" : "waiting",
      reason: noApp ? "no_app" : waits ? "next_run" : "may_pass",
      owner: "triage",
      next: noApp ? "you" : "nobody",
      what: null,
      since: new Date(
        check.fixedAt ?? (check.failingSince ?? check.latest).finishedAt,
      ),
    }),
    summary: waits
      ? joined([words.notProven, newerRunning ? words.underWay : words.nextRun])
      : noApp
        ? joined([step, words.noApp])
        : joined([
            step,
            newerRunning ? MAIN.rerunning : null,
            issueNumber !== null
              ? words.again
              : newerRunning
                ? words.soonRunning
                : words.soon,
          ]),
    link:
      issueNumber !== null
        ? {
            words: words.issue,
            label: `#${issueNumber}`,
            href: paths.issue(issueNumber),
          }
        : null,
    question: noApp ? QUESTION.linkApp : null,
    answers: noApp
      ? [
          actButton("answer", BUTTON.openRepositories, {
            do: "open",
            url: paths.repositories(),
          }),
        ]
      : [],
    actions: [
      ...(run
        ? [actButton("run", BUTTON.openRun, { do: "open", url: run })]
        : []),
      // For who knows that the fix was none.
      ...(waits && issueNumber !== null
        ? [
            actButton("reopen", BUTTON.reopenOther(issueNumber), {
              do: "reopen",
              number: issueNumber,
            }),
          ]
        : []),
    ],
    talk: null,
  }
}

/** The same repositories, with the card of each check that fails. */
export async function withMainCards<
  R extends Pick<Repo, "id" | "fullName" | "checks">,
>(db: Db, orgId: string, repos: R[], now = new Date()) {
  const ofIssue = ({ state, issueNumber, issueOpen, fix }: Check) =>
    state === "failing" && (issueOpen || fix === "closed") ? issueNumber : null
  const numbers = repos
    .flatMap(({ checks }) => checks)
    .flatMap((check) => ofIssue(check) ?? [])
  const cards = new Map(
    (await issueCards(db, orgId, numbers, now)).map((card) => [
      card.href,
      card,
    ]),
  )
  return repos.map((row) => {
    const { checks, ...repo } = row
    return {
      ...repo,
      checks: checks.map((check) => {
        const number = ofIssue(check)
        const issue = number !== null && cards.get(paths.issue(number))
        return {
          ...check,
          card:
            check.state === "failing" ? issue || mainCard(row, check) : null,
        }
      }),
    }
  })
}
