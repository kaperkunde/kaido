import type { Db } from "@/lib/db"
import { paths } from "@/lib/core/urls"

/** How the install presents itself on public pages, sign-in and mail. */
export type Branding = {
  name: string
  /** Relative to the site, or null without a logo. */
  logoUrl: string | null
  primaryColor: string
  footerLabel: string | null
  footerUrl: string | null
  termsUrl: string | null
  privacyUrl: string | null
}

export const DEFAULT_BRAND_NAME = "Support"
export const DEFAULT_PRIMARY_COLOR = "#2a56c6"

export function isHexColor(value: string | null | undefined): value is string {
  return /^#[0-9a-f]{6}$/i.test(value ?? "")
}

export async function getBranding(db: Db): Promise<Branding> {
  const row = await db.installSettings.findUnique({
    where: { id: "install" },
    omit: { logo: true },
  })
  return {
    name: row?.brandingName?.trim() || DEFAULT_BRAND_NAME,
    logoUrl: row?.logoType
      ? `${paths.logo()}?v=${row.updatedAt.getTime()}`
      : null,
    primaryColor: isHexColor(row?.primaryColor)
      ? row.primaryColor
      : DEFAULT_PRIMARY_COLOR,
    footerLabel: row?.footerLabel ?? null,
    footerUrl: row?.footerUrl ?? null,
    termsUrl: row?.termsUrl ?? null,
    privacyUrl: row?.privacyUrl ?? null,
  }
}
