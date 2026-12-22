"use client"

import { cn } from "@kaperkunde/ui/cn"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useEffect, useRef, useState, type KeyboardEvent } from "react"

import { listAvailableRepositoriesAction } from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

type Loaded = Extract<
  Awaited<ReturnType<typeof listAvailableRepositoriesAction>>,
  { status: "ok" }
>
type Repository = Loaded["repositories"][number]

type List =
  | { state: "loading" }
  | { state: "failed"; reason: string }
  | ({ state: "loaded" } & Pick<
      Loaded,
      "repositories" | "truncated" | "accessUrl"
    >)

const ID = "forge-repository"
const LIST = `${ID}-list`
const NOTE = `${ID}-note`

/**
 * The repository to link: a combobox over what the connection reaches. It is
 * a plain text field while that loads and when it cannot, so linking is never
 * blocked; the server checks whatever is submitted.
 */
export function RepositoryField({
  appId,
  connectionId,
}: {
  appId?: string
  connectionId: string
}) {
  const [list, setList] = useState<List>({ state: "loading" })
  const [value, setValue] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<string>()
  const popup = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let stale = false
    const failed: List = {
      state: "failed",
      reason: forgeCopy.repositoryListError,
    }
    listAvailableRepositoriesAction({ connectionId })
      .then((result): List => {
        if (result.status === "ok") return { state: "loaded", ...result }
        return result.status === "error"
          ? { state: "failed", reason: result.error }
          : failed
      })
      .catch(() => failed)
      .then((next) => {
        if (!stale) setList(next)
      })
    return () => {
      stale = true
    }
  }, [connectionId])

  const all = list.state === "loaded" ? list.repositories : []
  const combo = all.length > 0
  const query = value.trim().toLowerCase()

  /** The organization's copy of it, reached through this account. */
  const addedAs = (row: Repository) =>
    row.added.find((copy) => copy.sameConnection)
  /** Already where it would go: not to be picked. */
  const taken = (row: Repository) => {
    const copy = addedAs(row)
    if (!copy) return false
    return appId === undefined || copy.apps.some((app) => app.id === appId)
  }
  const chosen = all.find((row) => row.fullName.toLowerCase() === query)

  // A picked name shows the whole list again.
  const matches = all.some((row) => row.fullName.toLowerCase() === query)
    ? all
    : all.filter((row) => row.fullName.toLowerCase().includes(query))
  const pickable = matches.filter((row) => !taken(row))
  const expanded = combo && open
  const current = expanded
    ? pickable.find((row) => row.fullName === active)
    : undefined
  const optionId = (row: Repository) => `${LIST}-${row.fullName}`

  // Low on a phone the list would open under the bottom bar.
  useEffect(() => {
    if (expanded) popup.current?.scrollIntoView({ block: "nearest" })
  }, [expanded])

  function highlight(row: Repository | undefined) {
    setActive(row?.fullName)
    if (!row) return
    // After the list is drawn, when this call is the one that opens it.
    requestAnimationFrame(() =>
      document
        .getElementById(optionId(row))
        ?.scrollIntoView({ block: "nearest" }),
    )
  }

  function pick(row: Repository) {
    setValue(row.fullName)
    setOpen(false)
    setActive(undefined)
  }

  function type(next: string) {
    setValue(next)
    setOpen(true)
    const typed = next.trim().toLowerCase()
    // With a cut-off list the typed name may be one that is not in it, so
    // Enter must not swap it for a listed one.
    const first =
      list.state === "loaded" && !list.truncated && typed
        ? all.find(
            (row) => !taken(row) && row.fullName.toLowerCase().includes(typed),
          )
        : undefined
    highlight(first)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!combo || event.nativeEvent.isComposing) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      setOpen(true)
      const step = event.key === "ArrowDown" ? 1 : -1
      const at = current ? pickable.indexOf(current) : step > 0 ? -1 : 0
      highlight(pickable[(at + step + pickable.length) % pickable.length])
    } else if (event.key === "Enter" && current) {
      event.preventDefault()
      pick(current)
    } else if (event.key === "Escape") {
      event.preventDefault()
      if (expanded) setOpen(false)
      else setValue("")
      setActive(undefined)
    }
  }

  const note =
    list.state === "loading"
      ? forgeCopy.repositoryLoading
      : list.state === "failed"
        ? forgeCopy.repositoryFailed(list.reason)
        : !combo
          ? forgeCopy.repositoryNone
          : list.truncated
            ? forgeCopy.repositoryCutOff
            : null

  return (
    <div className="flex flex-col gap-1.5">
      <Field label={forgeCopy.repository} htmlFor={ID}>
        <div className="relative">
          <Input
            id={ID}
            name="repository"
            className="min-h-11"
            placeholder={
              combo
                ? forgeCopy.repositorySearch
                : forgeCopy.repositoryPlaceholder
            }
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            required
            value={value}
            aria-describedby={note ? NOTE : undefined}
            {...(combo && {
              role: "combobox",
              "aria-autocomplete": "list" as const,
              "aria-expanded": expanded,
              "aria-controls": LIST,
              "aria-activedescendant": current ? optionId(current) : undefined,
            })}
            onChange={(event) => type(event.target.value)}
            onClick={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={onKeyDown}
          />
          {combo && (
            <div
              ref={popup}
              className={cn(
                "border-border bg-popover text-popover-foreground shadow-popover absolute inset-x-0 top-full z-20 mt-1 max-h-64 scroll-mb-24 overflow-y-auto rounded-lg border p-1",
                !expanded && "hidden",
              )}
              // The field keeps the focus, so the list stays open.
              onMouseDown={(event) => event.preventDefault()}
            >
              <ul id={LIST} role="listbox" aria-label={forgeCopy.repositories}>
                {matches.map((row) => {
                  const off = taken(row)
                  const apps = addedAs(row)?.apps ?? []
                  return (
                    <li
                      key={row.fullName}
                      id={optionId(row)}
                      role="option"
                      aria-selected={row === current}
                      aria-disabled={off ? true : undefined}
                      className={cn(
                        "flex min-h-11 items-center justify-between gap-3 rounded-md px-3 py-1",
                        !off && "hover:bg-row-hover cursor-pointer",
                        off && "text-muted-foreground",
                        row === current && "bg-accent text-accent-foreground",
                      )}
                      onClick={() => !off && pick(row)}
                    >
                      <span className="min-w-0 break-all">{row.fullName}</span>
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {!addedAs(row)
                          ? row.private && forgeCopy.repositoryPrivate
                          : off || apps.length === 0
                            ? forgeCopy.repositoryAdded
                            : forgeCopy.repositoryUsedBy(
                                apps.map((app) => app.slug).join(", "),
                              )}
                      </span>
                    </li>
                  )
                })}
              </ul>
              {matches.length === 0 && (
                <p role="status" className="text-muted-foreground px-3 py-3">
                  {forgeCopy.repositoryNoMatch}
                </p>
              )}
            </div>
          )}
        </div>
      </Field>
      <input
        type="hidden"
        name="repositoryId"
        value={
          chosen && !taken(chosen) ? (addedAs(chosen)?.repositoryId ?? "") : ""
        }
      />
      {note && (
        <p id={NOTE} role="status" className="text-muted-foreground text-xs">
          {note}
        </p>
      )}
      {list.state === "loaded" && list.accessUrl && (
        <p className="text-muted-foreground text-xs">
          {forgeCopy.repositoryMissing}{" "}
          <a
            href={list.accessUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-foreground inline-flex min-h-11 items-center underline underline-offset-4"
          >
            {forgeCopy.repositoryAccess}
          </a>
        </p>
      )}
    </div>
  )
}
