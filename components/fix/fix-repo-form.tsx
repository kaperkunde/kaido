"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { Button } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input, Select, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { Switch } from "@kaperkunde/ui/switch"
import { useRouter } from "next/navigation"
import { useActionState, useEffect, useState } from "react"

import { useDraft } from "@/components/rules/use-draft"
import { updateFixSetupAction } from "@/lib/actions/fix"
import type { FixStrategy } from "@/lib/generated/prisma/enums"
import { BATCH_SETUP } from "@/lib/strings/batches"
import { INSTRUCTIONS, SETUP, STRATEGY } from "@/lib/strings/fix"
import { BLOCK } from "@/lib/strings/pulls"

import { BatchTrial } from "./batch-trial"
import { CheckLimit } from "./check-limit"
import { ExternalLink } from "./safe-link"

export type FixRepo = {
  id: string
  enabled: boolean
  strategy: FixStrategy
  baseBranch: string
  targetBranch: string | null
  overtaken: { main: string; branches: string[] } | null
  rulesChooseDelivery: boolean
  redGreen: boolean
  onlyReproduced: boolean
  requiredChecks: string[]
  checkMinutes: number
  protectedPaths: string[]
  mergeWorkflows: boolean
  judgeWorkflows: boolean
  workflowPermission: {
    missing: boolean
    steps: { text: string; url: string | null }[]
  }
  environmentId: string | null
  providerEnvironments: {
    provider: string
    name: string
    environmentId: string | null
  }[]
  instructions: string
  parallelFixes: number
  batching: boolean
  batchMax: number
  slowChecks: string[]
  batchReady: boolean
  batchTrial: {
    state: "running" | "passed" | "failed"
    said: string | null
  } | null
  batchWorkflow: string
  companions: string[]
  companionsInSession: boolean
}

/** As many as `PARALLEL_MAX` (lib/core/fix/setup.ts). */
const AT_ONCE = [1, 2, 3, 4, 5]
/** As many as `BATCH_MAX` (lib/core/fix/setup.ts). */
const BATCH_SIZES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

