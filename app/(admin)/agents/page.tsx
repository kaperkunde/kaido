import { Card, CardContent } from "@kaperkunde/ui/card"
import { CopyButton } from "@kaperkunde/ui/copy-button"

import { AccessTokens } from "@/components/admin/access-tokens"
import { CardList } from "@/components/shared/card-list"
import { PageHeader } from "@/components/shared/page-header"
import { getIntegrationInstructions } from "@/lib/core/actions/apps"
import { listAdminTokens } from "@/lib/core/actions/orgs"
import { registry } from "@/lib/core/actions/registry"
import { absolute, paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { agentStrings } from "@/lib/strings/admin"

const code = "bg-muted overflow-x-auto rounded-lg p-3 font-mono text-xs"

/** A description without its "Use this when". */
const does = (description: string) => {
  const text = description.replace(/^Use this when\s+/, "")
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export default async function AgentsPage() {
  const [tokens, sample] = await Promise.all([
    runQuery(listAdminTokens, {}),
    runQuery(getIntegrationInstructions, {}),
  ])
  const endpoint = absolute(paths.mcp())
  const command = `claude mcp add --transport http kaido \\\n  ${endpoint}`

  return (
    <div className="flex max-w-4xl flex-col gap-4">
      <PageHeader title={agentStrings.title} description={agentStrings.lead} />
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{agentStrings.endpoint}</h2>
          <code className="font-mono text-xs break-all">{endpoint}</code>
          <CopyButton
            value={endpoint}
            label={agentStrings.copyUrl}
            variant="outline"
            size="lg"
            className="self-start"
          />
          <p className="font-semibold">{agentStrings.oauth}</p>
          <p className="text-muted-foreground">{agentStrings.add}</p>
          <pre className={code}>{command}</pre>
          <p className="text-muted-foreground text-xs break-all">
            {agentStrings.discovery}{" "}
            <code>{paths.protectedResourceMetadata()}</code>
          </p>
        </CardContent>
      </Card>

      {tokens.ok && <AccessTokens tokens={tokens.tokens} />}

      <section className="flex flex-col gap-2">
        <h2>{agentStrings.tools}</h2>
        <CardList
          rows={[...registry]}
          rowKey={(action) => action.name}
          columns={[
            {
              header: agentStrings.columns.tool,
              cell: (action) => (
                <code className="font-mono text-xs break-all">
                  {action.name}
                </code>
              ),
            },
            {
              header: agentStrings.columns.does,
              cell: (action) => does(action.description),
            },
          ]}
        />
        <p className="text-muted-foreground text-xs">
          {agentStrings.count(registry.length)}
        </p>
      </section>

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{agentStrings.onboarding}</h2>
          <p className="text-muted-foreground">{agentStrings.onboardingText}</p>
          <pre className={`${code} whitespace-pre-wrap`}>
            {agentStrings.prompt}
          </pre>
          <CopyButton
            value={agentStrings.prompt}
            label={agentStrings.copyPrompt}
            variant="outline"
            size="lg"
            className="self-start"
          />
          {sample.ok && (
            <>
              <h2>{agentStrings.sample}</h2>
              <pre className={code}>
                {JSON.stringify(
                  {
                    openapi: sample.openapi,
                    intake: sample.intake,
                    keyEnv: sample.keyEnv,
                    widget: `${sample.widget.split("\n")[0]} …`,
                    steps: sample.steps,
                  },
                  null,
                  2,
                )}
              </pre>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
