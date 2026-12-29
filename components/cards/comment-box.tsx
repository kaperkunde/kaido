"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { useRun } from "@/components/review/use-run"
import { addCommentAction } from "@/lib/actions/chat"
import type { CardView, Talk } from "@/lib/core/cards/types"
import { BUTTON, COMMENT_BOX } from "@/lib/strings/cards"

const TALL = "h-auto min-h-11 px-4 py-2 text-[15px] font-semibold"

/** Under the buttons. A comment alone starts nothing. */
export function CommentBox({
  of,
  talk: { owner, about, copy, sends },
  onDone,
  onCancel,
}: {
  of: CardView["of"]
  talk: Talk
  /** What became of it. */
  onDone: (words: string) => void
  onCancel: () => void
}) {
  const id = useId()
  const router = useRouter()
  const [text, setText] = useState("")
  /** It repeats a private report: post it? With what was pressed before. */
  const [asks, setAsks] = useState<{ send: boolean } | null>(null)
  const { pending, error, run } = useRun()

  const add = (send: boolean, repeats?: "post" | "keep") =>
    run(
      async () => {
        const state = await addCommentAction({ ...about, text, send, repeats })
        const isAsked = state.status === "error" && state.field === "repeats"
        setAsks(isAsked ? { send } : null)
        return state
      },
      ({ kept, posted, notSent }) => {
        onDone(
          [
            send && !notSent ? COMMENT_BOX.sent(owner) : COMMENT_BOX.saved,
            notSent,
            kept,
            posted === "waits" && copy ? COMMENT_BOX.waits(copy.forge) : null,
            posted === "failed" && copy ? COMMENT_BOX.failed(copy.forge) : null,
          ]
            .filter(Boolean)
            .join(" "),
        )
        router.refresh()
      },
    )

  return (
    <form
      className="border-border flex flex-col gap-2 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault()
        add(false)
      }}
    >
      <label htmlFor={id} className="text-sm font-semibold">
        {COMMENT_BOX.label}
      </label>
      <Textarea
        id={id}
        aria-describedby={`${id}-who`}
        autoFocus
        required
        rows={3}
        maxLength={4000}
        className="h-auto"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setAsks(null)
        }}
      />
      <p id={`${id}-who`} className="text-muted-foreground text-sm">
        {of === "issue" ? COMMENT_BOX.everyone : COMMENT_BOX.everyonePull}{" "}
        {copy
          ? COMMENT_BOX.posted(copy.forge, copy.public)
          : COMMENT_BOX.onlyHere}
      </p>
      <FormError error={error} />
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {asks ? (
          <>
            <Button
              className={TALL}
              disabled={pending}
              onClick={() => add(asks.send, "post")}
            >
              {BUTTON.postIt}
            </Button>
            <Button
              variant="outline"
              className={TALL}
              disabled={pending}
              onClick={() => add(asks.send, "keep")}
            >
              {BUTTON.keepIt}
            </Button>
          </>
        ) : (
          <Button type="submit" className={TALL} disabled={pending}>
            {BUTTON.comment}
          </Button>
        )}
        {sends && !asks && (
          <Button
            variant="outline"
            className={TALL}
            disabled={pending || !text.trim()}
            onClick={() => add(true)}
          >
            {BUTTON.commentAndSend(owner)}
          </Button>
        )}
        <Button variant="outline" className={TALL} onClick={onCancel}>
          {BUTTON.cancel}
        </Button>
      </div>
    </form>
  )
}
