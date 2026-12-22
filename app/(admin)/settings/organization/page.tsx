import { ButtonLink } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"

import { OrganizationSettingsForm } from "@/components/admin/organization-forms"
import { SetupHint } from "@/components/admin/setup-hint"
import { PageHeader } from "@/components/shared/page-header"
import { paths, siteUrl } from "@/lib/core/urls"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { orgStrings } from "@/lib/strings/admin"

export default async function OrganizationPage() {
  const org = await currentOrg(await requireAdmin())
  return (
    <>
      <PageHeader
        title={orgStrings.title}
        description={orgStrings.lead}
        actions={
          <ButtonLink
            href={`${paths.welcome()}?new=1`}
            variant="outline"
            size="lg"
          >
            {orgStrings.another}
          </ButtonLink>
        }
      />
      {org ? (
        <Card className="max-w-xl">
          <CardContent>
            <OrganizationSettingsForm
              site={siteUrl()}
              key={org.id}
              name={org.name}
              slug={org.slug}
            />
          </CardContent>
        </Card>
      ) : (
        <SetupHint step={1} title={orgStrings.none} />
      )}
    </>
  )
}
