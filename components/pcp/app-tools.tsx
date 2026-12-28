"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SwitchRow } from "@kaperkunde/ui/switch"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { useRun } from "@/components/review/use-run"
import {
  allowFixerToolAction,
  restrictFixerToolsAction,
  turnFixerToolsOnAction,
} from "@/lib/actions/pcp"
import { PCP } from "@/lib/strings/pcp"

/** Whether an app's fixers may ask, and the tools that run without. */
export function AppTools({
  app,
  enabled,
  allowedTools,
}: {
  app: string
  enabled: boolean
  allowedTools: string[]
}) {
  const id = useId()
  const router = useRouter()
  const [tool, setTool] = useState("")
  const { pending, error, run } = useRun()
  const refresh = () => router.refresh()
  return (
    <>
      <SwitchRow
        id={`${id}-on`}
        label={PCP.appSwitch}
        description={PCP.appHint}
        checked={enabled}
        disabled={pending}
        onChange={(event) =>
          event.target.checked
            ? run(() => turnFixerToolsOnAction({ app }), refresh)
            : run(() => restrictFixerToolsAction({ app, off: true }), refresh)
        }
      />
      {enabled && (
        <>
          <div>
            <h3>{PCP.allowed}</h3>
            <p className="text-muted-foreground text-sm">{PCP.allowedHint}</p>
          </div>
          {allowedTools.length === 0 ? (
            <p className="text-sm">{PCP.noneAllowed}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {allowedTools.map((name) => (
                <li
                  key={name}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="min-w-0 font-mono text-sm wrap-anywhere">
                    {name}
                  </span>
                  <Button
                    variant="outline"
                    className="min-h-11"
                    aria-label={`${PCP.remove} ${name}`}
                    disabled={pending}
                    onClick={() =>
                      run(
                        () => restrictFixerToolsAction({ app, remove: name }),
                        refresh,
                      )
                    }
                  >
                    {PCP.remove}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              run(
                () => allowFixerToolAction({ app, tool }),
                () => {
                  setTool("")
                  refresh()
                },
              )
            }}
          >
            <Field label={PCP.add} htmlFor={id}>
              <Input
                id={id}
                className="min-h-11"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={PCP.addHint}
                required
                value={tool}
                onChange={(event) => setTool(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              variant="outline"
              className="min-h-11 self-start"
              disabled={pending}
            >
              {PCP.addButton}
            </Button>
          </form>
        </>
      )}
      <FormError error={error} />
    </>
  )
}
