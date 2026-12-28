import { Card, CardContent } from "@kaperkunde/ui/card"

import { FIXER_TONE } from "@/components/fix/fixer-line"
import { FixerSignIn } from "@/components/fix/fixer-sign-in"
import { GeneralInstructionsForm } from "@/components/fix/general-instructions-form"
import { KaidoProblemsForm } from "@/components/fix/kaido-problems-form"
import { PullRuleForm } from "@/components/pulls/rule-form"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  getFixerStatus,
  getGeneralInstructions,
  getKaidoProblemApp,
} from "@/lib/core/actions/fix"
import { getPullRule } from "@/lib/core/actions/pulls"
import { GENERAL_INSTRUCTIONS_MAX } from "@/lib/core/fix/instructions"
import { runQuery } from "@/lib/server/action"
import { FIXER } from "@/lib/strings/fix"

export const dynamic = "force-dynamic"

export default async function FixerPage() {
  const result = await runQuery(getFixerStatus, {})
  const general = await runQuery(getGeneralInstructions, {})
  const pulls = await runQuery(getPullRule, {})
  const problems = await runQuery(getKaidoProblemApp, {})
  if (!result.ok) return <p role="alert">{result.message}</p>
  const { fixer } = result

  return (
    <>
      <PageHeader title={FIXER.title} description={FIXER.intro} />
      <Card>
        <CardContent className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2">
            <Pill tone={FIXER_TONE[fixer.state]}>
              {FIXER.state[fixer.state]}
            </Pill>
            {fixer.detail && <span className="break-all">{fixer.detail}</span>}
          </p>
          {fixer.checkedAt && (
            <p className="text-muted-foreground text-sm">
              {FIXER.checked} <RelativeTime date={fixer.checkedAt} />
            </p>
          )}
          {fixer.state === "not_configured" ? (
            <p>{FIXER.setUp}</p>
          ) : (
            <FixerSignIn
              signedIn={fixer.state === "ready"}
              loginUrl={fixer.loginUrl}
            />
          )}
        </CardContent>
      </Card>
      {general.ok && (
        <GeneralInstructionsForm {...general} max={GENERAL_INSTRUCTIONS_MAX} />
      )}
      {pulls.ok && <PullRuleForm {...pulls} />}
      {problems.ok && <KaidoProblemsForm {...problems} />}
    </>
  )
}
