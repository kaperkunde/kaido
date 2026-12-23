import Link from "next/link"

import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { listOpenPulls } from "@/lib/core/pulls/list"
import { paths } from "@/lib/core/urls"
import { PULLS } from "@/lib/strings/pulls"

export type PullRow = Awaited<ReturnType<typeof listOpenPulls>>["items"][number]

const CHECK_TONES: Record<PullRow["checks"], Tone> = {
  passed: "success",
  failed: "danger",
  running: "warning",
  none: "neutral",
  unknown: "neutral",
}

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/** One card a pull request. Its words come from the forge: plain text only. */
export function PullCards({ pulls }: { pulls: PullRow[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {pulls.map((pull) => (
        <li
          key={`${pull.repoId}#${pull.number}`}
          className="border-border bg-card rounded-card flex min-w-0 flex-col gap-1 border p-4"
        >
          {pull.url?.startsWith("https://") ? (
            <ExternalLink
              href={pull.url}
              className="flex min-h-11 items-center font-semibold hover:underline md:min-h-0"
            >
              <bdi className="min-w-0 wrap-anywhere">{pull.title}</bdi>
            </ExternalLink>
          ) : (
            <bdi className="font-semibold wrap-anywhere">{pull.title}</bdi>
          )}
          <p className="text-muted-foreground text-xs wrap-anywhere">
            {pull.repo} #{pull.number} ·{" "}
            {pull.openedBy === "kaido" ? (
              PULLS.byKaido
            ) : (
              <bdi>{PULLS.by(pull.author)}</bdi>
            )}{" "}
            · <RelativeTime date={pull.createdAt} /> ·{" "}
            <bdi>{PULLS.into(pull.base)}</bdi>
          </p>
          <p className="mt-1 flex flex-wrap gap-1">
            {pull.needsPerson && (
              <Pill tone="warning">{PULLS.needsPerson}</Pill>
            )}
            {pull.draft && <Pill>{PULLS.draft}</Pill>}
            <Pill tone={CHECK_TONES[pull.checks]}>
              {PULLS.checks[pull.checks]}
            </Pill>
            {pull.conflicts && <Pill tone="danger">{PULLS.conflicts}</Pill>}
          </p>
          {(pull.issueNumber !== null || pull.fixRun) && (
            <p className="flex flex-wrap gap-x-4">
              {pull.issueNumber !== null && (
                <Link href={paths.issue(pull.issueNumber)} className={LINK}>
                  {PULLS.issue(pull.issueNumber)}
                </Link>
              )}
              {pull.fixRun && (
                <Link href={paths.fixRun(pull.fixRun.id)} className={LINK}>
                  {PULLS.fixRun(pull.fixRun.number)}
                </Link>
              )}
            </p>
          )}
        </li>
      ))}
    </ul>
  )
}
