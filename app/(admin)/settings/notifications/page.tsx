import { FormError } from "@kaperkunde/ui/form-status"

import { DailyForm, EventSwitches } from "@/components/admin/notifications"
import { PageHeader } from "@/components/shared/page-header"
import { getNotificationSettings } from "@/lib/core/actions/notifications"
import { runQuery } from "@/lib/server/action"
import { requireAdmin } from "@/lib/server/session"
import { NOTIFICATIONS } from "@/lib/strings/admin-mail"

export default async function NotificationsPage() {
  const me = await requireAdmin()
  const result = await runQuery(getNotificationSettings, {})
  return (
    <>
      <PageHeader
        title={NOTIFICATIONS.title}
        description={NOTIFICATIONS.lead(me.email)}
      />
      {result.ok ? (
        <>
          {result.lastFailed && (
            <p className="text-warning text-sm">{NOTIFICATIONS.failed}</p>
          )}
          <DailyForm daily={result.daily} />
          <EventSwitches
            on={result.events.flatMap(({ event, on }) => (on ? [event] : []))}
          />
        </>
      ) : (
        <FormError error={result.message} />
      )}
    </>
  )
}
