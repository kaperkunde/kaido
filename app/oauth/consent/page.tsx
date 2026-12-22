import { consentRequest, webAddress } from "@kaperkunde/mcp/next"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { answerConsent } from "@/lib/actions/auth"
import { ADMIN_SCOPE } from "@/lib/core/auth"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"

export const metadata: Metadata = { title: "Connect an agent" }
export const dynamic = "force-dynamic"

const WORDS: Record<string, string> = {
  [ADMIN_SCOPE]: "Do anything you can do in Kaido, as you.",
  offline_access: "Stay connected without asking again.",
}

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await requireAdmin()
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const one of [value].flat()) {
      if (one !== undefined) query.append(key, one)
    }
  }
  const request = consentRequest(query.toString())
  if (!request) redirect(paths.overview())

  const client = await getDb().oauthClient.findFirst({
    where: { clientId: request.clientId },
  })
  // Any app may register itself under any name: show where it sends you back.
  const back = webAddress(query.get("redirect_uri"))

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <h1>Connect an agent</h1>
          <p>
            <strong className="break-words">
              {client?.name || "An unnamed app"}
            </strong>{" "}
            asks to use Kaido as {admin.email}.
          </p>
          {back && (
            <p className="text-muted-foreground text-xs break-all">
              It returns to{" "}
              <span className="font-mono">{new URL(back).host}</span>
            </p>
          )}
          <ul className="list-disc pl-5">
            {request.scopes.map((scope) => (
              <li key={scope}>{WORDS[scope] ?? scope}</li>
            ))}
          </ul>
          <form action={answerConsent} className="flex flex-col gap-2">
            <input type="hidden" name="query" value={query.toString()} />
            <SubmitButton size="lg" name="accept" value="yes">
              Allow
            </SubmitButton>
            <SubmitButton size="lg" variant="outline" name="accept" value="no">
              Deny
            </SubmitButton>
          </form>
        </CardContent>
      </Card>
    </main>
  )
}
