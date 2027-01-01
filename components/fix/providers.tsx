"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input, Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SwitchRow } from "@kaperkunde/ui/switch"
import { ArrowDown, ArrowUp } from "lucide-react"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  allowFixerProviderAction,
  connectFixerProviderAction,
  disconnectFixerProviderAction,
  makeFixerEnvironmentAction,
  discardFixerProposalAction,
  setFixerChoiceAction,
  updateFixerProviderAction,
} from "@/lib/actions/fix"
import { FIXER } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"

import { FIXER_TONE } from "./fixer-line"
import { FixerSignIn } from "./fixer-sign-in"

export type ProviderRow = {
  id: string
  name: string
  install: boolean
  enabled: boolean
  privateRepos: boolean
  uncapped: boolean
  maxPercent: number
  signsIn: boolean
  state: keyof typeof FIXER.state
  detail: string | null
  checkedAt: string | null
  loginUrl: string | null
  usage: {
    percent: number
    resetsAt: string | null
    extra: boolean
    budget: boolean
  } | null
  limited: { triesAt: string | null } | null
  cutOff: {
    environment: string | null
    host: string
    triesAt: string | null
  }[]
  environmentOffer: {
    host: string
    repos: { id: string; name: string; replaces: string | null }[]
    later: number
  } | null
}

export type ProposalRow = {
  id: string
  url: string
  provider: string | null
  proposedBy: string
  throughAgent: boolean
  problem: keyof typeof FIXERS.problems | null
}

const FIVES = Array.from({ length: 20 }, (_, index) => (index + 1) * 5)

/** Where fixes run, and which one a new run gets. */
export function Providers({
  providers,
  proposals,
  choice,
}: {
  providers: ProviderRow[]
  proposals: ProposalRow[]
  choice: "automatic" | "order"
}) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const id = useId()
  const several = providers.length > 1
  const order = providers.map((one) => one.id)
  const swap = (at: number) =>
    run(
      () =>
        setFixerChoiceAction({
          order: order.with(at, order[at + 1]!).with(at + 1, order[at]!),
        }),
      () => router.refresh(),
    )

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <h2>{FIXERS.title}</h2>
        {providers.length === 0 && <p>{FIXERS.none}</p>}
        {several && (
          <Field
            label={FIXERS.choice}
            htmlFor={id}
            hint={FIXERS.choices[choice].hint}
          >
            <Select
              id={id}
              className="min-h-11"
              value={choice}
              disabled={pending}
              onChange={(event) => {
                const next = event.target.value as typeof choice
                run(
                  () => setFixerChoiceAction({ choice: next }),
                  () => router.refresh(),
                )
              }}
            >
              <option value="automatic">{FIXERS.choices.automatic.name}</option>
              <option value="order">{FIXERS.choices.order.name}</option>
            </Select>
          </Field>
        )}
        <FormError error={error} />
        <ol className="flex flex-col gap-4">
          {providers.map((one, index) => (
            <li
              key={one.id}
              className="flex flex-col gap-3 border-t pt-4 first:border-t-0 first:pt-0"
            >
              <Provider
                provider={one}
                settings={several || !one.install}
                inOrder={choice === "order"}
                place={several && choice === "order" ? index + 1 : null}
              >
                {several && choice === "order" && (
                  <span className="ml-auto flex gap-2">
                    <Button
                      variant="outline"
                      className="size-11"
                      aria-label={FIXERS.up(one.name)}
                      disabled={pending || index === 0}
                      onClick={() => swap(index - 1)}
                    >
                      <ArrowUp aria-hidden />
                    </Button>
                    <Button
                      variant="outline"
                      className="size-11"
                      aria-label={FIXERS.down(one.name)}
                      disabled={pending || index === providers.length - 1}
                      onClick={() => swap(index)}
                    >
                      <ArrowDown aria-hidden />
                    </Button>
                  </span>
                )}
              </Provider>
            </li>
          ))}
        </ol>
        {proposals.length > 0 && (
          <section className="flex flex-col gap-3 border-t pt-4">
            <h3>{FIXERS.proposedTitle}</h3>
            <p className="text-muted-foreground text-sm">
              {FIXERS.proposedHint}
            </p>
            <ul className="flex flex-col gap-3">
              {proposals.map((one) => (
                <li
                  key={one.id}
                  className="border-warning rounded-card flex flex-col gap-3 border p-4"
                >
                  <Proposal proposal={one} />
                </li>
              ))}
            </ul>
          </section>
        )}
        <Disclosure title={FIXERS.connectTitle}>
          <Connect />
        </Disclosure>
      </CardContent>
    </Card>
  )
}

