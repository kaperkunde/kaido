"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { ConfirmButton } from "@/components/admin/confirm-button"
import { useRun } from "@/components/review/use-run"
import { connectPcpAction, disconnectPcpAction } from "@/lib/actions/pcp"
import { paths } from "@/lib/core/urls"
import { PCP } from "@/lib/strings/pcp"

/** Asks for its address, and goes there to sign in. */
export function ConnectPcp({
  address,
  again,
}: {
  address: string
  again: boolean
}) {
  const id = useId()
  const [typed, setTyped] = useState(address)
  const { pending, error, run } = useRun()
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        run(
          () => connectPcpAction({ address: typed }),
          ({ url }) => window.location.assign(url),
        )
      }}
    >
      <Field label={PCP.address} htmlFor={id}>
        <Input
          id={id}
          className="min-h-11"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://pcp.example.com"
          required
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </Field>
      <p className="text-muted-foreground text-sm">{PCP.addressHint}</p>
      <FormError error={error} />
      <Button
        type="submit"
        size="lg"
        className="min-h-11 self-start"
        disabled={pending}
      >
        {again ? PCP.again : PCP.connect}
      </Button>
    </form>
  )
}

export function DisconnectPcp() {
  const router = useRouter()
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col items-start gap-2">
      <ConfirmButton
        label={PCP.disconnect}
        disabled={pending}
        onConfirm={() =>
          run(
            () => disconnectPcpAction({}),
            // This part of the page is gone by then: the page says it.
            ({ ended }) =>
              router.replace(
                `${paths.settings("pcp")}?pcp=${ended ? "disconnected" : "disconnectedHere"}`,
              ),
          )
        }
      />
      <FormError error={error} />
    </div>
  )
}
