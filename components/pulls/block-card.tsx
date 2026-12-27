"use client"

import { Button, buttonVariants } from "@kaperkunde/ui/button"
import { cn } from "@kaperkunde/ui/cn"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"

import { ExternalLink } from "@/components/fix/safe-link"
import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { checkWorkflowPermissionAction } from "@/lib/actions/forge"
import { cancelPullMergeAction, mergePullAction } from "@/lib/actions/pulls"
import type { MergeBlock } from "@/lib/core/pulls/block"
import { paths } from "@/lib/core/urls"
import { BLOCK, MERGE } from "@/lib/strings/pulls"

type Out = { label: string; url: string }

/**
 * A merge that only a person can get on: why, what to do and where. The main
 * button is the step that solves it. GitHub's own words are plain text.
 */
export function BlockCard({
  block,
  repoId,
  runId,
  seen,
}: {
  block: MergeBlock
  repoId: string
  /** The merge that waits for it. Null: nobody has pressed. */
  runId: string | null
  /** What is on screen, where the merge can be tried again. */
  seen?: { number: number; head: string; base: string }
}) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const [note, setNote] = useState<string | null>(null)
  const permission = block.code === "permission"
  const out = (label: string, url: string | null | undefined): Out[] =>
    url?.startsWith("https://") ? [{ label, url }] : []
  const links = [
    ...(permission ? out(BLOCK.permission.openApp, block.steps[0]?.url) : []),
    ...out(BLOCK.open, block.pullUrl),
  ]
  // Another try helps where it is about this merge, not about the App.
  const again = block.code === "forge_rule" || block.code === "unknown"

  return (
    <section className="border-warning my-1 flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm">
      <h3 className="text-base font-semibold">{block.title}</h3>
      <p className="wrap-anywhere">{block.why}</p>
      {block.said && (
        <p className="wrap-anywhere">
          <span className="text-muted-foreground">{BLOCK.said}: </span>
          <bdi>{block.said}</bdi>
        </p>
      )}
      {permission && (
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          {block.steps.map((step, index) => (
            <li key={step.text}>
              {step.text}
              {/* The main button has the first one's page. */}
              {index > 0 && step.url?.startsWith("https://") && (
                <span className="block">
                  <ExternalLink href={step.url}>
                    {BLOCK.permission.openAccount}
                  </ExternalLink>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {block.then && <p>{block.then}</p>}
      <div className="flex flex-wrap gap-2">
        {links.map(({ label, url }, index) => (
          <a
            key={label}
            href={url}
            target="_blank"
            rel="noreferrer"
            className={cn(
              buttonVariants({ variant: index ? "outline" : "default" }),
              TARGET,
            )}
          >
            {label}
          </a>
        ))}
        {permission && (
          <Button
            variant="outline"
            className={TARGET}
            disabled={pending}
            onClick={() => {
              setNote(null)
              run(
                () => checkWorkflowPermissionAction({ repositoryId: repoId }),
                ({ allowed }) => {
                  if (!allowed) setNote(BLOCK.permission.stillMissing)
                  router.refresh()
                },
              )
            }}
          >
            {BLOCK.permission.again}
          </Button>
        )}
        {again && seen && (
          <Button
            variant="outline"
            className={TARGET}
            disabled={pending}
            onClick={() =>
              run(() =>
                mergePullAction({
                  repoId,
                  number: seen.number,
                  head: seen.head,
                  base: seen.base,
                  fix: true,
                }),
              )
            }
          >
            {MERGE.retry}
          </Button>
        )}
        {runId && (
          <Button
            variant="destructive-soft"
            className={TARGET}
            disabled={pending}
            onClick={() => run(() => cancelPullMergeAction({ runId }))}
          >
            {MERGE.cancel}
          </Button>
        )}
      </div>
      {block.code === "switched_off" && (
        <div>
          <p>{block.steps[0]?.text}</p>
          <Link
            href={paths.workflowSwitch(repoId)}
            className="text-primary inline-flex min-h-11 items-center font-medium hover:underline md:min-h-8"
          >
            {BLOCK.switchedOff.link}
          </Link>
        </div>
      )}
      <FormNote message={note} />
      <FormError error={error} />
    </section>
  )
}
