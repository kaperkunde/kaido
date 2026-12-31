"use client"

import { Button } from "@kaperkunde/ui/button"
import { cn } from "@kaperkunde/ui/cn"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import type { z } from "zod"

import { chatAction, getChatAction } from "@/lib/actions/chat"
import type { chat, getChat } from "@/lib/core/actions/chat"
import { pressables } from "@/lib/core/cards/press"
import type { CardButton, CardView, Talk } from "@/lib/core/cards/types"
import { BUTTON } from "@/lib/strings/cards"
import { CHAT } from "@/lib/strings/chat"

import { CardButtons } from "./card-buttons"

type Message = z.output<typeof getChat.output>["messages"][number]
type Pressed = z.output<typeof chat.output>["button"]

/** The fixer answers later. */
const EVERY_MS = 5000

function Said({ message }: { message: Message }) {
  const { from, author, text, comment, state } = message
  if (from === "kaido") {
    return (
      <li className="text-muted-foreground flex items-baseline gap-2 text-sm">
        <span
          aria-hidden
          className="bg-primary size-2 flex-none rounded-full"
        />
        <span className="min-w-0 wrap-anywhere">{text}</span>
      </li>
    )
  }
  const own = from === "person"
  return (
    <li className={cn("flex max-w-[90%] flex-col gap-1", own && "self-end")}>
      <span
        className={cn(
          "text-muted-foreground text-xs font-semibold",
          own && "self-end",
        )}
      >
        <bdi>
          {(own || from === "forge" ? author : null) ?? CHAT.writers[from]}
        </bdi>
        {comment && ` · ${CHAT.comment}`}
        {state === "failed" && ` · ${CHAT.notAnswered}`}
      </span>
      {/* Anybody may have written it: plain text only. */}
      <p
        className={cn(
          "rounded-xl px-3 py-2 text-[15px] wrap-anywhere whitespace-pre-wrap",
          own ? "bg-accent" : "bg-muted",
        )}
      >
        {text}
      </p>
    </li>
  )
}

/**
 * The chat about an issue or a pull request: beside its card, and over the
 * whole screen on a phone. It starts with the open question. Where its card left
 * the page it stands alone.
 */
export function ChatPanel({
  card,
  talk: { about, owner },
  alone,
  onClose,
}: {
  card: CardView
  talk: Talk
  alone: boolean
  onClose: () => void
}) {
  const id = useId()
  const router = useRouter()
  const [messages, setMessages] = useState<Message[] | null>(null)
  const [text, setText] = useState("")
  /** Sent, and not answered so far. */
  const [sending, setSending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [button, setButton] = useState<Pressed>(null)
  const end = useRef<HTMLLIElement>(null)

  const target = JSON.stringify(about)
  const read = useCallback(async () => {
    const state = await getChatAction(JSON.parse(target))
    if (state.status === "ok") setMessages(state.messages)
    else if (state.status === "error") setError(state.error)
  }, [target])

  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") void read()
    }
    look()
    const timer = setInterval(look, EVERY_MS)
    return () => clearInterval(timer)
  }, [read])

  const shown = messages?.length ?? 0
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" })
  }, [shown, sending])

  const send = async () => {
    const words = text.trim()
    if (!words || sending) return
    setSending(words)
    setText("")
    setError(null)
    setButton(null)
    const state = await chatAction({ ...about, text: words })
    if (state.status === "error") {
      // Not stored: they have it back.
      setText(words)
      setError(state.error)
    } else if (state.status === "ok") {
      setButton(state.button)
    }
    await read()
    setSending(null)
    router.refresh()
  }

  // The card's own button, with its confirmation.
  const offered = button
    ? pressables(card).find(({ label }) => label === button.label)
    : undefined
  const waits = messages?.findLast(({ from }) => from === "person")

  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn(
        "bg-card border-border max-lg:fixed max-lg:inset-0 max-lg:z-50 flex min-h-0 flex-col",
        alone
          ? "lg:max-h-[80dvh] lg:w-[27.5rem] lg:rounded-t-xl lg:border lg:border-b-0 lg:shadow-lg"
          : "lg:rounded-r-xl lg:border-l",
      )}
    >
      <header className="border-border flex items-center justify-between gap-3 border-b px-4 py-2">
        <h2 id={`${id}-title`} className="min-w-0 text-base wrap-anywhere">
          {alone ? (
            <Link
              href={card.href}
              className="text-primary inline-flex min-h-11 items-center hover:underline"
            >
              {CHAT.title(owner, card.name)}
            </Link>
          ) : (
            CHAT.title(owner, card.name)
          )}
        </h2>
        <Button
          variant="plain"
          className="text-primary min-h-11 flex-none font-semibold"
          onClick={onClose}
        >
          {BUTTON.closeChat}
        </Button>
      </header>
      <ol
        aria-live="polite"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 lg:max-h-[32rem]"
      >
        {card.question && (
          <li className="flex max-w-[90%] flex-col gap-1">
            <span className="text-muted-foreground text-xs font-semibold">
              {CHAT.writers[owner]}
            </span>
            <p className="bg-muted rounded-xl px-3 py-2 text-[15px] wrap-anywhere">
              {card.question}
            </p>
          </li>
        )}
        {!card.question && shown === 0 && !sending && (
          <li className="text-muted-foreground text-sm">{CHAT.empty(owner)}</li>
        )}
        {messages?.map((message) => (
          <Said key={message.id} message={message} />
        ))}
        {sending && waits?.text !== sending && (
          <li className="flex max-w-[90%] flex-col self-end">
            <p className="bg-accent rounded-xl px-3 py-2 text-[15px] wrap-anywhere whitespace-pre-wrap">
              {sending}
            </p>
          </li>
        )}
        {(sending || waits?.state === "waiting") && (
          <li className="text-muted-foreground text-sm">
            {CHAT.thinking(owner)}
          </li>
        )}
        {offered && (
          <li>
            <CardButtons
              answers={[{ kind: "answer", ...offered } satisfies CardButton]}
              actions={[]}
            />
          </li>
        )}
        <li ref={end} aria-hidden />
      </ol>
      <form
        className="border-border flex items-end gap-2 border-t p-4"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <FormError error={error} />
          <Textarea
            aria-label={CHAT.write(owner)}
            placeholder={CHAT.write(owner)}
            autoFocus
            rows={2}
            maxLength={4000}
            className="h-auto"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          className="min-h-11 font-semibold"
          disabled={Boolean(sending) || !text.trim()}
        >
          {BUTTON.send}
        </Button>
      </form>
    </section>
  )
}