export function FixRepoForm({
  repo,
  returnTo,
  openPaths = false,
}: {
  repo: FixRepo
  returnTo?: string
  /** Somebody comes for a setting beside the protected paths. */
  openPaths?: boolean
}) {
  const [state, action] = useActionState(updateFixSetupAction, IDLE)
  const router = useRouter()
  // Controlled, so a refused save keeps what was typed. Only what was changed
  // here is kept: the rest follows the repository as it is saved now.
  const stored = {
    enabled: repo.enabled,
    strategy: repo.strategy,
    baseBranch: repo.baseBranch,
    // Null until typed: then "dev" is offered, but only for merge_dev.
    targetBranch: repo.targetBranch,
    rulesChooseDelivery: repo.rulesChooseDelivery,
    redGreen: repo.redGreen,
    onlyReproduced: repo.onlyReproduced,
    requiredChecks: repo.requiredChecks.join(", "),
    checkMinutes: String(repo.checkMinutes),
    protectedPaths: repo.protectedPaths.join("\n"),
    mergeWorkflows: repo.mergeWorkflows,
    judgeWorkflows: repo.judgeWorkflows,
    environmentId: repo.environmentId ?? "",
    parallelFixes: repo.parallelFixes,
    batching: repo.batching,
    batchMax: repo.batchMax,
    slowChecks: repo.slowChecks.join(", "),
    companions: repo.companions.join("\n"),
    companionsInSession: repo.companionsInSession,
  }
  const [changed, setChanged] = useState<Partial<typeof stored>>({})
  const form = { ...stored, ...changed }
  const [instructions, setInstructions] = useDraft(repo.instructions)
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setChanged((current) => ({ ...current, [key]: value }))

  const saved = state.status === "ok"
  useEffect(() => {
    if (saved && returnTo) router.push(returnTo)
  }, [saved, returnTo, router])

  const failed = state.status === "error" ? state : undefined
  const id = (name: string) => `${name}-${repo.id}`
  const errorOf = (name: string) =>
    failed?.field === name ? failed.error : undefined
  const count = (value: string, by: string) =>
    value.split(by).filter((part) => part.trim()).length
  const choosing = form.rulesChooseDelivery && form.strategy !== "branch_only"
  const merging = form.strategy === "merge_dev"
  const target = form.targetBranch ?? (merging ? "dev" : "")
  // As typed, so that it goes once the branch is another.
  const old = repo.overtaken
  const isOld = (branch: string | null) =>
    branch !== null && Boolean(old?.branches.includes(branch))
  const oldBase = isOld(form.baseBranch)
  const oldTarget = (merging || choosing) && isOld(form.targetBranch)
  const text = (
    name:
      | "baseBranch"
      | "targetBranch"
      | "requiredChecks"
      | "environmentId"
      | "slowChecks",
    label: string,
    hint?: string,
  ) => (
    <Field label={label} htmlFor={id(name)} hint={hint} error={errorOf(name)}>
      <Input
        id={id(name)}
        name={name}
        className="min-h-11"
        value={name === "targetBranch" ? target : form[name]}
        onChange={(event) => set(name, event.target.value)}
      />
    </Field>
  )

  const box = (
    name:
      | "redGreen"
      | "onlyReproduced"
      | "mergeWorkflows"
      | "judgeWorkflows"
      | "batching"
      | "companionsInSession",
    label: string,
    hint: string,
    indent = "",
  ) => (
    <label className={`flex min-h-11 gap-3 px-3 ${indent}`}>
      <input
        id={id(name)}
        type="checkbox"
        name={name}
        className="accent-primary mt-1 size-4 shrink-0"
        checked={form[name]}
        onChange={(event) => set(name, event.target.checked)}
      />
      <span>
        <span className="block font-medium">{label}</span>
        <span className="text-muted-foreground block text-sm">{hint}</span>
      </span>
    </label>
  )

  return (
    <form
      action={action}
      // React resets a form after its action. That puts switches and radios
      // back as the page loaded them, whatever `checked` says, and the next
      // save would send that.
      onReset={(event) => event.preventDefault()}
      className="flex flex-col gap-4"
    >
      <input type="hidden" name="repoId" value={repo.id} />
      <label className="flex min-h-11 items-center justify-between gap-3 font-medium">
        {form.enabled ? SETUP.on : SETUP.off}
        <Switch
          name="enabled"
          checked={form.enabled}
          onChange={(event) => set("enabled", event.target.checked)}
        />
      </label>

      {old && (oldBase || oldTarget) && (
        <div className="bg-warning-soft text-warning flex flex-col items-start gap-2 rounded-lg p-3 text-sm wrap-anywhere">
          <p>
            {[
              SETUP.overtaken(old.branches, old.main),
              oldBase && SETUP.overtakenBase,
              oldTarget && SETUP.overtakenTarget,
              oldTarget && SETUP.mergesToMain(old.main),
              SETUP.switchSave,
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              if (oldBase) set("baseBranch", old.main)
              if (oldTarget) set("targetBranch", old.main)
            }}
          >
            {SETUP.switchTo(old.main)}
          </Button>
        </div>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium">{SETUP.strategy}</legend>
        {(Object.keys(STRATEGY) as FixStrategy[]).map((strategy) => (
          <label
            key={strategy}
            className="border-border has-checked:border-primary flex min-h-11 gap-3 rounded-lg border p-3"
          >
            <input
              type="radio"
              name="strategy"
              value={strategy}
              className="accent-primary mt-1 size-4 shrink-0"
              checked={form.strategy === strategy}
              onChange={() => set("strategy", strategy)}
            />
            <span>
              <span className="block font-medium">
                {STRATEGY[strategy].label}
              </span>
              <span className="text-muted-foreground block text-sm">
                {STRATEGY[strategy].hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {form.strategy !== "branch_only" && (
        <label className="flex min-h-11 gap-3 px-3">
          <input
            type="checkbox"
            name="rulesChooseDelivery"
            className="accent-primary mt-1 size-4 shrink-0"
            checked={form.rulesChooseDelivery}
            onChange={(event) =>
              set("rulesChooseDelivery", event.target.checked)
            }
          />
          <span>
            <span className="block font-medium">{SETUP.rules}</span>
            <span className="text-muted-foreground block text-sm">
              {SETUP.rulesHint}
            </span>
          </span>
        </label>
      )}

      <p className="text-muted-foreground text-sm">
        {STRATEGY[form.strategy].onFail}
      </p>

      <Field
        label={SETUP.atOnce}
        htmlFor={id("parallelFixes")}
        hint={SETUP.atOnceHint}
        error={errorOf("parallelFixes")}
      >
        <Select
          id={id("parallelFixes")}
          name="parallelFixes"
          className="min-h-11"
          value={form.parallelFixes}
          onChange={(event) => set("parallelFixes", Number(event.target.value))}
        >
          {AT_ONCE.map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </Select>
      </Field>

      <p className="bg-muted flex justify-between gap-3 rounded-lg px-3 py-2 text-sm">
        <span>{SETUP.secrets}</span>
        <span className="font-semibold">{SETUP.fixed}</span>
      </p>
      <Disclosure
        title={SETUP.branches}
        description={SETUP.branchesNow(
          form.baseBranch,
          merging || choosing ? target : null,
          count(form.requiredChecks, ","),
        )}
        defaultOpen={[
          "baseBranch",
          "targetBranch",
          "requiredChecks",
          "checkMinutes",
        ].some(errorOf)}
      >
        {text("baseBranch", SETUP.base, SETUP.baseHint)}
        {(merging || choosing) && (
          <>
            {text(
              "targetBranch",
              SETUP.target,
              merging ? undefined : SETUP.targetRulesHint,
            )}
            {text("requiredChecks", SETUP.checks, SETUP.checksHint)}
          </>
        )}
        <CheckLimit
          repoId={repo.id}
          value={form.checkMinutes}
          onChange={(value) => set("checkMinutes", value)}
          error={errorOf("checkMinutes")}
        />
      </Disclosure>

      <Disclosure
        title={SETUP.redGreen}
        description={SETUP.reproduceNow(form.redGreen, form.onlyReproduced)}
        defaultOpen={["redGreen", "onlyReproduced"].some(errorOf)}
      >
        {box("redGreen", SETUP.redGreen, SETUP.redGreenHint)}
        {form.redGreen &&
          box(
            "onlyReproduced",
            SETUP.onlyReproduced,
            SETUP.onlyReproducedHint,
            "ml-7",
          )}
      </Disclosure>

      <Disclosure
        title={SETUP.paths}
        description={SETUP.pathsNow(count(form.protectedPaths, "\n"))}
        defaultOpen={openPaths || Boolean(errorOf("protectedPaths"))}
      >
        <Field
          label={SETUP.paths}
          htmlFor={id("protectedPaths")}
          hint={SETUP.pathsHint}
          error={errorOf("protectedPaths")}
        >
          <Textarea
            id={id("protectedPaths")}
            name="protectedPaths"
            rows={4}
            className="font-mono"
            value={form.protectedPaths}
            onChange={(event) => set("protectedPaths", event.target.value)}
          />
        </Field>
        {box("mergeWorkflows", SETUP.mergeWorkflows, SETUP.mergeWorkflowsHint)}
        {form.mergeWorkflows &&
          box(
            "judgeWorkflows",
            SETUP.judgeWorkflows,
            SETUP.judgeWorkflowsHint,
            "ml-7",
          )}
        {form.mergeWorkflows && repo.workflowPermission.missing && (
          <div className="ml-7 flex flex-col gap-1 px-3 text-sm">
            <p>{SETUP.noWorkflows}</p>
            <ol className="flex list-decimal flex-col gap-1 pl-5">
              {repo.workflowPermission.steps.map((step, index) => (
                <li key={step.text}>
                  {step.text}
                  <span className="block">
                    <ExternalLink href={step.url}>
                      {index === 0
                        ? BLOCK.permission.openApp
                        : BLOCK.permission.openAccount}
                    </ExternalLink>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </Disclosure>

      <Disclosure
        title={BATCH_SETUP.title}
        description={BATCH_SETUP.now(form.batching, form.batchMax)}
        defaultOpen={["batching", "batchMax", "slowChecks"].some(errorOf)}
      >
        {text("slowChecks", BATCH_SETUP.slow, BATCH_SETUP.slowHint)}
        <p className="text-muted-foreground text-sm">{BATCH_SETUP.steps}</p>
        <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs">
          {repo.batchWorkflow}
        </pre>
        <BatchTrial
          repoId={repo.id}
          trial={repo.batchTrial}
          ready={repo.batchReady}
          named={repo.slowChecks.length > 0}
        />
        {box("batching", BATCH_SETUP.on, BATCH_SETUP.onHint)}
        <Field
          label={BATCH_SETUP.max}
          htmlFor={id("batchMax")}
          error={errorOf("batchMax")}
        >
          <Select
            id={id("batchMax")}
            name="batchMax"
            className="min-h-11"
            value={form.batchMax}
            onChange={(event) => set("batchMax", Number(event.target.value))}
          >
            {BATCH_SIZES.map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </Select>
        </Field>
      </Disclosure>

      <Disclosure
        title={SETUP.companions}
        description={SETUP.companionsNow(count(form.companions, "\n"))}
        defaultOpen={Boolean(errorOf("companions"))}
      >
        <Field
          label={SETUP.companions}
          htmlFor={id("companions")}
          hint={SETUP.companionsHint}
          error={errorOf("companions")}
        >
          <Textarea
            id={id("companions")}
            name="companions"
            rows={3}
            className="font-mono"
            value={form.companions}
            onChange={(event) => set("companions", event.target.value)}
          />
        </Field>
        {box(
          "companionsInSession",
          SETUP.companionsInSession,
          SETUP.companionsInSessionHint,
        )}
      </Disclosure>

      <Disclosure
        title={INSTRUCTIONS.label}
        description={instructions.trim() ? SETUP.set : SETUP.none}
        defaultOpen={Boolean(errorOf("instructions"))}
      >
        <Field
          label={INSTRUCTIONS.label}
          htmlFor={id("instructions")}
          hint={INSTRUCTIONS.hint}
          error={errorOf("instructions")}
        >
          <Textarea
            id={id("instructions")}
            name="instructions"
            rows={5}
            maxLength={4000}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </Field>
      </Disclosure>

      <Disclosure
        title={SETUP.advanced}
        defaultOpen={
          repo.environmentId !== null ||
          repo.providerEnvironments.some((one) => one.environmentId !== null)
        }
      >
        {text("environmentId", SETUP.environment, SETUP.environmentHint)}
        {repo.providerEnvironments.map(({ provider, name, environmentId }) => (
          <Field
            key={provider}
            label={SETUP.environmentAt(name)}
            htmlFor={id(`environmentAt:${provider}`)}
          >
            <Input
              id={id(`environmentAt:${provider}`)}
              name={`environmentAt:${provider}`}
              className="min-h-11"
              maxLength={128}
              defaultValue={environmentId ?? ""}
            />
          </Field>
        ))}
      </Disclosure>

      {!errorOf("baseBranch") && !errorOf("targetBranch") && (
        <FormError error={failed?.error} />
      )}
      <FormNote message={saved ? SETUP.saved : null} />
      <SubmitButton
        size="lg"
        className="min-h-11 md:self-start"
        pendingText={SETUP.saving}
      >
        {SETUP.save}
      </SubmitButton>
    </form>
  )
}
