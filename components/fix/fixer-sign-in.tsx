"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"

import {
  finishFixerLoginAction,
  startFixerLoginAction,
} from "@/lib/actions/fix"
import { FIXER } from "@/lib/strings/fix"

import { ExternalLink } from "./safe-link"

/** Open the link, sign in, paste the code. The code is kept nowhere. */
export function FixerSignIn({
  provider,
  signedIn,
  loginUrl,
}: {
  provider: string
  signedIn: boolean
  /** A sign-in already waiting for its code. */
  loginUrl: string | null
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [url, setUrl] = useState(loginUrl)
  const [code, setCode] = useState("")
  const [error, setError] = useState<string>()

  const start = () =>
    startTransition(async () => {
      const result = await startFixerLoginAction({ provider })
      if (result.status === "ok") {
        setUrl(result.url)
        setError(undefined)
      } else if (result.status === "error") {
        setError(result.error)
      }
    })

  const finish = (event: React.FormEvent) => {
    event.preventDefault()
    startTransition(async () => {
      const result = await finishFixerLoginAction({ provider, code })
      setCode("")
      if (result.status === "ok") {
        setUrl(null)
        setError(undefined)
        router.refresh()
      } else if (result.status === "error") {
        setError(result.error)
      }
    })
  }

  return (
    <div className="flex flex-col gap-3">
      {url ? (
        <form onSubmit={finish} className="flex flex-col gap-3">
          <ExternalLink href={url}>{FIXER.open}</ExternalLink>
          <Field
            label={FIXER.code}
            htmlFor={`code-${provider}`}
            hint={FIXER.paste}
          >
            <Input
              id={`code-${provider}`}
              className="min-h-11 font-mono"
              autoComplete="off"
              spellCheck={false}
              required
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <Button
            type="submit"
            size="lg"
            className="min-h-11 md:self-start"
            disabled={pending}
          >
            {pending ? FIXER.finishing : FIXER.finish}
          </Button>
        </form>
      ) : null}
      <Button
        size="lg"
        variant={signedIn || url ? "outline" : "default"}
        className="min-h-11 md:self-start"
        disabled={pending}
        onClick={start}
      >
        {pending && !url
          ? FIXER.starting
          : signedIn
            ? FIXER.signInAgain
            : FIXER.signIn}
      </Button>
      <FormError error={error} />
    </div>
  )
}
