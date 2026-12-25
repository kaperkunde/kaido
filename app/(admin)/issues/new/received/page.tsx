import { NoOrganization } from "@/components/issues/parts"
import { PageHeader } from "@/components/shared/page-header"
import { ReceivedReportForm } from "@/components/trust/new-request-form"
import { getRules } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { receivedCopy, requestCopy } from "@/lib/strings/trust"

export default async function ReceivedReportPage() {
  const rules = await runQuery(getRules, {})
  return (
    <>
      <PageHeader
        back={{ href: paths.newIssue(), label: requestCopy.title }}
        title={receivedCopy.title}
        description={receivedCopy.lead}
      />
      {rules.ok ? (
        <ReceivedReportForm
          apps={rules.apps.map(({ slug, name }) => ({ slug, name }))}
        />
      ) : (
        <NoOrganization />
      )}
    </>
  )
}
