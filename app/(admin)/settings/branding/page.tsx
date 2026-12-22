import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { getBrandingAction } from "@/lib/core/actions/branding"
import { siteUrl } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { brandingStrings as t } from "@/lib/strings/branding"

import { BrandingForm } from "./form"

export default async function BrandingPage() {
  const branding = await runQuery(getBrandingAction, {})
  return (
    <>
      <PageHeader
        title={t.title}
        description={t.description(new URL(siteUrl()).host)}
      />
      {branding.ok ? (
        // Remounted after a reset, so the fields show what is saved.
        <BrandingForm
          key={[
            branding.name,
            branding.primaryColor,
            branding.footerUrl,
            branding.footerLabel,
          ].join("|")}
          branding={branding}
        />
      ) : (
        <EmptyState title={branding.message} />
      )}
    </>
  )
}
