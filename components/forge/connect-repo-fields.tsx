"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SegmentedControl } from "@kaperkunde/ui/segmented-control"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useState, useTransition } from "react"

import {
  addRepositoryAction,
  connectForgeAction,
  linkRepositoryAction,
} from "@/lib/actions/forge"
import { forgeCopy, forgeNames } from "@/lib/strings/forge"

import { RepositoryField } from "./repository-field"

type Provider = "github" | "forgejo"

type Props = {
  appId?: string
  returnTo?: string
  githubApp: boolean
  urlProblem: string | null
  connections: {
    id: string
    provider: Provider
    label: string
    repositories: number
  }[]
  installations: { id: string; account: string }[]
}

/** GitHub takes the App's manifest as a posted form. */
function postManifest(url: string, manifest: string) {
  const form = document.createElement("form")
  form.method = "post"
  form.action = url
  const input = document.createElement("input")
  input.type = "hidden"
  input.name = "manifest"
  input.value = manifest
  form.append(input)
  document.body.append(form)
  form.submit()
}

export function ConnectRepoFields({
  appId,
  returnTo,
  githubApp,
  urlProblem,
  connections,
  installations,
}: Props) {
  const router = useRouter()
  const pathname = usePathname()
  const outcome = useSearchParams().get("forge")
  const [provider, setProvider] = useState<Provider>("github")
  const [chosen, setChosen] = useState("")
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const [pending, start] = useTransition()

  const own = connections.filter((row) => row.provider === provider)
  const connectionId = own.some((row) => row.id === chosen)
    ? chosen
    : chosen === "new"
      ? ""
      : (own[0]?.id ?? "")
  const linkedCount = own.find((row) => row.id === connectionId)?.repositories

  function connect(input: {
    baseUrl?: string
    token?: string
    owner?: string
    installationId?: string
  }) {
    setError(undefined)
    start(async () => {
      const state = await connectForgeAction({
        provider,
        returnTo: returnTo ?? pathname,
        ...input,
      })
      if (state.status !== "ok") {
        if (state.status === "error") setError(state.error)
        return
      }
      if (state.step === "create_app" && state.url && state.manifest) {
        postManifest(state.url, state.manifest)
      } else if (state.step === "install" && state.url) {
        window.location.assign(state.url)
      } else {
        setChosen(state.connectionId ?? "")
        setNote(forgeCopy.connected)
        router.refresh()
      }
    })
  }

  function done() {
    if (returnTo && returnTo !== pathname) router.push(returnTo)
    else router.refresh()
  }

  /** A repository the organization already has is only linked to the app. */
  function add(repository: string, repositoryId?: string) {
    setError(undefined)
    setNote(undefined)
    start(async () => {
      if (appId && repositoryId) {
        const state = await linkRepositoryAction({ app: appId, repositoryId })
        if (state.status === "error") setError(state.error)
        if (state.status === "ok") done()
        return
      }
      const state = await addRepositoryAction({
        app: appId,
        connectionId,
        repository,
      })
      if (state.status !== "ok") {
        if (state.status === "error") setError(state.error)
        return
      }
      if (state.missing.length) {
        setNote(forgeCopy.accessMissing(state.missing))
      }
      done()
    })
  }

  const value = (form: FormData, name: string) =>
    String(form.get(name) ?? "").trim() || undefined

  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl<Provider>
        legend={forgeCopy.provider}
        value={provider}
        onValueChange={(next) => {
          setProvider(next)
          setChosen("")
          setError(undefined)
        }}
        options={[
          { value: "github", label: forgeNames.github },
          { value: "forgejo", label: forgeNames.forgejo },
        ]}
      />
      <p className="text-muted-foreground text-sm">
        {provider === "github" ? forgeCopy.githubHint : forgeCopy.forgejoHint}
      </p>
      <FormNote
        message={
          outcome === "connected"
            ? forgeCopy.connected
            : outcome === "requested"
              ? forgeCopy.requested
              : note
        }
      />

      {provider === "github" && !githubApp && (
        <form
          className="flex flex-col gap-3"
          action={(form) =>
            connect({
              baseUrl: value(form, "enterprise"),
              owner: value(form, "owner"),
            })
          }
        >
          <Field label={forgeCopy.owner} htmlFor="forge-owner">
            <Input id="forge-owner" name="owner" autoComplete="off" />
          </Field>
          <Field label={forgeCopy.enterprise} htmlFor="forge-enterprise">
            <Input
              id="forge-enterprise"
              name="enterprise"
              type="url"
              placeholder={forgeCopy.serverExample}
              autoComplete="off"
            />
          </Field>
          <FormError error={urlProblem} />
          <Button
            type="submit"
            className="min-h-11"
            disabled={pending || urlProblem !== null}
          >
            {forgeCopy.createApp}
          </Button>
          <p className="text-muted-foreground text-sm">
            {forgeCopy.createAppHint}
          </p>
        </form>
      )}

      {provider === "github" && githubApp && (
        <div className="flex flex-wrap gap-2">
          {installations.map((row) => (
            <Button
              key={row.id}
              variant="outline"
              className="min-h-11"
              disabled={pending}
              onClick={() => connect({ installationId: row.id })}
            >
              {forgeCopy.useInstallation(row.account)}
            </Button>
          ))}
          <Button
            variant={own.length ? "outline" : "default"}
            className="min-h-11"
            disabled={pending || urlProblem !== null}
            onClick={() => connect({})}
          >
            {forgeCopy.installApp}
          </Button>
          <FormError error={urlProblem} />
        </div>
      )}

      {own.length > 0 && (
        <Field label={forgeCopy.connection} htmlFor="forge-connection">
          <select
            id="forge-connection"
            className="border-input bg-field min-h-11 w-full rounded-lg border px-3"
            value={connectionId || "new"}
            onChange={(event) => setChosen(event.target.value)}
          >
            {own.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
            {provider === "forgejo" && (
              <option value="new">{forgeCopy.newConnection}</option>
            )}
          </select>
        </Field>
      )}

      {provider === "forgejo" && !connectionId && (
        <form
          className="flex flex-col gap-3"
          action={(form) =>
            connect({
              baseUrl: value(form, "baseUrl"),
              token: value(form, "token"),
            })
          }
        >
          <Field label={forgeCopy.baseUrl} htmlFor="forge-url">
            <Input
              id="forge-url"
              name="baseUrl"
              type="url"
              placeholder={forgeCopy.serverExample}
              required
            />
          </Field>
          <Field label={forgeCopy.token} htmlFor="forge-token">
            <Input
              id="forge-token"
              name="token"
              type="password"
              autoComplete="off"
              required
            />
          </Field>
          <p className="text-muted-foreground text-sm">{forgeCopy.tokenHint}</p>
          <Button type="submit" className="min-h-11" disabled={pending}>
            {forgeCopy.connect}
          </Button>
        </form>
      )}

      {connectionId && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const repository = value(data, "repository")
            if (repository) add(repository, value(data, "repositoryId"))
          }}
        >
          {/* Linking and unlinking change the count: the list is read anew. */}
          <RepositoryField
            key={`${connectionId}:${linkedCount}`}
            appId={appId}
            connectionId={connectionId}
          />
          <Button type="submit" className="min-h-11" disabled={pending}>
            {forgeCopy.link}
          </Button>
        </form>
      )}
      <FormError error={error} />
    </div>
  )
}
