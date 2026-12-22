import { FormError } from "@kaperkunde/ui/form-status"

import { NoOrganization } from "@/components/issues/parts"
import { PageHeader } from "@/components/shared/page-header"
import { TrustedRequesters } from "@/components/trust/trusted-requesters"
import { getRules } from "@/lib/core/actions/review"
import { listTrustedRequesters } from "@/lib/core/actions/trust"
import { runQuery } from "@/lib/server/action"
import { trustCopy } from "@/lib/strings/trust"

export default async function TrustedPage() {
  const [list, rules] = await Promise.all([
    runQuery(listTrustedRequesters, {}),
    runQuery(getRules, {}),
  ])
  return (
    <>
      <PageHeader title={trustCopy.title} description={trustCopy.lead} />
      <ul className="text-muted-foreground list-disc pl-5 text-sm">
        {trustCopy.rules.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
      {!rules.ok ? (
        <NoOrganization />
      ) : list.ok ? (
        <TrustedRequesters
          entries={list.entries}
          seen={list.seen}
          apps={rules.apps.map(({ slug, name }) => ({ slug, name }))}
        />
      ) : (
        <FormError error={list.message} />
      )}
    </>
  )
}
