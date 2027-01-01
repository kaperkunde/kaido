import Link from "next/link"
import type { z } from "zod"

import { BranchButtons } from "@/components/branches/branch-buttons"
import { ExternalLink } from "@/components/fix/safe-link"
import { RelativeTime } from "@/components/shared/relative-time"
import type { leftBranches } from "@/lib/core/actions/branches"
import { paths } from "@/lib/core/urls"
import { LEFT_BRANCHES } from "@/lib/strings/branches"

type RepoRow = z.output<typeof leftBranches.output>["repositories"][number]

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/** One card a repository. Names and headlines are the forge's: plain text. */
export function LeftBranches({ repos }: { repos: RepoRow[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {repos.map((repo) => (
        <li
          key={repo.id}
          className="border-border bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4"
        >
          <h3 className="font-semibold wrap-anywhere">{repo.fullName}</h3>
          {repo.error && (
            <p className="text-warning text-sm wrap-anywhere">{repo.error}</p>
          )}
          {repo.branches.map((branch) => (
            <div
              key={branch.id}
              className="border-border flex min-w-0 flex-col gap-1 border-t pt-3"
            >
              <bdi className="font-semibold wrap-anywhere">
                {branch.headline || LEFT_BRANCHES.noHeadline}
              </bdi>
              <p className="text-muted-foreground text-xs wrap-anywhere">
                <bdi className="font-mono">{branch.name}</bdi>
                {" · "}
                {LEFT_BRANCHES.last} <RelativeTime date={branch.committedAt} />
              </p>
              <p className="flex flex-wrap gap-x-4 text-sm">
                <ExternalLink href={branch.url} className={LINK}>
                  {LEFT_BRANCHES.see}
                </ExternalLink>
                {branch.issueNumber !== null && (
                  <Link href={paths.issue(branch.issueNumber)} className={LINK}>
                    {LEFT_BRANCHES.issue(branch.issueNumber)}
                  </Link>
                )}
              </p>
              <BranchButtons id={branch.id} head={branch.head} />
            </div>
          ))}
        </li>
      ))}
    </ul>
  )
}
