"use client"

import { Button } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input, Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import { ConfirmButton } from "@/components/admin/confirm-button"
import { useAction } from "@/components/admin/use-action"
import { CardList } from "@/components/shared/card-list"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  confirmTrustedRequesterAction,
  proposeTrustedRequesterAction,
  removeTrustedRequesterAction,
} from "@/lib/actions/trust"
import { trustCopy as words } from "@/lib/strings/trust"

type Entry = {
  id: string
  githubId: string
  login: string
  label: string
  avatarUrl: string | null
  accountCreatedAt: string | null
  appName: string | null
  allApps: boolean
  dailyCap: number
  status: "proposed" | "trusted" | "removed"
  proposedBy: string
  proposedThroughAgent: boolean
  confirmedBy: string | null
  confirmedAt: string | null
  removedBy: string | null
  removedAt: string | null
}

const appliesTo = (entry: Entry) =>
  entry.allApps ? words.allApps : (entry.appName ?? words.removedApp)

function Person({ entry }: { entry: Entry }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2 break-all">
      {entry.avatarUrl && (
        // The forge's picture of the account, so the admin sees who it is.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={entry.avatarUrl}
          alt=""
          width={32}
          height={32}
          referrerPolicy="no-referrer"
          className="rounded-full"
        />
      )}
      @{entry.login}
      {entry.label && <Pill>{entry.label}</Pill>}
    </span>
  )
}

