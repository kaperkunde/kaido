import { LinkTabs } from "@/components/shared/link-tabs"
import { paths } from "@/lib/core/urls"
import { OUTAGES } from "@/lib/strings/outages"
import { trustCopy } from "@/lib/strings/trust"

export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      <LinkTabs
        label="Settings"
        tabs={[
          { href: paths.settings("organization"), label: "Organization" },
          { href: paths.settings("branding"), label: "Branding" },
          { href: paths.settings("fixer"), label: "Fixer" },
          { href: paths.settings("admins"), label: "Admins" },
          { href: paths.settings("trusted"), label: trustCopy.tab },
          { href: paths.settings("outages"), label: OUTAGES.tab },
        ]}
      />
      {children}
    </>
  )
}
