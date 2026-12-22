"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { SegmentedControl } from "@kaperkunde/ui/segmented-control"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { addNoteAction, replyToWatchersAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

/** Screen 08b: a note for the team, or a reply to the watchers. */
export function Composer({ number }: { number: number }) {
  const [mode, setMode] = useState<"note" | "reply">("note")
  const [text, setText] = useState("")
  const { pending, error, run } = useRun()
  const note = mode === "note"

  return (
    <form
      className="border-border bg-card rounded-card flex flex-col gap-2 border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        const input = { number, text }
        run<object>(
          () => (note ? addNoteAction(input) : replyToWatchersAction(input)),
          () => setText(""),
        )
      }}
    >
      <SegmentedControl
        legend={UI.activity}
        value={mode}
        onValueChange={setMode}
        className="[&_label]:min-h-11 md:[&_label]:min-h-8"
        options={[
          { value: "note", label: UI.noteSwitch },
          { value: "reply", label: UI.replySwitch },
        ]}
      />
      <Textarea
        aria-label={note ? UI.writeNote : UI.writeReply}
        placeholder={note ? UI.writeNote : UI.writeReply}
        required
        rows={3}
        maxLength={4000}
        className="h-auto"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <p className="text-muted-foreground text-xs">
        {note ? UI.teamOnly : UI.sentNow}
      </p>
      <FormError error={error} />
      <Button type="submit" className={`${TARGET} self-end`} disabled={pending}>
        {note ? UI.addNote : UI.sendReply}
      </Button>
    </form>
  )
}
