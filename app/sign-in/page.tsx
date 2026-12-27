import { FormError } from "@kaperkunde/ui/form-status"
import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"

import { BrandHeader } from "@/components/shared/brand-header"
import { Branded } from "@/components/shared/branded"
import { PoweredBy } from "@/components/shared/powered-by"
import { getBranding } from "@/lib/core/branding/read"
import { needsSetup } from "@/lib/core/setup"
import { paths, siteUrl } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentReporter } from "@/lib/server/reporter"
import { currentAdmin } from "@/lib/server/session"

import { SignInForm } from "./form"

export const metadata: Metadata = { title: "Sign in" }
export const dynamic = "force-dynamic"

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const db = getDb()
  if (await needsSetup(db)) redirect(paths.setup())

  const params = await searchParams
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    for (const one of [value].flat()) {
      if (one !== undefined) query.append(key, one)
    }
  }
  // Signed in already, and not sent here by a connecting app.
  if ((await currentAdmin()) && !query.has("sig")) redirect(paths.overview())

  // Not sent on: a reporter may be an admin too, who comes here for that.
  const reporter = await currentReporter()
  const branding = await getBranding(db)
  return (
    <Branded
      branding={branding}
      className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-4 px-4 py-6"
    >
      <Card>
        <CardContent className="flex flex-col gap-4">
          <BrandHeader branding={branding} />
          <div className="text-center">
            <h1>Sign in</h1>
            <p className="text-muted-foreground font-mono text-xs">
              {new URL(siteUrl()).host}
            </p>
          </div>
          <FormError
            error={
              params.expired
                ? "That request has expired. Start connecting again from the app."
                : params.error
                  ? "That sign-in link has expired or was already used."
                  : null
            }
          />
          {reporter && (
            <p className="text-center break-words">
              You are signed in as {reporter.email}.{" "}
              <Link
                href={paths.myIssues()}
                className="inline-flex min-h-11 items-center underline"
              >
                Go to my issues
              </Link>
            </p>
          )}
          <SignInForm resume={query.toString()} />
          <p className="text-muted-foreground text-center text-xs">
            Reported something? Use the address you confirmed then. You need no
            account to send a report.
          </p>
        </CardContent>
      </Card>
      <PoweredBy branding={branding} />
    </Branded>
  )
}
