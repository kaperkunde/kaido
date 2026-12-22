"use server"

import {
  getBrandingAction,
  removeLogoAction,
  resetBrandingAction,
  updateBrandingAction,
  uploadLogoAction,
} from "@/lib/core/actions/branding"
import { callAction, formAction } from "@/lib/server/action"

const FIELDS = [
  "name",
  "primaryColor",
  "footerLabel",
  "footerUrl",
  "termsUrl",
  "privacyUrl",
] as const

export const readBranding = callAction(getBrandingAction)

/** A field the form does not have is left as it is. */
export const saveBranding = formAction(updateBrandingAction, (form) =>
  Object.fromEntries(
    FIELDS.filter((name) => form.has(name)).map((name) => [
      name,
      String(form.get(name)),
    ]),
  ),
)

export const sendLogo = callAction(uploadLogoAction)
export const dropLogo = callAction(removeLogoAction)
export const restoreBranding = callAction(resetBrandingAction)
