import { GeneralInstructionsForm } from "@/components/fix/general-instructions-form"
import { KaidoProblemsForm } from "@/components/fix/kaido-problems-form"
import { Providers } from "@/components/fix/providers"
import { ReadReposCard } from "@/components/fix/read-repos-card"
import { PullRuleForm } from "@/components/pulls/rule-form"
import { RuleHistory } from "@/components/rules/rule-history-of"
import { PageHeader } from "@/components/shared/page-header"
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

  return (
    <>
      <PageHeader title={FIXER.title} description={FIXER.intro} />
      <Providers
        providers={result.providers}
        proposals={result.proposals}
        choice={result.choice}
      />
      {general.ok && (
        <>
          <GeneralInstructionsForm
            {...general}
            max={GENERAL_INSTRUCTIONS_MAX}
          />
          <RuleHistory kind="fixer" />
        </>
      )}
      <ReadReposCard />
      {pulls.ok && (
        <>
          <PullRuleForm {...pulls} />
          <RuleHistory kind="pulls" />
        </>
      )}
      {problems.ok && <KaidoProblemsForm {...problems} />}
    </>
  )
}
