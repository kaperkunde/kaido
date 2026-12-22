import { Card, CardContent } from "@kaperkunde/ui/card"

import { CreateAppForm } from "@/components/admin/create-app-form"
import { SetupHint } from "@/components/admin/setup-hint"
import { PageHeader } from "@/components/shared/page-header"
import { paths, siteUrl } from "@/lib/core/urls"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { appStrings, orgStrings } from "@/lib/strings/admin"

export default async function NewAppPage() {
  const org = await currentOrg(await requireAdmin())
  return (
    <>
      <PageHeader
        title={appStrings.add}
        back={{ href: paths.apps(), label: appStrings.title }}
      />
      {org ? (
        <Card className="max-w-xl">
          <CardContent>
            <CreateAppForm next="app" orgUrl={`${siteUrl()}/${org.slug}`} />
          </CardContent>
        </Card>
      ) : (
        <SetupHint step={1} title={orgStrings.none} />
      )}
    </>
  )
}
