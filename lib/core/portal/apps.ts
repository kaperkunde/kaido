import { LIVE } from "@/lib/core/apps/live"
import type { Db } from "@/lib/db"

/** Which apps the public can see. */

const WITH_ORG = { org: { select: { slug: true, name: true } } } as const

/** The app at /{org}/{app}, whether or not its portal is on. */
export async function findApp(db: Db, orgSlug: string, appSlug: string) {
  return db.app.findFirst({
    where: { ...LIVE, slug: appSlug, org: { slug: orgSlug } },
    include: WITH_ORG,
  })
}

export type PublicApp = NonNullable<Awaited<ReturnType<typeof findApp>>>

export async function listPortalApps(db: Db) {
  return db.app.findMany({
    where: { ...LIVE, portalEnabled: true },
    include: WITH_ORG,
    orderBy: [{ org: { createdAt: "asc" } }, { name: "asc" }],
  })
}

/** What the form asks for, from the trust levels the app accepts. */
export function formRules(app: {
  acceptedTrust: string[]
  portalAskEmail: boolean
  portalRequireConfirmation: boolean
}) {
  const anonymous =
    app.acceptedTrust.includes("anonymous") && !app.portalRequireConfirmation
  const askEmail = app.portalAskEmail || !anonymous
  return {
    askEmail,
    emailRequired: !anonymous,
    /** Without this, an address only counts once it is confirmed. */
    holdEmail:
      app.portalRequireConfirmation ||
      !app.acceptedTrust.includes("unverified_email"),
    anonymousAllowed: anonymous,
    /** Else an address nobody has to confirm is of no use to the app. */
    signedInAllowed: app.acceptedTrust.includes("verified_email"),
  }
}
