import { ButtonLink } from "@kaperkunde/ui/button"
import { notFound } from "next/navigation"

import { RulesEditor } from "@/components/review/rules-editor"
import { TARGET } from "@/components/review/target"
import { VerdictTable } from "@/components/review/verdict-table"
import { RuleHistory } from "@/components/rules/rule-history-of"
import { getRules } from "@/lib/core/actions/review"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { UI } from "@/lib/strings/review"

export default async function AppRulesPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const rules = await runQuery(getRules, { app: (await params).app })
  if (!rules.ok) notFound()
  const [app] = rules.apps
  if (!app) notFound()

  return (
    <>
      <RulesEditor
        title={UI.appRules(app.name)}
        hint={UI.appRulesHint}
        rules={app.rules}
        app={app}
      />
      <RuleHistory kind="triage" app={app.slug} />
      <ButtonLink
        href={paths.rules()}
        variant="link"
        className={`${TARGET} self-start`}
      >
        {UI.rulesLink}
      </ButtonLink>
      <VerdictTable />
    </>
  )
}
