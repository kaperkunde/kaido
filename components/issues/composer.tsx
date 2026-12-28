"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { useId, useState } from "react"

import { RunButton } from "@/components/review/run-button"
import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import {
  addNoteAction,
  commentToFixerAction,
  replyToWatchersAction,
} from "@/lib/actions/review"
import { COMMENTS } from "@/lib/strings/fix"
import { UI } from "@/lib/strings/review"

export const MODES = {
  comment: {
    send: commentToFixerAction,
    title: COMMENTS.title,
    write: COMMENTS.write,
    hint: COMMENTS.hint,
    button: COMMENTS.add,
  },
  note: {
    send: addNoteAction,
    title: UI.noteSwitch,
    write: UI.writeNote,
    hint: UI.teamOnly,
    button: UI.addNote,
  },
  reply: {
    send: replyToWatchersAction,
    title: UI.replySwitch,
    write: UI.writeReply,
    hint: UI.sentNow,
    button: UI.sendReply,
  },
}

const ANSWERS = { now: COMMENTS.answers, later: COMMENTS.answersLater }

export type Mode = keyof typeof MODES
export const DEFAULT_MODE: Mode = "comment"

/**
 * Screen 08b: a comment the AI issue reviewer and the fixer read, or else a
 * note for the team or a reply to the watchers.
 */
export function Composer({
  number,
  waiting = false,
  answers,
  reviewable = false,
}: {
  number: number
  /** A decision waits for this person. */
  waiting?: boolean
  /**
   * The fixer waits for this person: a comment is the answer. Later: once
   * fixing is on again where it asked.
   */
  answers?: "now" | "later"
  /** The AI issue reviewer can be asked to look again. */
  reviewable?: boolean
}) {
  const id = useId()
  const [mode, setMode] = useState<Mode>(DEFAULT_MODE)
  const [text, setText] = useState("")
  const [added, setAdded] = useState(false)
  const { pending, error, run } = useRun()
  const { send, title, write, hint, button } = MODES[mode]

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="border-border bg-card rounded-card flex flex-col gap-2 border p-4"
    >
      <h2 id={`${id}-title`}>{title}</h2>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const input = { number, text }
          run<object>(
            () => send(input),
            () => {
              setText("")
              // A reply goes to the watchers: the reviewer does not read it.
              setAdded(mode !== "reply")
            },
          )
        }}
      >
        <Textarea
          aria-label={write}
          aria-describedby={`${id}-hint`}
          placeholder={write}
          required
          rows={3}
          maxLength={4000}
          className="h-auto"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
          {waiting &&
            mode === "comment" &&
            ` ${answers ? ANSWERS[answers] : COMMENTS.waiting}`}
        </p>
        <FormError error={error} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={COMMENTS.other}
            className="flex flex-wrap gap-1"
          >
            {(["note", "reply"] as const).map((other) => (
              <Button
                key={other}
                type="button"
                variant={mode === other ? "secondary" : "plain"}
                size="sm"
                className={TARGET}
                aria-pressed={mode === other}
                onClick={() => setMode(mode === other ? DEFAULT_MODE : other)}
              >
                {MODES[other].title}
              </Button>
            ))}
          </div>
          <Button
            type="submit"
            className={`${TARGET} ml-auto`}
            disabled={pending}
          >
            {button}
          </Button>
        </div>
      </form>
      {added && reviewable && (
        <div className="self-end">
          <RunButton
            number={number}
            label={COMMENTS.reviewAgain}
            variant="outline"
          />
        </div>
      )}
    </section>
  )
}
