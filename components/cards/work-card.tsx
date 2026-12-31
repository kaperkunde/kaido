"use client"

import { Button } from "@kaperkunde/ui/button"
import { cn } from "@kaperkunde/ui/cn"
import Link from "next/link"
import { useState } from "react"

import { ClockTime } from "@/components/fix/pause-button"
import type { Badge, CardView } from "@/lib/core/cards/types"
import type { Severity } from "@/lib/generated/prisma/enums"
import { BADGE, BUTTON } from "@/lib/strings/cards"
import { PCP } from "@/lib/strings/pcp"
import { TRIAGE } from "@/lib/strings/review"
import { WHY_SETTING } from "@/lib/strings/why-you"

import { CardButtons, JOIN, JOINED, Sent } from "./card-buttons"
import { useChatOf } from "./chats"
import { CommentBox } from "./comment-box"
import { StateLine } from "./state-line"

const SEVERITY: Record<Severity, string> = {
  S1: "bg-destructive text-white",
  S2: "bg-warning-soft text-warning",
  S3: "bg-accent text-primary",
  S4: "bg-muted text-secondary-foreground",
}

/** The only thing on a card that looks like a badge. */
export function CardBadge({ badge }: { badge: Badge }) {
  const chip =
    "mr-2 inline-block rounded-[5px] px-2 align-[2px] text-sm leading-6 font-bold"
  return "severity" in badge ? (
    <span
      className={cn(chip, SEVERITY[badge.severity])}
      title={TRIAGE.severities[badge.severity]}
    >
      {badge.severity}
    </span>
  ) : (
    <span className={cn(chip, "border-input border bg-white leading-[22px]")}>
      {BADGE[badge.kind]}
    </span>
  )
}

const ChatIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="size-5" fill="none">
    <path
      d="M4 3.5h12a1.5 1.5 0 0 1 1.5 1.5v7.5A1.5 1.5 0 0 1 16 14H9l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 4 3.5Z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
  </svg>
)
const LinesIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="size-5" fill="none">
    <path
      d="M3.5 5h13M3.5 10h13M3.5 15h8"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  </svg>
)

/**
 * The one card of an issue or a pull request, on every screen. All words are
 * plain text: many come from reports, sessions and the forge.
 */
export function WorkCard({
  card,
  /** On its own page: its heading is the page's. */
  page = false,
}: {
  card: CardView
  page?: boolean
}) {
  const [isCommenting, setCommenting] = useState(false)
  const { isOpen: isChatting, slot, open, close } = useChatOf(card)
  const [said, setSaid] = useState<string | null>(null)
  const Heading = page ? "h1" : "h3"
  const name = "text-primary font-bold"
  // One of the two at a time.
  const toggle = (what: "chat" | "comment") => {
    setSaid(null)
    setCommenting(what === "comment" && !isCommenting)
    if (isChatting) close()
    else if (what === "chat") open()
  }
  return (
    <article
      aria-label={card.name}
      className={cn(
        "border-border bg-card grid min-w-0 rounded-xl border",
        isChatting && "lg:grid-cols-[minmax(0,1fr)_27.5rem]",
      )}
    >
      <div className="flex min-w-0 flex-col gap-3 p-4 sm:px-6 sm:py-[22px]">
        <div className="flex flex-col gap-1 sm:flex-row-reverse sm:items-baseline sm:justify-between sm:gap-6">
          <StateLine
            state={card.state}
            className="sm:max-w-[45%] sm:flex-none"
          />
          <Heading className="min-w-0 font-sans text-lg leading-snug font-semibold tracking-normal wrap-anywhere sm:text-[19px]">
            {card.badge && <CardBadge badge={card.badge} />}
            {page ? (
              <span className={name}>{card.name}</span>
            ) : (
              <Link
                href={card.href}
                className={cn(name, "py-3 hover:underline sm:py-0")}
              >
                {card.name}
              </Link>
            )}{" "}
            <bdi className="max-sm:block">{card.title}</bdi>
          </Heading>
        </div>
        {card.summary && (
          <p className="text-secondary-foreground max-w-[860px] text-[15px] leading-normal wrap-anywhere">
            {card.summary}
          </p>
        )}
        {card.until && (
          <p className="text-secondary-foreground text-[15px]">
            {card.until.words} <ClockTime at={card.until.at} />.
          </p>
        )}
        {card.link && (
          <p className="text-secondary-foreground text-[15px] wrap-anywhere">
            {card.link.words}{" "}
            <Link
              href={card.link.href}
              className={cn(
                name,
                "inline-flex min-h-11 items-center hover:underline sm:min-h-0",
              )}
            >
              {card.link.label}
            </Link>
          </p>
        )}
        {card.quote && (
          <figure className="flex max-w-[860px] min-w-0 flex-col gap-1">
            <figcaption className="text-secondary-foreground text-[15px] font-semibold wrap-anywhere">
              {card.quote.label}
            </figcaption>
            <blockquote
              // It scrolls, so the keyboard has to reach it.
              tabIndex={0}
              className="bg-muted max-h-80 overflow-auto rounded-md p-3 text-[15px] leading-normal wrap-anywhere whitespace-pre-wrap"
            >
              {card.quote.text}
            </blockquote>
          </figure>
        )}
        {card.question && (
          <p className="text-[17px] leading-snug font-bold wrap-anywhere">
            {card.question}
          </p>
        )}
        {card.question && card.whyYou && (
          <p className="text-secondary-foreground -mt-2 text-[15px] wrap-anywhere">
            {card.whyYou.text}{" "}
            {card.whyYou.setting && (
              <Link
                href={card.whyYou.setting.href}
                className={cn(
                  name,
                  "flex min-h-11 items-center hover:underline sm:inline-flex sm:min-h-0",
                )}
              >
                {WHY_SETTING(card.whyYou.setting.name)}
              </Link>
            )}
          </p>
        )}
        {card.question && card.sends && (
          <div className="flex max-w-[860px] flex-col gap-1">
            <p className="text-secondary-foreground text-[15px]">{PCP.args}</p>
            <Sent text={card.sends} className="max-h-40" />
          </div>
        )}
        <CardButtons answers={card.answers} actions={card.actions}>
          {card.talk && (
            <div className={cn(JOINED, "sm:ml-auto")} role="group">
              <Button
                variant="outline"
                className={JOIN}
                aria-expanded={isChatting}
                onClick={() => toggle("chat")}
              >
                <ChatIcon />
                {BUTTON.chat}
              </Button>
              <Button
                variant="outline"
                className={JOIN}
                aria-expanded={isCommenting}
                onClick={() => toggle("comment")}
              >
                <LinesIcon />
                {BUTTON.comment}
              </Button>
            </div>
          )}
        </CardButtons>
        {isCommenting && card.talk && (
          <CommentBox
            of={card.of}
            talk={card.talk}
            onDone={(words) => {
              setSaid(words)
              setCommenting(false)
            }}
            onCancel={() => setCommenting(false)}
          />
        )}
        <p role="status" className="text-muted-foreground text-sm empty:hidden">
          {said}
        </p>
      </div>
      {isChatting && <div ref={slot} className="contents" />}
    </article>
  )
}

export function WorkCards({ cards }: { cards: CardView[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {cards.map((card) => (
        // A question that arrives later starts afresh.
        <li key={card.key} className="min-w-0">
          <WorkCard card={card} />
        </li>
      ))}
    </ul>
  )
}
