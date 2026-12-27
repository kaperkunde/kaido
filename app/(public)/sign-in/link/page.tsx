import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import Link from "next/link"

import { SignInLinkForm } from "@/components/public/sign-in-link-form"
import { previewSignIn } from "@/lib/core/portal/account"
import { paths } from "@/lib/core/urls"
import { currentReporter } from "@/lib/server/reporter"
import { publicStrings as t } from "@/lib/strings/public"

export const metadata: Metadata = {
  title: t.signIn,
  robots: { index: false, follow: false },
}

export default async function SignInLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  const { token } = await searchParams
  const link = typeof token === "string" ? previewSignIn(token) : null
  const current = link && (await currentReporter())?.email
  const other = current && current !== link.email ? current : undefined
  return (
    <Card>
      <CardContent className="flex flex-col gap-3 text-center">
        <h1>{t.signIn}</h1>
        {link ? (
          <>
            <p className="break-words">
              {t.signInAs} <strong>{link.email}</strong>
            </p>
            <p>{t.signInLasts}</p>
            {other && (
              <p className="break-words">
                {t.signInReplaces} <strong>{other}</strong>.{" "}
                {t.signInReplacesWhy}
              </p>
            )}
            <SignInLinkForm token={token as string} replaces={other} />
            {other && (
              <Link
                href={paths.myIssues()}
                className="inline-flex min-h-11 items-center justify-center underline"
              >
                {t.signInStay}
              </Link>
            )}
          </>
        ) : (
          <>
            <p>{t.confirmInvalid}</p>
            <Link
              href={paths.signIn()}
              className="inline-flex min-h-11 items-center justify-center underline"
            >
              {t.signInAgain}
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  )
}
