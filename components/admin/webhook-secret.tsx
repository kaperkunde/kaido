"use client"

import { Button } from "@kaperkunde/ui/button"
import { CopyableValue } from "@kaperkunde/ui/copy-button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"

import {
  rotateWebhookSecretAction,
  sendTestWebhookAction,
} from "@/lib/actions/apps"
import { webhookStrings } from "@/lib/strings/admin"

import { ConfirmButton } from "./confirm-button"
import { useAction } from "./use-action"

/** A new secret, on screen until the page is left. */
function Secret({ value }: { value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-warning text-xs font-semibold">
        {webhookStrings.newSecret}
      </p>
      <CopyableValue value={value} className="break-all" />
    </div>
  )
}

export function CreateSecretButton({
  app,
  label,
}: {
  app: string
  label: string
}) {
  const { run, pending, error, state } = useAction(rotateWebhookSecretAction)
  return (
    <div className="flex flex-col gap-2">
      {state.status === "ok" ? (
        <Secret value={state.secret} />
      ) : (
        <Button
          type="button"
          size="lg"
          variant="outline"
          disabled={pending}
          className="self-start"
          onClick={() => run({ app })}
        >
          {label}
        </Button>
      )}
      <FormError error={error?.error} />
    </div>
  )
}

/** The masked secret with Rotate, and the test call. */
export function WebhookSecret({
  app,
  masked,
  canTest,
}: {
  app: string
  masked: string | null
  canTest: boolean
}) {
  const rotate = useAction(rotateWebhookSecretAction)
  const test = useAction(sendTestWebhookAction)
  const result = test.state.status === "ok" ? test.state : null
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-semibold">{webhookStrings.secret}</span>
        <code className="font-mono text-xs">{masked}</code>
        <ConfirmButton
          label={webhookStrings.rotate}
          disabled={rotate.pending}
          onConfirm={() => rotate.run({ app })}
        />
      </div>
      {rotate.state.status === "ok" && <Secret value={rotate.state.secret} />}
      <FormError error={rotate.error?.error} />
      <Button
        type="button"
        size="lg"
        variant="outline"
        className="self-start"
        disabled={test.pending || !canTest}
        onClick={() => test.run({ app })}
      >
        {test.pending ? webhookStrings.testing : webhookStrings.test}
      </Button>
      <FormNote
        message={
          result?.delivered ? webhookStrings.ok(result.httpStatus) : null
        }
      />
      <FormError error={result?.problem ?? test.error?.error} />
    </div>
  )
}
