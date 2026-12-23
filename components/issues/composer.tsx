"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { SegmentedControl } from "@kaperkunde/ui/segmented-control"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import {
  addNoteAction,
  commentToFixerAction,
  replyToWatchersAction,
} from "@/lib/actions/review"
import { COMMENTS } from "@/lib/strings/fix"
import { UI } from "@/lib/strings/review"

const MODES = {
  note: {
    send: addNoteAction,
    write: UI.writeNote,
    hint: UI.teamOnly,
    button: UI.addNote,
  },
  reply: {
    send: replyToWatchersAction,
    write: UI.writeReply,
    hint: UI.sentNow,
    button: UI.sendReply,
  },
  fixer: {
    send: commentToFixerAction,
    write: COMMENTS.write,
    hint: COMMENTS.hint,
    button: COMMENTS.add,
  },
}

/**
 * Screen 08b: a note for the team, a reply to the watchers, or a comment for
 * the fixer.
 */
export function Composer({ number }: { number: number }) {
  const [mode, setMode] = useState<keyof typeof MODES>("note")
  const [text, setText] = useState("")
  const { pending, error, run } = useRun()
  const { send, write, hint, button } = MODES[mode]

  return (
    <form
      className="border-border bg-card rounded-card flex flex-col gap-2 border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        const input = { number, text }
        run<object>(
          () => send(input),
          () => setText(""),
        )
      }}
    >
      <SegmentedControl
        legend={UI.activity}
        value={mode}
        onValueChange={setMode}
        className="flex-wrap [&_label]:min-h-11 md:[&_label]:min-h-8"
        options={[
          { value: "note", label: UI.noteSwitch },
          { value: "reply", label: UI.replySwitch },
          { value: "fixer", label: COMMENTS.switch },
        ]}
      />
      <Textarea
        aria-label={write}
        placeholder={write}
        required
        rows={3}
        maxLength={4000}
        className="h-auto"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <p className="text-muted-foreground text-xs">{hint}</p>
      <FormError error={error} />
      <Button type="submit" className={`${TARGET} self-end`} disabled={pending}>
        {button}
      </Button>
    </form>
  )
}
