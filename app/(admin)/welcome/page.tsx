import { ButtonLink } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import { redirect } from "next/navigation"
import type { ReactNode } from "react"

import { CreateAppForm } from "@/components/admin/create-app-form"
import { NewApiKey } from "@/components/admin/new-key"
import { CreateOrganizationForm } from "@/components/admin/organization-forms"
import { WebhookUrlForm } from "@/components/admin/webhook-url-form"
import { FixSetupForm } from "@/components/fix/fix-setup-form"
import { ConnectRepoForm } from "@/components/forge/connect-repo-form"
import { TestReportCard } from "@/components/intake/test-report-card"
import { RunReviewerButton } from "@/components/review/run-reviewer-button"
import { PageHeader } from "@/components/shared/page-header"
import { WizardSteps } from "@/components/shared/wizard-steps"
import { getApp } from "@/lib/core/actions/apps"
import { getSetupProgress } from "@/lib/core/actions/orgs"
import { SETUP_STEPS } from "@/lib/core/orgs/setup-progress"
import { paths, siteUrl } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import {
  appStrings,
  common,
  orgStrings,
  setupStrings,
} from "@/lib/strings/admin"

export const metadata: Metadata = { title: "Set up · Kaido" }

const one = (value: string | string[] | undefined) =>
  typeof value === "string" ? value : undefined

/** The first-run wizard, screens 03a–f. The step is in the URL. */
export default async function WelcomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const org = await currentOrg(await requireAdmin())
  const asked = one(params.app)
  const progress = await runQuery(getSetupProgress, { app: asked })
  if (!progress.ok) redirect(paths.overview())

  const newOrg = params.new !== undefined || !org
  const step = newOrg ? 1 : Number(one(params.step) ?? NaN)
  const slug = progress.app?.slug
  const to = (next: number) =>
    `${paths.welcome()}?step=${next}${slug ? `&app=${slug}` : ""}`
  // Resume: the first open step. Every step done: room for another org.
  if (!Number.isInteger(step) || step < 1 || step > 6) {
    redirect(
      progress.nextStep ? to(progress.nextStep) : `${paths.welcome()}?new=1`,
    )
  }

  const done = SETUP_STEPS.flatMap((name, index) =>
    !newOrg && progress.done[name] ? [index + 1] : [],
  )
  const app = slug ? await runQuery(getApp, { app: slug }) : null
  const current = app?.ok ? app.app : null

  const nav = (skip: ReactNode, next = step + 1) => (
    <div className="flex flex-wrap justify-between gap-2">
      <ButtonLink href={to(step - 1)} variant="plain" size="lg">
        {common.back}
      </ButtonLink>
      <ButtonLink href={to(next)} variant="outline" size="lg">
        {skip}
      </ButtonLink>
    </div>
  )

  let body: ReactNode
  if (step === 1) {
    body = newOrg ? (
      <Step title={orgStrings.createTitle} text={orgStrings.lead}>
        <CreateOrganizationForm site={siteUrl()} />
        <ButtonLink
          href={paths.overview()}
          variant="plain"
          size="lg"
          className="self-start"
        >
          {setupStrings.skip}
        </ButtonLink>
      </Step>
    ) : (
      <Step title={org.name} text={orgStrings.lead}>
        <ButtonLink
          href={`${paths.welcome()}?new=1`}
          variant="plain"
          size="lg"
          className="self-start"
        >
          {setupStrings.anotherOrg}
        </ButtonLink>
        <ButtonLink href={to(2)} size="lg">
          {setupStrings.continue}
        </ButtonLink>
      </Step>
    )
  } else if (step === 2) {
    body = (
      <Step
        title={current ? current.name : appStrings.firstTitle}
        text={appStrings.firstText}
      >
        {current ? null : (
          <CreateAppForm next="wizard" orgUrl={`${siteUrl()}/${org.slug}`} />
        )}
        {nav(current ? setupStrings.continue : setupStrings.skip)}
      </Step>
    )
  } else if (!current) {
    body = (
      <Step title={setupStrings.needApp}>
        <ButtonLink href={to(2)} size="lg">
          {setupStrings.continue}
        </ButtonLink>
      </Step>
    )
  } else if (step === 3) {
    body = (
      <Step title={setupStrings.repoTitle} text={setupStrings.repoText}>
        <ConnectRepoForm appId={current.id} returnTo={to(4)} />
        {nav(
          progress.done.repository
            ? setupStrings.continue
            : setupStrings.skipRepo,
        )}
      </Step>
    )
  } else if (step === 4) {
    body = (
      <Step title={setupStrings.keyTitle} text={setupStrings.keyText}>
        {progress.done.credentials && (
          <p className="text-muted-foreground text-xs">
            {setupStrings.haveKey}
          </p>
        )}
        <NewApiKey app={current.slug} />
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{setupStrings.hookTitle}</h3>
          <p className="text-muted-foreground text-xs">
            {setupStrings.hookText}
          </p>
          <WebhookUrlForm app={current.slug} url={current.webhookUrl} />
        </div>
        {nav(
          progress.done.credentials ? setupStrings.savedKey : setupStrings.skip,
        )}
      </Step>
    )
  } else if (step === 5) {
    body = (
      <Step title={setupStrings.fixTitle} text={setupStrings.fixText}>
        {progress.done.repository ? (
          <FixSetupForm appId={current.id} returnTo={to(6)} />
        ) : (
          <p>{setupStrings.needRepo}</p>
        )}
        {nav(
          progress.done.fixing ? setupStrings.continue : setupStrings.skipFix,
        )}
      </Step>
    )
  } else {
    body = (
      <Step title={setupStrings.testTitle} text={setupStrings.testText}>
        <TestReportCard appId={current.id} />
        <RunReviewerButton orgId={org!.id} />
        <div className="flex flex-wrap justify-between gap-2">
          <ButtonLink href={to(5)} variant="plain" size="lg">
            {common.back}
          </ButtonLink>
          <ButtonLink href={paths.overview()} size="lg">
            {setupStrings.finish}
          </ButtonLink>
        </div>
      </Step>
    )
  }

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <PageHeader
        title={setupStrings.welcome}
        description={setupStrings.lead}
      />
      <WizardSteps current={step} done={done} />
      {body}
    </div>
  )
}

function Step({
  title,
  text,
  children,
}: {
  title: ReactNode
  text?: string
  children: ReactNode
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{title}</h2>
        {text && <p className="text-muted-foreground">{text}</p>}
        {children}
      </CardContent>
    </Card>
  )
}
