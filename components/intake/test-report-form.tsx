"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState, type ReactNode } from "react"

import { sendTestReportAction } from "@/lib/actions/intake"
import { testReport as words } from "@/lib/strings/intake"

function Step({
  done,
  label,
  children,
}: {
  done: boolean
  label: string
  children: ReactNode
}) {
  return (
    <li className="flex gap-3">
      <span
        aria-hidden
        className={done ? "text-success" : "text-muted-foreground"}
      >
        {done ? "✓" : "○"}
      </span>
      <div className="min-w-0">
        <p className="font-semibold">{label}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </li>
  )
}

export function TestReportForm({
  appId,
  review,
  runNow,
}: {
  appId: string
  review: string
  runNow: ReactNode
}) {
  const [state, action] = useActionState(sendTestReportAction, IDLE)
  const typed = state.status === "error" ? state.values : undefined

  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-4 border p-4">
      <div>
        <h2>{words.title}</h2>
        <p className="text-muted-foreground">{words.description}</p>
      </div>
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="app" value={appId} />
        <Field label={words.text} htmlFor="test-text">
          <Textarea
            id="test-text"
            name="text"
            rows={3}
            required
            defaultValue={typed?.text ?? words.sample}
          />
        </Field>
        <Field label={words.reporter} htmlFor="test-reporter">
          <Input
            id="test-reporter"
            name="reporter"
            defaultValue={typed?.reporter ?? "test-user-1"}
          />
        </Field>
        <FormError error={state.status === "error" ? state.error : null} />
        <SubmitButton
          size="lg"
          className="min-h-11"
          pendingText={words.sending}
        >
          {words.send}
        </SubmitButton>
      </form>
      {state.status === "ok" && (
        <div role="status" className="flex flex-col gap-2">
          <h2>{words.check}</h2>
          <ul className="flex flex-col gap-2">
            <Step done label={words.received}>
              {words.receivedDetail}
            </Step>
            <Step
              done={state.embedded}
              label={state.embedded ? words.embedded : words.notEmbedded}
            >
              {state.embedded
                ? words.outcome[state.outcome](state.issue)
                : `${words.notEmbeddedDetail} ${words.outcome[state.outcome](state.issue)}`}
            </Step>
            <Step done={false} label={words.review}>
              <p>{review}</p>
              <div className="mt-1">{runNow}</div>
            </Step>
            <Step done={state.webhook === "queued"} label={words.webhook}>
              {words.webhookState[state.webhook]}
            </Step>
          </ul>
        </div>
      )}
    </section>
  )
}
