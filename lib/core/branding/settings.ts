import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { MIN_CONTRAST, visibleOnWhite } from "@/lib/core/branding/contrast"
import { logoType, MAX_LOGO_BYTES } from "@/lib/core/branding/logo"
import { getBranding, type Branding } from "@/lib/core/branding/read"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import { brandingStrings as t } from "@/lib/strings/branding"

/** The install's look, as the settings page and the MCP tools change it. */

export type BrandingView = Branding & {
  /** "links": the two URLs below; "kaperkunde": the built-in legal pages. */
  legal: "links" | "kaperkunde"
}

export type BrandingChange = Partial<
  Record<
    | "name"
    | "primaryColor"
    | "footerLabel"
    | "footerUrl"
    | "termsUrl"
    | "privacyUrl",
    string
  >
>

export async function viewBranding(db: Db): Promise<BrandingView> {
  return { ...(await getBranding(db)), legal: env().KAIDO_LEGAL }
}

/** An http(s) address, "https://" assumed; null when empty, false when bad. */
export function webUrl(value: string): string | null | false {
  const trimmed = value.trim()
  if (!trimmed) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== "https:" && url.protocol !== "http:") return false
    return url.hostname.includes(".") ? url.href : false
  } catch {
    return false
  }
}

async function save(db: Db, data: Record<string, unknown>) {
  await db.installSettings.upsert({
    where: { id: "install" },
    create: { id: "install", ...data },
    update: data,
  })
}

/** Only what is given changes; an empty string clears it. */
export async function updateBranding(
  db: Db,
  change: BrandingChange,
): Promise<Result<BrandingView>> {
  const data: Record<string, string | null> = {}
  if (change.name !== undefined) data.brandingName = change.name.trim() || null
  if (change.footerLabel !== undefined) {
    data.footerLabel = change.footerLabel.trim() || null
  }
  if (change.primaryColor !== undefined) {
    const color = change.primaryColor.trim().toLowerCase()
    if (color && !/^#[0-9a-f]{6}$/.test(color)) {
      return fail("INVALID", t.badColor, { field: "primaryColor" })
    }
    if (color && !visibleOnWhite(color)) {
      return fail("INVALID", t.lowContrast(MIN_CONTRAST), {
        field: "primaryColor",
      })
    }
    data.primaryColor = color || null
  }
  for (const field of ["footerUrl", "termsUrl", "privacyUrl"] as const) {
    const value = change[field]
    if (value === undefined) continue
    const url = webUrl(value)
    if (url === false) return fail("INVALID", t.badUrl, { field })
    data[field] = url
  }
  await save(db, data)
  return ok(await viewBranding(db))
}

export async function uploadLogo(
  db: Db,
  base64: string,
): Promise<Result<BrandingView>> {
  // A data: URL's prefix is dropped; the type is read from the bytes.
  const bytes = Buffer.from(base64.replace(/^data:[^,]*,/, ""), "base64")
  if (bytes.length === 0) return fail("INVALID", t.noFile, { field: "data" })
  if (bytes.length > MAX_LOGO_BYTES) {
    return fail("INVALID", t.tooLarge, { field: "data" })
  }
  const type = logoType(bytes)
  if (!type) return fail("INVALID", t.badType, { field: "data" })
  await save(db, { logo: new Uint8Array(bytes), logoType: type })
  return ok(await viewBranding(db))
}

export async function removeLogo(db: Db): Promise<Result<BrandingView>> {
  await save(db, { logo: null, logoType: null })
  return ok(await viewBranding(db))
}

/** Name, logo, colour and footer link; the legal links stay. */
export async function resetBranding(db: Db): Promise<Result<BrandingView>> {
  await save(db, {
    brandingName: null,
    logo: null,
    logoType: null,
    primaryColor: null,
    footerLabel: null,
    footerUrl: null,
  })
  return ok(await viewBranding(db))
}
