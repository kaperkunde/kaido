import { NoOrganization } from "@/components/issues/parts"
import { PageHeader } from "@/components/shared/page-header"
import { NewRequestForm } from "@/components/trust/new-request-form"
import { getRules } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { UI } from "@/lib/strings/review"
import { requestCopy } from "@/lib/strings/trust"

export default async function NewRequestPage() {
  const rules = await runQuery(getRules, {})
  return (
    <>
      <PageHeader
        back={{ href: paths.issues(), label: UI.issues }}
        title={requestCopy.title}
        description={requestCopy.lead}
      />
      {rules.ok ? (
        <NewRequestForm
          apps={rules.apps.map(({ slug, name }) => ({ slug, name }))}
        />
      ) : (
        <NoOrganization />
      )}
    </>
  )
}
