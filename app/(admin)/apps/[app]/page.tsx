import { ButtonLink } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { notFound } from "next/navigation"

import { ApiKeys } from "@/components/admin/api-keys"
import { AppSettingsForm } from "@/components/admin/app-settings-form"
import { WebhookSecret } from "@/components/admin/webhook-secret"
import { RelativeTime } from "@/components/shared/relative-time"
import { getApp, listApiKeys } from "@/lib/core/actions/apps"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { appStrings, webhookStrings } from "@/lib/strings/admin"

export default async function AppSettingsPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const { app: slug } = await params
  const [found, keys] = await Promise.all([
    runQuery(getApp, { app: slug }),
    runQuery(listApiKeys, { app: slug }),
  ])
  if (!found.ok || !keys.ok) notFound()
  const { app } = found

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <ButtonLink
        href={paths.issues()}
        variant="outline"
        size="lg"
        className="self-start"
      >
        {appStrings.viewIssues}
      </ButtonLink>
      <AppSettingsForm key={app.id} app={app} />
      <Card>
        <CardContent className="flex flex-col gap-3">
          <WebhookSecret
            app={app.slug}
            masked={app.webhookSecret}
            canTest={Boolean(app.webhookUrl)}
          />
          {app.lastDelivery && (
            <p className="text-muted-foreground text-xs">
              {webhookStrings.last}{" "}
              {app.lastDelivery.ok
                ? webhookStrings.ok(app.lastDelivery.status)
                : app.lastDelivery.error}{" "}
              · <RelativeTime date={app.lastDelivery.deliveredAt} />
            </p>
          )}
        </CardContent>
      </Card>
      <ApiKeys app={app.slug} keys={keys.keys} />
    </div>
  )
}
