import { Card, CardContent } from "@kaperkunde/ui/card"

import { checkGithubApp } from "@/lib/core/actions/forge"
import { runQuery } from "@/lib/server/action"
import { appCheckCopy } from "@/lib/strings/forge"

/** What the GitHub App lacks. Nothing while it lacks nothing. */
export async function AppCheckCard() {
  const check = await runQuery(checkGithubApp, {})
  if (!check.ok || check.complete) return null
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{appCheckCopy.title}</h2>
        <p className="text-muted-foreground text-sm">{appCheckCopy.intro}</p>
        <ul className="flex flex-col gap-2 text-sm">
          {check.missing.map(({ kind, name, label, level, cost }) => (
            <li key={`${kind}-${name}`}>
              <p className="font-medium">
                {level
                  ? appCheckCopy.permission(label, level)
                  : appCheckCopy.event(label)}
              </p>
              <p className="text-muted-foreground">{cost}</p>
            </li>
          ))}
        </ul>
        {check.missing.some(({ kind }) => kind === "permission") && (
          <p className="text-sm">{appCheckCopy.accept}</p>
        )}
        <a
          href={check.page}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center self-start underline"
        >
          {appCheckCopy.open}
        </a>
      </CardContent>
    </Card>
  )
}
