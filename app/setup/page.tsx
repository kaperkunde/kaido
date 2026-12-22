import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import Image from "next/image"
import { redirect } from "next/navigation"

import { needsSetup } from "@/lib/core/setup"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"

import { SetupForm } from "./form"

export const metadata: Metadata = { title: "Set up Kaido" }
export const dynamic = "force-dynamic"

export default async function SetupPage() {
  if (!(await needsSetup(getDb()))) redirect(paths.signIn())
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-6">
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col items-center gap-2 text-center">
            <Image src="/kaido/logo-96.png" alt="" width={56} height={56} />
            <h1>Set up Kaido</h1>
            <p className="text-muted-foreground">
              Create the first admin. The setup token is KAIDO_SETUP_TOKEN, or
              the one printed in the server log.
            </p>
          </div>
          <SetupForm />
        </CardContent>
      </Card>
    </main>
  )
}
