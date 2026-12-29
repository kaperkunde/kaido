import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { getFixerTools, getPcp } from "@/lib/core/actions/pcp"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { PCP } from "@/lib/strings/pcp"

import { AppTools } from "./app-tools"

/** What an app's fixers may use of the connected PCP (app Fix setup). */
export async function AppToolsCard({ app }: { app: string }) {
  const [pcp, tools] = await Promise.all([
    runQuery(getPcp, {}),
    runQuery(getFixerTools, { app }),
  ])
  // Without a PCP there is nothing to set here: Settings has where to connect.
  if (!pcp.ok || !tools.ok || pcp.state === "none") return null
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{PCP.app}</h2>
        {pcp.state === "connected" ? (
          <AppTools app={app} {...tools} />
        ) : (
          <Link
            href={paths.settings("pcp")}
            className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
          >
            {PCP.appConnect}
          </Link>
        )}
      </CardContent>
    </Card>
  )
}
