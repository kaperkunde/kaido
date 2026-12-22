import { createMailer } from "@kaperkunde/mail"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { getBranding } from "@/lib/core/branding/read"
import type { MailMessage } from "@/lib/core/contracts/seams"
import { overrides } from "@/lib/core/overrides"
import { siteUrl } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

/** Sends mail in the install's branding. Unset SMTP means localhost:1025. */
export async function sendMail(db: Db, message: MailMessage): Promise<Result> {
  try {
    if (overrides.mail) {
      await overrides.mail(message)
      return ok()
    }
    // TODO(seam:public): the theme from the install's branding, logo included.
    const branding = await getBranding(db)
    env()
    const mailer = createMailer({
      prefix: "KAIDO_MAIL",
      defaultFrom: "Support <support@localhost>",
      theme: {
        name: branding.name,
        siteUrl: siteUrl(),
        colors: {
          page: "#f4f6fb",
          card: "#ffffff",
          border: "#dce1ee",
          heading: "#141a2e",
          text: "#141a2e",
          muted: "#566079",
          primary: branding.primaryColor,
          onPrimary: "#ffffff",
        },
      },
    })
    await mailer.send(message)
    return ok()
  } catch (error) {
    // The message may hold an address; only the error's class is logged.
    console.error(
      "[mail] could not send",
      error instanceof Error ? error.name : "error",
    )
    return fail("UNAVAILABLE", "The mail could not be sent.")
  }
}
