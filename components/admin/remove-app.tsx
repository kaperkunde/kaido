"use client"

import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"

import { removeAppAction, restoreAppAction } from "@/lib/actions/apps"
import { paths } from "@/lib/core/urls"
import { removalStrings as t } from "@/lib/strings/admin"

import { useAction } from "./use-action"

type RemovableApp = {
  slug: string
  name: string
  /** What removing it comes to. */
  removal: "delete" | "archive"
}

export function RemoveApp({ app }: { app: RemovableApp }) {
  const { run, pending, error } = useAction(removeAppAction)
  const router = useRouter()
  return (
    <Card>
      <CardContent className="flex flex-col items-start gap-3">
        <h2>{t.title}</h2>
        <p className="text-muted-foreground">{t.text[app.removal]}</p>
        <Button
          type="button"
          size="lg"
          variant="destructive-soft"
          className="min-h-11"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(t.confirm[app.removal](app.name))) return
            run({ app: app.slug }, () => router.replace(paths.apps()))
          }}
        >
          {t.button[app.removal]}
        </Button>
        <FormError error={error?.error} />
      </CardContent>
    </Card>
  )
}

/** All there is to an archived app: its issues, and the way back. */
export function ArchivedApp({ app }: { app: RemovableApp }) {
  const { run, pending, error } = useAction(restoreAppAction)
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col items-start gap-3">
          <h2>{t.archived}</h2>
          <p className="text-muted-foreground">{t.archivedText}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="lg"
              className="min-h-11"
              disabled={pending}
              onClick={() => run({ app: app.slug })}
            >
              {t.restore}
            </Button>
            <ButtonLink
              href={`${paths.issues()}?app=${encodeURIComponent(app.slug)}&status=all`}
              variant="outline"
              size="lg"
              className="min-h-11"
            >
              {t.viewIssues}
            </ButtonLink>
          </div>
          <FormError error={error?.error} />
        </CardContent>
      </Card>
      {/* Its issues were moved to another app since. */}
      {app.removal === "delete" && <RemoveApp app={app} />}
    </div>
  )
}
