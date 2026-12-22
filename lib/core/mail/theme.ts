import type { EmailTheme } from "@kaperkunde/mail/template"

import { luminance } from "@/lib/core/branding/contrast"
import type { Branding } from "@/lib/core/branding/read"

/** The install's branding as a mail theme. */
export function mailTheme(
  branding: Branding,
  siteUrl: string,
  logoType: string | null = null,
): EmailTheme {
  const footer = [
    branding.footerUrl
      ? {
          label: branding.footerLabel || branding.footerUrl,
          url: branding.footerUrl,
        }
      : null,
    branding.termsUrl ? { label: "Terms", url: branding.termsUrl } : null,
    branding.privacyUrl ? { label: "Privacy", url: branding.privacyUrl } : null,
  ].filter((link) => link !== null)
  return {
    name: branding.name,
    siteUrl,
    // Mail clients do not draw SVG; a logo goes along only as a picture.
    ...(branding.logoUrl && logoType !== "image/svg+xml"
      ? {
          logo: {
            url: `${siteUrl}${branding.logoUrl}`,
            width: 32,
            height: 32,
          },
        }
      : {}),
    colors: {
      page: "#f4f6fb",
      card: "#ffffff",
      border: "#dce1ee",
      heading: "#141a2e",
      text: "#141a2e",
      muted: "#566079",
      primary: branding.primaryColor,
      onPrimary:
        luminance(branding.primaryColor) > 0.179 ? "#000000" : "#ffffff",
    },
    footerLinks: footer,
  }
}
