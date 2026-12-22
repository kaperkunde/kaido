import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import Image from "next/image"

import { findInvite } from "@/lib/core/orgs/admins"
import { getDb } from "@/lib/db"
import { adminStrings } from "@/lib/strings/admin"

import { InviteForm } from "./form"

export const metadata: Metadata = {
  title: "Invitation",
  // The token is in the URL: keep it out of referrers and search engines.
  referrer: "no-referrer",
  robots: { index: false },
}
export const dynamic = "force-dynamic"

/** Where an invited admin sets their name and password. */
export default async function InvitePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const { token } = await searchParams
  const invite =
    typeof token === "string" ? await findInvite(getDb(), token) : null
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <Image src="/kaido/logo-96.png" alt="" width={56} height={56} />
            <h1>{adminStrings.acceptTitle}</h1>
          </div>
          {invite && typeof token === "string" ? (
            <InviteForm token={token} email={invite.email} />
          ) : (
            <p className="text-center">{adminStrings.invalid}</p>
          )}
        </CardContent>
      </Card>
    </main>
  )
}
