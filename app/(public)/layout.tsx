import type { Metadata } from "next"

import { AdminLink } from "@/components/public/admin-link"
import { BrandHeader } from "@/components/shared/brand-header"
import { Branded } from "@/components/shared/branded"
import { PoweredBy } from "@/components/shared/powered-by"
import { getBranding } from "@/lib/core/branding/read"
import { getDb } from "@/lib/db"

export const dynamic = "force-dynamic"

export async function generateMetadata(): Promise<Metadata> {
  const branding = await getBranding(getDb())
  return { title: branding.name }
}

export default async function PublicLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const branding = await getBranding(getDb())
  return (
    <Branded
      branding={branding}
      className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-4 px-4 pt-6"
    >
      <BrandHeader branding={branding} />
      <main className="flex flex-1 flex-col gap-4">{children}</main>
      <PoweredBy branding={branding}>
        <AdminLink />
      </PoweredBy>
    </Branded>
  )
}
