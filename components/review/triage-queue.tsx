"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import Link from "next/link"
import { useEffect, useRef, useState, useTransition } from "react"
import type { z } from "zod"

import { Pill } from "@/components/shared/pill"
import { reopenIssueAction } from "@/lib/actions/review"
import type { listReviewQueue } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { QUEUE } from "@/lib/strings/review"

import { DecisionCard, type QueueItem, type RepoLanding } from "./decision-card"
import { TARGET } from "./target"

export type { QueueItem, RepoLanding }

type Preparing = z.output<typeof listReviewQueue.output>["preparing"]

type Done = { text: string; closed?: boolean }

/**
 * Everything that waits for a person, decided where it is listed. An issue that
 * was dealt with stays as one line, so the next one moves up under the thumb.
 */
export function TriageQueue({
  items,
  preparing = [],
  total,
  repos,
}: {
  items: QueueItem[]
  /** They wait too, but there is nothing to decide yet. */
  preparing?: Preparing
  total: number
  repos: RepoLanding
}) {
  const [done, setDone] = useState<Record<number, Done>>({})
  // Every card shown so far: a decided one leaves the server's list.
  const [known, setKnown] = useState<Record<number, QueueItem>>({})
  if (items.some((item) => known[item.number] !== item)) {
    setKnown({
      ...known,
      ...Object.fromEntries(items.map((item) => [item.number, item])),
    })
  }
  const waiting = new Set(items.map((item) => item.number))
  const soon = new Set(preparing.map(({ number }) => number))
  const shown = [
    ...items,
    ...Object.values(known).filter(
      (item) => !waiting.has(item.number) && !soon.has(item.number),
    ),
  ].sort((a, b) => a.number - b.number)
  if (shown.length === 0 && preparing.length === 0) return null

  return (
    <section aria-label={QUEUE.title} className="flex flex-col gap-2">
      <h2 className="flex items-center gap-2">
        {QUEUE.title}
        {total > 0 && <Pill tone="warning">{total}</Pill>}
      </h2>
      <ul className="flex flex-col gap-2">
        {shown.map((item) => (
          <li key={item.number}>
            {waiting.has(item.number) ? (
              <DecisionCard
                // A question that arrives later picks its repository afresh.
                key={item.askedBy?.repoId ?? ""}
                item={{
                  ...item,
                  reasoning: item.verdict?.reasoning ?? null,
                  byRules: item.verdict?.deliveryByRules !== false,
                }}
                repos={repos}
                finish={(text, closed) =>
                  setDone((all) => ({
                    ...all,
                    [item.number]: { text, closed },
                  }))
                }
              />
            ) : (
              <DoneLine
                number={item.number}
                title={item.title}
                done={done[item.number]}
              />
            )}
          </li>
        ))}
        {preparing.map(({ number, title }) => (
          <li
            key={number}
            className="bg-card border-border rounded-card border px-4 py-2 text-sm"
          >
            <Link
              href={paths.issue(number)}
              className="flex min-h-11 min-w-0 flex-col justify-center hover:underline"
            >
              <span className="font-semibold break-words">
                #{number} {title}
              </span>
              <span className="text-muted-foreground">{QUEUE.preparing}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function DoneLine({
  number,
  title,
  done,
}: {
  number: number
  title: string
  done?: Done
}) {
  const [pending, start] = useTransition()
  const [reopened, setReopened] = useState(false)
  const [error, setError] = useState<string>()
  const link = useRef<HTMLAnchorElement>(null)
  // The button just pressed is gone: keep the keyboard where the card was.
  useEffect(() => {
    if (document.activeElement === document.body) {
      link.current?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div role="status" className="text-muted-foreground px-1 text-sm">
      <div className="flex flex-wrap items-center gap-x-3">
        <Link
          ref={link}
          href={paths.issue(number)}
          className="inline-flex min-h-11 min-w-0 flex-1 items-center gap-1 md:min-h-9"
        >
          <span aria-hidden>✓</span>
          <span className="truncate">
            #{number} {title}
          </span>
        </Link>
        <span className="text-foreground font-medium">
          {reopened ? QUEUE.reopened : (done?.text ?? QUEUE.done.other)}
        </span>
        {done?.closed && !reopened && (
          <Button
            variant="ghost"
            className={TARGET}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const state = await reopenIssueAction({ number })
                if (state.status === "error") setError(state.error)
                else setReopened(true)
              })
            }
          >
            {QUEUE.reopen}
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  )
}