export function TrustedRequesters({
  entries,
  seen,
  apps,
}: {
  entries: Entry[]
  seen: { githubId: string; login: string }[]
  apps: { slug: string; name: string }[]
}) {
  const propose = useAction(proposeTrustedRequesterAction)
  const confirm = useAction(confirmTrustedRequesterAction)
  const remove = useAction(removeTrustedRequesterAction)
  const of = (status: Entry["status"]) =>
    entries.filter((entry) => entry.status === status)
  const waiting = of("proposed")
  const removed = of("removed")

  return (
    <>
      {waiting.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2>{words.waiting}</h2>
          <p className="text-muted-foreground text-sm">{words.waitingHint}</p>
          <ul className="flex flex-col gap-2">
            {waiting.map((entry) => (
              <li
                key={entry.id}
                className="border-warning bg-card rounded-card flex flex-col gap-2 border p-4"
              >
                <p className="font-semibold">
                  <Person entry={entry} />
                </p>
                <dl className="flex flex-col gap-1">
                  {[
                    [words.columns.id, entry.githubId],
                    [
                      words.columns.created,
                      entry.accountCreatedAt?.slice(0, 10) ?? "—",
                    ],
                    [words.columns.app, appliesTo(entry)],
                    [words.columns.cap, entry.dailyCap],
                    [
                      words.columns.proposed,
                      entry.proposedThroughAgent
                        ? words.throughAgent(entry.proposedBy)
                        : entry.proposedBy,
                    ],
                  ].map(([term, value]) => (
                    <div key={term} className="flex gap-2">
                      <dt className="text-muted-foreground shrink-0">{term}</dt>
                      <dd className="min-w-0 break-all">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-muted-foreground text-sm">{words.fromNow}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="lg"
                    className="min-h-11"
                    disabled={confirm.pending}
                    onClick={() => confirm.run({ id: entry.id })}
                  >
                    {words.confirm}
                  </Button>
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    className="min-h-11"
                    disabled={remove.pending}
                    onClick={() => remove.run({ id: entry.id })}
                  >
                    {words.discard}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <FormError error={confirm.error?.error} />
        </section>
      )}

      <section className="flex flex-col gap-2">
        <h2>{words.list}</h2>
        <CardList
          rows={of("trusted")}
          rowKey={(entry) => entry.id}
          empty={<p>{words.empty}</p>}
          columns={[
            {
              header: words.columns.person,
              cell: (entry) => <Person entry={entry} />,
            },
            { header: words.columns.id, cell: (entry) => entry.githubId },
            { header: words.columns.app, cell: appliesTo },
            { header: words.columns.cap, cell: (entry) => entry.dailyCap },
            {
              header: words.columns.added,
              cell: (entry) =>
                entry.confirmedAt && (
                  <>
                    <RelativeTime date={entry.confirmedAt} />{" "}
                    {words.by(entry.confirmedBy ?? "")}
                  </>
                ),
            },
            {
              header: "",
              cell: (entry) => (
                <span className="[&_button]:min-h-11">
                  <ConfirmButton
                    label={words.remove}
                    disabled={remove.pending}
                    onConfirm={() => remove.run({ id: entry.id })}
                  />
                </span>
              ),
            },
          ]}
        />
        <FormError error={remove.error?.error} />
      </section>

      <Disclosure
        title={words.propose}
        defaultOpen={of("trusted").length === 0 || Boolean(propose.error)}
      >
        <form
          className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-start"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            propose.run(
              {
                login: String(data.get("login") ?? ""),
                label: String(data.get("label") ?? "") || undefined,
                app: String(data.get("app") ?? "") || undefined,
                dailyCap: Number(data.get("cap") || 5),
              },
              () => form.reset(),
            )
          }}
        >
          <Field
            label={words.login}
            htmlFor="trust-login"
            className="md:flex-1"
          >
            <Input
              id="trust-login"
              name="login"
              required
              autoCapitalize="none"
              autoCorrect="off"
              className="h-11"
            />
          </Field>
          <Field
            label={words.label}
            htmlFor="trust-label"
            className="md:flex-1"
          >
            <Input
              id="trust-label"
              name="label"
              maxLength={40}
              aria-describedby="trust-label-hint"
              className="h-11"
            />
            <p id="trust-label-hint" className="text-muted-foreground text-xs">
              {words.labelHint}
            </p>
          </Field>
          <Field label={words.app} htmlFor="trust-app">
            <Select id="trust-app" name="app" className="h-11">
              <option value="">{words.allApps}</option>
              {apps.map((app) => (
                <option key={app.slug} value={app.slug}>
                  {app.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={words.cap} htmlFor="trust-cap">
            <Input
              id="trust-cap"
              name="cap"
              type="number"
              min={1}
              max={100}
              defaultValue={5}
              className="h-11 md:w-24"
            />
          </Field>
          <Button
            type="submit"
            size="lg"
            className="min-h-11 md:mt-5"
            disabled={propose.pending}
          >
            {propose.pending ? words.lookingUp : words.lookUp}
          </Button>
          <div className="md:w-full">
            <FormError error={propose.error?.error} />
          </div>
        </form>
      </Disclosure>

      {seen.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2>{words.seen}</h2>
          <p className="text-muted-foreground text-sm">{words.seenHint}</p>
          <ul className="flex flex-col gap-2">
            {seen.map((row) => (
              <li
                key={row.githubId}
                className="border-border bg-card rounded-card flex items-center justify-between gap-2 border p-3"
              >
                <span className="min-w-0 break-all">@{row.login}</span>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={propose.pending}
                  onClick={() =>
                    propose.run({ login: row.login, githubId: row.githubId })
                  }
                >
                  {words.add}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {removed.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2>{words.history}</h2>
          <CardList
            rows={removed}
            rowKey={(entry) => entry.id}
            columns={[
              {
                header: words.columns.person,
                cell: (entry) => <Person entry={entry} />,
              },
              { header: words.columns.id, cell: (entry) => entry.githubId },
              { header: words.columns.app, cell: appliesTo },
              {
                header: words.columns.added,
                cell: (entry) =>
                  entry.confirmedAt ? (
                    <>
                      <RelativeTime date={entry.confirmedAt} />{" "}
                      {words.by(entry.confirmedBy ?? "")}
                    </>
                  ) : (
                    "—"
                  ),
              },
              {
                header: words.columns.removed,
                cell: (entry) =>
                  entry.removedAt && (
                    <>
                      <RelativeTime date={entry.removedAt} />{" "}
                      {words.by(entry.removedBy ?? "")}
                    </>
                  ),
              },
            ]}
          />
        </section>
      )}
    </>
  )
}