function Provider({
  provider,
  settings,
  inOrder,
  place,
  children,
}: {
  provider: ProviderRow
  settings: boolean
  inOrder: boolean
  place: number | null
  children?: React.ReactNode
}) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const [made, setMade] = useState<string | null>(null)
  const { usage, limited } = provider
  const { id } = provider
  const use = (enabled: boolean) =>
    run(
      () => updateFixerProviderAction({ provider: id, enabled }),
      () => router.refresh(),
    )
  const allow = (what: "privateRepos" | "uncapped", on: boolean) =>
    run(
      () =>
        on
          ? allowFixerProviderAction({ provider: id, allow: what })
          : updateFixerProviderAction({ provider: id, [what]: false }),
      () => router.refresh(),
    )

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="wrap-anywhere">
          {place === null ? provider.name : `${place}. ${provider.name}`}
        </h3>
        {provider.enabled ? (
          <Pill tone={FIXER_TONE[provider.state]}>
            {FIXER.state[provider.state]}
          </Pill>
        ) : (
          <Pill tone="neutral">{FIXERS.off}</Pill>
        )}
        {limited && <Pill tone="warning">{FIXERS.limited}</Pill>}
        {children}
      </div>
      <div className="text-muted-foreground flex flex-col gap-1 text-sm">
        {provider.detail && <p className="wrap-anywhere">{provider.detail}</p>}
        <p>
          {usage
            ? FIXERS.used(usage.percent, usage.budget)
            : FIXERS.noUsage(provider.uncapped)}
        </p>
        {provider.checkedAt && (
          <p>
            {FIXER.checked} <RelativeTime date={provider.checkedAt} />
          </p>
        )}
      </div>
      {provider.cutOff.length > 0 && (
        <CutOff
          rows={provider.cutOff}
          pending={pending}
          onTry={() =>
            run(
              () => updateFixerProviderAction({ provider: id, tryKey: true }),
              () => router.refresh(),
            )
          }
        />
      )}
      {provider.environmentOffer && (
        <EnvironmentOffer
          offer={provider.environmentOffer}
          open={provider.cutOff.length > 0}
          provider={id}
          onMade={(said) => {
            setMade(said)
            router.refresh()
          }}
        />
      )}
      <FormNote message={made} />
      {provider.signsIn && provider.state !== "unreachable" && (
        <FixerSignIn
          provider={provider.id}
          signedIn={provider.state === "ready"}
          loginUrl={provider.loginUrl}
        />
      )}
      {inOrder && usage && (
        <Field label={FIXERS.max} htmlFor={`max-${id}`} hint={FIXERS.maxHint}>
          <Select
            id={`max-${id}`}
            className="min-h-11"
            value={provider.maxPercent}
            disabled={pending}
            onChange={(event) => {
              const maxPercent = Number(event.target.value)
              run(
                () => updateFixerProviderAction({ provider: id, maxPercent }),
                () => router.refresh(),
              )
            }}
          >
            {/* An agent can set one between. */}
            {[...new Set([...FIVES, provider.maxPercent])]
              .toSorted((a, b) => a - b)
              .map((percent) => (
                <option key={percent} value={percent}>
                  {percent}%
                </option>
              ))}
          </Select>
        </Field>
      )}
      {settings && (
        <>
          <SwitchRow
            id={`use-${provider.id}`}
            label={FIXERS.use}
            checked={provider.enabled}
            disabled={pending}
            onChange={(event) => use(event.target.checked)}
          />
          <SwitchRow
            id={`private-${provider.id}`}
            label={FIXERS.private}
            description={FIXERS.privateHint}
            checked={provider.privateRepos}
            disabled={pending}
            onChange={(event) => allow("privateRepos", event.target.checked)}
          />
          {!usage && (
            <SwitchRow
              id={`uncapped-${provider.id}`}
              label={FIXERS.uncapped}
              description={FIXERS.uncappedHint}
              checked={provider.uncapped}
              disabled={pending}
              onChange={(event) => allow("uncapped", event.target.checked)}
            />
          )}
        </>
      )}
      {!provider.install && (
        <Button
          variant="destructive-soft"
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={() => {
            if (!window.confirm(FIXERS.disconnectConfirm(provider.name))) return
            run(
              () => disconnectFixerProviderAction({ provider: provider.id }),
              () => router.refresh(),
            )
          }}
        >
          {FIXERS.disconnect}
        </Button>
      )}
      <FormError error={error} />
    </>
  )
}

/** Its sessions do not get their key, and what to allow for that. */
function CutOff({
  rows,
  pending,
  onTry,
}: {
  rows: ProviderRow["cutOff"]
  pending: boolean
  onTry: () => void
}) {
  const words = FIXERS.cutOff
  const waits = rows.some(({ triesAt }) => triesAt !== null)
  return (
    <section className="border-warning rounded-card flex flex-col gap-2 border p-4 text-sm">
      <h4 className="font-medium">{words.title}</h4>
      {rows.map(({ environment }) => (
        <p key={environment ?? ""} className="wrap-anywhere">
          {words.what(environment)}
        </p>
      ))}
      <p className="wrap-anywhere">{words.fix(rows[0]!.host)}</p>
      <p>{words.codex}</p>
      {rows.some(({ environment }) => environment === null) && (
        <p>{words.own}</p>
      )}
      <p className="text-muted-foreground">
        {waits ? words.tries : words.nextTries}
      </p>
      {waits && (
        <Button
          variant="outline"
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={onTry}
        >
          {words.button}
        </Button>
      )}
    </section>
  )
}

