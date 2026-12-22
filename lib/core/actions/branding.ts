import { ok } from "@kaperkunde/next-kit"
import { z } from "zod"

import {
  removeLogo,
  resetBranding,
  updateBranding,
  uploadLogo,
  viewBranding,
} from "@/lib/core/branding/settings"
import { defineAction, type AnyAction } from "@/lib/core/contracts/action"

const branding = z.object({
  name: z.string(),
  logoUrl: z.string().nullable(),
  primaryColor: z.string(),
  footerLabel: z.string().nullable(),
  footerUrl: z.string().nullable(),
  termsUrl: z.string().nullable(),
  privacyUrl: z.string().nullable(),
  legal: z.enum(["links", "kaperkunde"]),
})

export const getBrandingAction = defineAction({
  name: "get_branding",
  title: "Get branding",
  description:
    "Use this when you need the install's name, color, logo or footer links.",
  kind: "read",
  input: z.object({}),
  output: branding,
  async run({ db }) {
    return ok(await viewBranding(db))
  },
})

const text = (max: number, about: string) =>
  z
    .string()
    .max(max)
    .optional()
    .describe(`${about} Empty clears it; left out, it is not changed.`)

export const updateBrandingAction = defineAction({
  name: "update_branding",
  title: "Update branding",
  description:
    "Use this when changing how the public pages, sign-in and mail look.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({
    name: text(60, "The install's name."),
    primaryColor: text(7, "Primary color as #rrggbb, readable on white."),
    footerLabel: text(40, "Label of the footer link."),
    footerUrl: text(500, "Address of the footer link."),
    termsUrl: text(500, "Address of the terms."),
    privacyUrl: text(500, "Address of the privacy notice."),
  }),
  output: branding,
  async run({ db }, input) {
    return updateBranding(db, input)
  },
})

export const uploadLogoAction = defineAction({
  name: "upload_logo",
  title: "Upload logo",
  description: "Use this when replacing the install's logo.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({
    data: z
      .string()
      .max(800_000, "The logo is larger than 512 KB.")
      .describe("The PNG, WebP or SVG file, base64 encoded."),
  }),
  output: branding,
  async run({ db }, { data }) {
    return uploadLogo(db, data)
  },
})

export const removeLogoAction = defineAction({
  name: "remove_logo",
  title: "Remove logo",
  description: "Use this when the install should have no logo.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({}),
  output: branding,
  async run({ db }) {
    return removeLogo(db)
  },
})

export const resetBrandingAction = defineAction({
  name: "reset_branding",
  title: "Reset branding",
  description:
    "Use this when putting the name, logo, color and footer link back to the defaults.",
  kind: "write",
  destructive: true,
  idempotent: true,
  input: z.object({}),
  output: branding,
  async run({ db }) {
    return resetBranding(db)
  },
})

export const actions: AnyAction[] = [
  getBrandingAction,
  updateBrandingAction,
  uploadLogoAction,
  removeLogoAction,
  resetBrandingAction,
]
