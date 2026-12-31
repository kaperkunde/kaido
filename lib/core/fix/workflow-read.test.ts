import { describe, expect, it } from "vitest"

import { parseWorkflow, reachesOut, runsUnmerged } from "./workflow-read"

const CI = `on:
  pull_request:
jobs:
  test:
    timeout-minutes: 20.10
    steps:
      - run: pnpm test
`

describe("reading a workflow", () => {
  it("keeps every value as it was written", () => {
    expect(parseWorkflow(CI)).toMatchObject({
      on: { pull_request: "" },
      jobs: { test: { "timeout-minutes": "20.10" } },
    })
  })

  it("does not read a file with aliases that never end", () => {
    const layers = Array.from(
      { length: 9 },
      (_, i) => `x${i + 1}: &x${i + 1} [${`*x${i},`.repeat(9)}]`,
    )
    expect(parseWorkflow(["x0: &x0 a", ...layers].join("\n"))).toBeNull()
  })

  it.each<[string, string]>([
    ["a bare carriage return", "\r"],
    ["a next line", "\u0085"],
    ["a line separator", "\u2028"],
    ["a paragraph separator", "\u2029"],
    ["a zero", "\0"],
    ["a form feed", "\f"],
    ["an escape", "\u001b"],
    ["a delete", "\u007f"],
    ["a byte order mark inside", "\ufeff"],
    ["half a character", "\ud800"],
  ])("does not read one with %s in it", (_, odd) => {
    expect(
      parseWorkflow(`${CI}      # Checks.${odd}      - run: echo b\n`),
    ).toBeNull()
  })

  it("reads one with the line ends of Windows or other letters", () => {
    const windows = `\ufeff# Prüft 🙂\n${CI}`.replaceAll("\n", "\r\n")
    expect(parseWorkflow(windows)).not.toBeNull()
  })

  it("knows whether pull requests run it", () => {
    expect(runsUnmerged(CI)).toBe(true)
    expect(runsUnmerged("on: [push, pull_request]\njobs: {}")).toBe(true)
    expect(runsUnmerged("on: push\njobs: {}")).toBe(false)
  })
})

it.each<[boolean, string]>([
  [true, "kubectl apply -f x.yml"],
  [true, "ssh box ./restart"],
  [true, "docker compose -f a.yml \\\n  up -d"],
  [true, "curl -X POST https://example.com"],
  [true, 'wget "$DEPLOY_HOOK"'],
  [false, "curl -fsSL https://example.com/tool.tgz"],
  [false, "docker compose -f a.yml build"],
  [false, "docker build . && node run.mjs"],
])("says %s for whether this reaches another system: %s", (is, command) => {
  expect(reachesOut(command)).toBe(is)
})
