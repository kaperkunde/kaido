import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { FIXERS } from "@/lib/strings/fixers"

import { ConnectRequest } from "./connect-request"
import { Providers } from "./providers"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }))
vi.mock("@/lib/actions/fix", () => ({}))
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))

it("shows a proposal's address as it is and asks only for the token", () => {
  const url = "https://sessions.example.org/mcp"
  const show = (
    proposals: React.ComponentProps<typeof Providers>["proposals"],
  ) =>
    renderToStaticMarkup(
      <Providers providers={[]} proposals={proposals} choice="automatic" />,
    )
  const html = show([
    {
      id: "p",
      url,
      provider: null,
      proposedBy: "Sam",
      throughAgent: true,
      problem: "unreachable",
    },
  ])
  const card = html.slice(html.indexOf("<li"), html.indexOf("</li>"))
  expect(card).toContain(`>${url}</p>`)
  expect(card).toContain("Proposed by an agent of Sam")
  expect(card).toContain(FIXERS.problems.unreachable)
  expect(card).toContain('type="password"')
  expect(card).not.toContain('type="url"')
  expect(show([])).not.toContain(FIXERS.proposedTitle)
})

it("answers one request on a page of its own, turned off at first", () => {
  const request = {
    id: "p",
    url: "https://sessions.example.org/mcp",
    provider: null,
    proposedBy: "Sam",
    throughAgent: true,
    problem: null,
  }
  const show = (proposal: typeof request | null) =>
    renderToStaticMarkup(<ConnectRequest proposal={proposal} />)
  const html = show(request)
  expect(html).toContain(request.url)
  expect(html).toContain('type="password"')
  expect(html).toContain(FIXERS.staged)
  // One that is connected keeps its settings: they are not asked for.
  const again = renderToStaticMarkup(
    <ConnectRequest proposal={{ ...request, provider: "x" }} />,
  )
  expect(again).toContain(FIXERS.reconnects)
  expect(again).not.toContain(FIXERS.use)
  expect(show(null)).toContain(FIXERS.request.over)
  expect(show(null)).not.toContain("<form")
})

it("asks for a maximum only in order, of one that shows its usage", () => {
  const provider = {
    id: "a",
    name: "First",
    install: true,
    enabled: true,
    privateRepos: true,
    uncapped: true,
    maxPercent: 87,
    signsIn: false,
    state: "ready" as const,
    detail: null,
    checkedAt: null,
    loginUrl: null,
    usage: { percent: 10, resetsAt: null, extra: false, budget: false },
    limited: null,
    cutOff: [],
    environmentOffer: null,
  }
  const show = (
    choice: "automatic" | "order",
    usage: typeof provider.usage | null = provider.usage,
  ) =>
    renderToStaticMarkup(
      <Providers
        providers={[{ ...provider, usage }]}
        proposals={[]}
        choice={choice}
      />,
    )
  expect(show("order")).toContain('<option value="87" selected="">87%</option>')
  expect(show("automatic")).not.toContain(FIXERS.max)
  expect(show("order", null)).not.toContain(FIXERS.max)
})

it("says what to allow where sessions do not reach Kaido", () => {
  const provider: React.ComponentProps<typeof Providers>["providers"][number] =
    {
      id: "a",
      name: "First",
      install: true,
      enabled: true,
      privateRepos: true,
      uncapped: true,
      maxPercent: 90,
      signsIn: false,
      state: "ready",
      detail: null,
      checkedAt: null,
      loginUrl: null,
      usage: null,
      limited: null,
      cutOff: [],
      environmentOffer: null,
    }
  const show = (cutOff: typeof provider.cutOff) =>
    renderToStaticMarkup(
      <Providers
        providers={[{ ...provider, cutOff }]}
        proposals={[]}
        choice="automatic"
      />,
    )
  const row = { host: "kaido.example", triesAt: "2027-01-02T00:00:00.000Z" }
  const html = show([{ ...row, environment: null }])
  expect(html).toContain(FIXERS.cutOff.fix("kaido.example"))
  expect(html).toContain("Codex Cloud")
  expect(html).toContain(FIXERS.cutOff.own)
  expect(html).toContain(FIXERS.cutOff.button)
  // One of its own can be changed, and once it tries there is nothing to press.
  const tries = show([{ ...row, environment: "env_1", triesAt: null }])
  expect(tries).toContain("env_1")
  expect(tries).not.toContain(FIXERS.cutOff.own)
  expect(tries).not.toContain(FIXERS.cutOff.button)
  expect(show([])).not.toContain(FIXERS.cutOff.title)
})

it("shows the host and the repositories before an environment is made", () => {
  const offer = {
    host: "kaido.example",
    repos: [
      { id: "r1", name: "acme/one", replaces: null },
      { id: "r2", name: "acme/two", replaces: "env_closed" },
    ],
    later: 1,
  }
  const show = (environmentOffer: typeof offer | null) =>
    renderToStaticMarkup(
      <Providers
        providers={[
          {
            id: "a",
            name: "First",
            install: true,
            enabled: true,
            privateRepos: true,
            uncapped: true,
            maxPercent: 90,
            signsIn: false,
            state: "ready",
            detail: null,
            checkedAt: null,
            loginUrl: null,
            usage: null,
            limited: null,
            cutOff: [],
            environmentOffer,
          },
        ]}
        proposals={[]}
        choice="automatic"
      />,
    )
  const html = show(offer)
  expect(html).toContain(FIXERS.environment.what("kaido.example"))
  expect(html).toContain(FIXERS.environment.button("kaido.example"))
  expect(html).toContain("acme/one")
  expect(html).toContain(FIXERS.environment.replaces("env_closed"))
  expect(html).toContain(FIXERS.environment.later(1))
  expect(show(null)).not.toContain(FIXERS.environment.title)
})
