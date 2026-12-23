"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { addPlusOne, followIssue } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

export function StatusForms({
  org,
  app,
  number,
  linkKey,
  open,
}: {
  org: string
  app: string
  number: number
  /** Of the page's private link: the forms work only with it. */
  linkKey: string
  /** A closed issue takes no more +1s. */
  open: boolean
}) {
  const [followed, follow] = useActionState(followIssue, IDLE)
  const [counted, plus] = useActionState(addPlusOne, IDLE)
  const hidden = (
    <>
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="app" value={app} />
      <input type="hidden" name="number" value={number} />
      <input type="hidden" name="key" value={linkKey} />
    </>
  )
  return (
    <>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{t.updatesTitle}</h2>
          <p className="text-muted-foreground">{t.updatesIntro}</p>
          <form action={follow} className="flex flex-col gap-2">
            {hidden}
            <Field label="Email" htmlFor="email">
              <Input
                id="email"
                name="email"
                type="email"
                required
                autoComplete="email"
                className="min-h-11"
                placeholder={t.emailPlaceholder}
              />
            </Field>
            <FormNote
              message={followed.status === "ok" ? t.followSent : null}
            />
            <FormError
              error={followed.status === "error" ? followed.error : null}
            />
            <SubmitButton size="lg" className="min-h-11">
              {t.follow}
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
      {open && (
        <form action={plus} className="flex flex-col gap-2">
          {hidden}
          {counted.status === "ok" ? (
            <FormNote message={t.plusDone} />
          ) : (
            <>
              <p className="text-center">{t.plusTitle}</p>
              <SubmitButton variant="outline" size="lg" className="min-h-11">
                {t.plusButton}
              </SubmitButton>
            </>
          )}
          <FormError
            error={counted.status === "error" ? counted.error : null}
          />
        </form>
      )}
    </>
  )
}
