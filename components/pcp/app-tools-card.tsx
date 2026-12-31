import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { getFixerTools, getPcp } from "@/lib/core/actions/pcp"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { PCP } from "@/lib/strings/pcp"

import { AppTools } from "./app-tools"

/**
 * What an app's fixers may use of the connected PCP (app Fix setup). Nothing
 * where there is none: Settings is where one is connected.
 */
export async function AppToolsCard({ app }: { app: string }) {
  const [pcp, tools] = await Promise.all([
    runQuery(getPcp, {}),
    runQuery(getFixerTools, { app }),
  ])
  if (!pcp.ok || !tools.ok || pcp.state === "none") return null
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{PCP.app}</h2>
        {pcp.state === "connected" ? (
          <>
            <AppTools
              app={app}
              enabled={tools.enabled}
              allowedTools={tools.allowedTools}
            />
            {tools.waiting.map(({ proposal }) => (
              <div key={proposal} className="text-sm">
                <p>{PCP.give.waits}</p>
                <Link
                  href={paths.giveTools(proposal)}
                  className="inline-flex min-h-11 items-center underline"
                >
                  {PCP.request.open}
                </Link>
              </div>
            ))}
          </>
        ) : (
          <Link
            href={paths.settings("pcp")}
            className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
          >
            {PCP.appLost}
          </Link>
        )}
      </CardContent>
    </Card>
  )
}