/** What the provider would make, and the one yes it takes. */
function EnvironmentOffer({
  offer: { host, repos, later },
  open,
  provider,
  onMade,
}: {
  offer: NonNullable<ProviderRow["environmentOffer"]>
  open: boolean
  provider: string
  onMade: (said: string) => void
}) {
  const { pending, error, run } = useRun()
  const words = FIXERS.environment
  return (
    <Disclosure title={words.title} defaultOpen={open}>
      <div className="flex flex-col gap-2 text-sm">
        <p className="wrap-anywhere">{words.what(host)}</p>
        <p>{words.repos}</p>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {repos.map(({ id, name, replaces }) => (
            <li key={id} className="wrap-anywhere">
              {name}{" "}
              <span className="text-muted-foreground">
                {words.replaces(replaces)}
              </span>
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground">{words.setup}</p>
        {later > 0 && (
          <p className="text-muted-foreground">{words.later(later)}</p>
        )}
        <Button
          className={`${TARGET} h-auto self-start wrap-anywhere whitespace-normal`}
          disabled={pending}
          onClick={() =>
            run(
              () =>
                makeFixerEnvironmentAction({
                  provider,
                  host,
                  repos: repos.map(({ id }) => id),
                }),
              (made) =>
                onMade(
                  [
                    words.made(made.environment, made.repos),
                    made.note && words.said(made.note),
                  ]
                    .filter(Boolean)
                    .join(" "),
                ),
            )
          }
        >
          {pending ? words.making : words.button(host)}
        </Button>
        <FormError error={error} />
      </div>
    </Disclosure>
  )
}

export function Proposal({
  proposal,
  onDone,
}: {
  proposal: ProposalRow
  /** `name`: of the one that is connected now. Null: discarded. */
  onDone?: (name: string | null) => void
}) {
  const router = useRouter()
  const { pending, error, run } = useRun()

  return (
    <>
      <p className="font-mono text-sm break-all">{proposal.url}</p>
      <div className="text-muted-foreground flex flex-col gap-1 text-sm">
        <p>{FIXERS.proposedBy(proposal.proposedBy, proposal.throughAgent)}</p>
        {proposal.provider && <p>{FIXERS.reconnects}</p>}
        {proposal.problem && (
          <p>{FIXERS.lastTry(FIXERS.problems[proposal.problem])}</p>
        )}
      </div>
      <Connect
        to={proposal.url}
        again={proposal.provider !== null}
        onDone={onDone}
      />
      <Button
        variant="outline"
        className={`${TARGET} self-start`}
        disabled={pending}
        onClick={() =>
          run(
            () => discardFixerProposalAction({ proposal: proposal.id }),
            () => {
              onDone?.(null)
              router.refresh()
            },
          )
        }
      >
        {FIXERS.discard}
      </Button>
      <FormError error={error} />
    </>
  )
}

/**
 * `to`: the address that was proposed. Only its token is asked for, and whether
 * a new one is used at once; one connected `again` keeps its settings.
 */
function Connect({
  to,
  again = false,
  onDone,
}: {
  to?: string
  again?: boolean
  onDone?: (name: string) => void
}) {
  const router = useRouter()
  const { pending, error, run } = useRun()
  const id = useId()
  const [typed, setUrl] = useState("")
  const url = to ?? typed
  const [token, setToken] = useState("")
  const [enabled, setEnabled] = useState(to === undefined)

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        run(
          () => connectFixerProviderAction({ url, token, enabled }),
          ({ name }) => {
            onDone?.(name)
            setUrl("")
            setToken("")
            router.refresh()
          },
        )
      }}
    >
      {to === undefined && (
        <>
          <p className="text-muted-foreground text-sm">{FIXERS.connectHint}</p>
          <Field label={FIXERS.url} htmlFor={`${id}-url`}>
            <Input
              id={`${id}-url`}
              className="min-h-11"
              type="url"
              placeholder="https://sessions.example.org/mcp"
              autoComplete="off"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </Field>
        </>
      )}
      <Field label={FIXERS.token} htmlFor={`${id}-token`}>
        <Input
          id={`${id}-token`}
          className="min-h-11 font-mono"
          type="password"
          autoComplete="off"
          required
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </Field>
      {!again && (
        <SwitchRow
          id={`${id}-use`}
          label={FIXERS.use}
          description={enabled ? undefined : FIXERS.staged}
          checked={enabled}
          disabled={pending}
          onChange={(event) => setEnabled(event.target.checked)}
        />
      )}
      <FormError error={error} />
      <Button
        type="submit"
        className={`${TARGET} self-start`}
        disabled={pending}
      >
        {pending ? FIXERS.connecting : FIXERS.connect}
      </Button>
    </form>
  )
}
