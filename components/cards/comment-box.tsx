"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { SegmentedControl } from "@kaperkunde/ui/segmented-control"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { useRun } from "@/components/review/use-run"
import { addCommentAction } from "@/lib/actions/chat"
import { addNoteAction, replyToWatchersAction } from "@/lib/actions/review"
import type { CardView, Talk } from "@/lib/core/cards/types"
import { BUTTON, COMMENT_BOX } from "@/lib/strings/cards"

const TALL = "h-auto min-h-11 px-4 py-2 text-[15px] font-semibold"

/** Who sees it: `comment` also goes to the copy on the forge, if there is one. */
export type Reader = "comment" | "note" | "watchers"

export function readersOf(of: CardView["of"], copy: Talk["copy"]) {
  if (of === "pull") return []
  const { readers } = COMMENT_BOX
  return [
    { value: "comment" as const, label: copy ? copy.forge : readers.team },
    // Without a copy, a comment is for the team anyway.
    ...(copy ? [{ value: "note" as const, label: readers.team }] : []),
    { value: "watchers" as const, label: readers.watchers },
  ]
}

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
  const [reader, setReader] = useState<Reader>("comment")
  const { pending, error, run } = useRun()
  const readers = readersOf(of, copy)

  const finish = (words: string) => {
    onDone(words)
    router.refresh()
  }

  const add = (send: boolean, repeats?: "post" | "keep") => {
    if (reader !== "comment" && "number" in about && !("repoId" in about)) {
      const input = { number: about.number, text }
      return reader === "note"
        ? run(
            () => addNoteAction(input),
            () => finish(COMMENT_BOX.saved),
          )
        : run(
            () => replyToWatchersAction(input),
            ({ sentTo }) => finish(COMMENT_BOX.sentTo(sentTo)),
          )
    }
    return run(
      async () => {
        const state = await addCommentAction({ ...about, text, send, repeats })
        const isAsked = state.status === "error" && state.field === "repeats"
        setAsks(isAsked ? { send } : null)
        return state
      },
      ({ kept, posted, notSent }) => {
        finish(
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
      },
    )
  }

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
      {readers.length > 0 && (
        <SegmentedControl
          legend={COMMENT_BOX.who}
          options={readers}
          value={reader}
          onValueChange={(value) => {
            setReader(value)
            setAsks(null)
          }}
          className="self-start [&_label]:min-h-11 md:[&_label]:min-h-0"
        />
      )}
      <p id={`${id}-who`} className="text-muted-foreground text-sm">
        {reader === "note"
          ? COMMENT_BOX.note
          : reader === "watchers"
            ? COMMENT_BOX.toWatchers
            : `${of === "issue" ? COMMENT_BOX.everyone : COMMENT_BOX.everyonePull} ${
                copy
                  ? COMMENT_BOX.posted(copy.forge, copy.public)
                  : COMMENT_BOX.onlyHere
              }`}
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
            {reader === "watchers" ? BUTTON.reply : BUTTON.comment}
          </Button>
        )}
        {sends && !asks && reader === "comment" && (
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
