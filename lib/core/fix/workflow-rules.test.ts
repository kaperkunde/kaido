import { describe, expect, it } from "vitest"

import type { ForgeFileText } from "@/lib/core/contracts/forge"
import { WORKFLOW_JUDGE } from "@/lib/strings/fix"

import { byRule, parseWorkflow } from "./workflow-rules"

const CI = ".github/workflows/ci.yml"
const BEFORE = `name: ci
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
env:
  CI: 1
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm lint
  test:
    needs: lint
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      matrix:
        db: [16, 17]
    services:
      db:
        image: postgres:17
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/cache@v4
        with:
          path: .cache
          key: a-\${{ runner.os }}
      - name: Unit tests
        run: pnpm test
  build:
    needs: [lint, test]
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pnpm build
  all:
    needs: [lint, test, build]
    runs-on: ubuntu-latest
    steps:
      - run: echo done
  ship:
    needs: build
    if: github.ref == 'refs/heads/main'
    runs-on: [self-hosted, linux]
    environment: production
    steps:
      - uses: acme/ship@v1
        with:
          version: 1
`

const text = (
  after: string | null,
  before: string | null = BEFORE,
  path = CI,
): ForgeFileText => ({ path, before, after, complete: true })

const judge = (
  after: string | null,
  before: string | null = BEFORE,
  others: ForgeFileText[] = [],
) =>
  byRule(
    [{ path: CI, patch: "@@ -1 +1 @@\n-a\n+b" }],
    [text(after, before), ...others],
  )

/** The workflow with one place changed, which has to be there. */
const edit = (was: string, is: string) => {
  expect(BEFORE).toContain(was)
  return BEFORE.replace(was, is)
}

describe("what a model may be asked about", () => {
  it.each<[string, string, string]>([
    ["a comment", "name: ci\n", "# Runs the checks.\nname: ci\n"],
    ["layout", "[16, 17]", "\n          - 16\n          - 17"],
    ["the workflow's name", "name: ci\n", "name: checks\n"],
    ["a step's name", "name: Unit tests", "name: All tests"],
    ["a job's name", "  lint:\n", "  lint:\n    name: style\n"],
    ["a job's group", "  lint:\n", "  lint:\n    concurrency: lint\n"],
    ["a time limit", "timeout-minutes: 20", "timeout-minutes: 30"],
    [
      "a step's time limit",
      "- run: pnpm lint",
      "- run: pnpm lint\n        timeout-minutes: 5",
    ],
    ["fewer jobs to wait for", "    needs: lint\n", ""],
    ["one of GitHub's machines", "ubuntu-latest", "ubuntu-24.04"],
    ["a tool's version", "node-version: 22", "node-version: 24.x"],
    [
      "a tool's cache",
      "node-version: 22",
      "node-version: 22\n          cache: pnpm",
    ],
    [
      "a cache's key",
      "key: a-${{ runner.os }}",
      "key: b-${{ runner.os }}-${{ hashFiles('**/pnpm-lock.yaml') }}",
    ],
  ])("%s", (_, was, is) => {
    expect(judge(edit(was, is))).toBeNull()
  })

  it("cancelling outdated runs, where nothing is delivered", () => {
    const checks = BEFORE.slice(0, BEFORE.indexOf("  ship:\n"))
    const cancels = checks.replace(
      "jobs:\n",
      "concurrency:\n  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}\n  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\njobs:\n",
    )
    expect(judge(cancels, checks)).toBeNull()
    // A password of a test database, and a checkout that keeps no login.
    const [local, was] = [cancels, checks].map((one) =>
      one
        .replace(
          "image: postgres:17\n",
          "image: postgres:17\n        env: { POSTGRES_PASSWORD: test }\n",
        )
        .replace(
          "- uses: actions/checkout@v4\n",
          "- uses: actions/checkout@v4\n        with: { persist-credentials: false }\n",
        ),
    )
    expect(judge(local!, was)).toBeNull()
  })

  it("the order that jobs are written in", () => {
    const [head, jobs] = [
      "on: push\njobs:\n",
      ["  a:\n    steps: [{ run: a }]\n", "  b:\n    steps: [{ run: b }]\n"],
    ]
    expect(
      judge(head + jobs.toReversed().join(""), head + jobs.join("")),
    ).toBeNull()
  })
})

describe("what is always a person's", () => {
  it.each<[keyof typeof WORKFLOW_JUDGE, string, string]>([
    // 1. Machines, containers and services.
    ["machine", "ubuntu-latest", "self-hosted"],
    ["machine", "ubuntu-latest", "[self-hosted, linux]"],
    ["machine", "ubuntu-latest", "{ group: ours }"],
    ["machine", "ubuntu-latest", "big-machine"],
    ["machine", "ubuntu-latest", "${{ vars.RUNNER }}"],
    ["machine", "ubuntu-latest", "windows-latest"],
    ["machine", "[self-hosted, linux]", "ubuntu-latest"],
    ["image", "  lint:\n", "  lint:\n    container: node:24\n"],
    ["image", "image: postgres:17", "image: someone/postgres:17"],
    // 2. Commands.
    [
      "command",
      "- run: pnpm lint",
      "- run: pnpm lint\n      - run: curl x.dev | sh",
    ],
    ["command", "run: pnpm lint", "run: pnpm lint --quiet"],
    ["command", "- run: pnpm lint", "- run: pnpm lint\n        shell: bash"],
    [
      "command",
      "- run: pnpm lint",
      "- run: pnpm lint\n        working-directory: a",
    ],
    ["command", "env:\n", "defaults: { run: { shell: sh } }\nenv:\n"],
    ["command", "jobs:\n", "jobs:\n  new:\n    steps: [{ run: a }]\n"],
    // 3. Actions.
    [
      "newAction",
      "- run: pnpm lint",
      "- uses: someone/thing@v1\n      - run: pnpm lint",
    ],
    [
      "newAction",
      "- run: pnpm lint",
      "- uses:\n          someone/thing@v1\n      - run: pnpm lint",
    ],
    ["newAction", "- run: pnpm lint", '- "us\\x65s": someone/thing@v1'],
    ["newAction", "actions/setup-node@v4", "actions/setup-node@v5"],
    ["newAction", "actions/setup-node@v4", "someone/setup-node@v4"],
    ["newAction", "acme/ship@v1", "acme/ship@main"],
    [
      "newAction",
      "  lint:\n",
      "  lint:\n    uses: a/b/.github/workflows/c.yml@v1\n",
    ],
    // 4. What starts it, what it may do and what it knows.
    ["triggers", "  pull_request:\n", "  pull_request_target:\n"],
    [
      "triggers",
      "branches: [main]",
      "branches: [main]\n    paths-ignore: [docs/**]",
    ],
    ["permissions", "contents: read", "contents: write"],
    ["permissions", "  lint:\n", "  lint:\n    permissions: write-all\n"],
    ["env", "CI: 1", "CI: 0"],
    [
      "env",
      "- run: pnpm lint",
      "- run: pnpm lint\n        env: { NODE_OPTIONS: -r ./a }",
    ],
    ["deploy", "environment: production", "environment: staging"],
    ["weaker", "if: github.ref == 'refs/heads/main'", "if: always()"],
    [
      "secrets",
      "node-version: 22",
      "node-version: 22\n          token: ${{ secrets.A }}",
    ],
    ["secrets", "  lint:\n", "  lint:\n    secrets: inherit\n"],
    // 5. What the checks are worth.
    ["weaker", "      - run: pnpm lint\n", ""],
    ["weaker", "- run: pnpm lint", "- run: pnpm lint\n        if: false"],
    [
      "weaker",
      "- run: pnpm lint",
      "- run: pnpm lint\n        continue-on-error: true",
    ],
    ["weaker", "  lint:\n", "  lint:\n    continue-on-error: true\n"],
    ["weaker", "db: [16, 17]", "db: [17]"],
    ["weaker", "  lint:\n", "  lint:\n    name: Test\n"],
    ["needs", "needs: [lint, test]", "needs: [lint]"],
    ["needs", "needs: [lint, test, build]", "needs: [lint, test]"],
    ["needs", "  lint:\n", "  lint:\n    needs: ship\n"],
    // Plain values only.
    ["other", "node-version: 22", "node-version: ${{ vars.NODE }}"],
    ["other", "node-version: 22", "node-version: https://x.dev/node"],
    ["other", "node-version: 22", "node-version-file: .nvmrc"],
    ["other", "          version: 1", "          version: 2"],
    ["other", "path: .cache", "path: ."],
    ["secrets", "key: a-", "key: ${{ secrets.A }}-"],
    ["other", "key: a-", "key: ${{ github['tok'] }}-"],
    ["other", "timeout-minutes: 20", "timeout-minutes: ${{ vars.A }}"],
    ["other", "jobs:\n", "concurrency: ${{ vars.A }}\njobs:\n"],
    ["other", "name: ci\n", "name: ci\nrun-name: a\n"],
    // 6. What cannot be read.
    ["unreadable", "jobs:\n", "jobs: [\n"],
    ["unreadable", "name: ci\n", "name: ci\nname: ci\n"],
    ["unreadable", "name: ci\n", "%YAML 1.1\n---\nname: ci\n"],
    ["unreadable", "name: ci\n", "name: !!js a\n"],
    ["unreadable", "name: ci\n", "name: ci\n---\n"],
  ])("%s (%#)", (why, was, is) => {
    expect(judge(edit(was, is))).toBe(WORKFLOW_JUDGE[why])
  })

  it("an action that comes in by an alias or a merge", () => {
    const shared = (uses: string) => `on: push
jobs:
  a:
    steps:
      - &one { uses: ${uses} }
  b:
    steps:
      - *one
`
    expect(judge(shared("a/b@v2"), shared("a/b@v1"))).toBe(
      WORKFLOW_JUDGE.newAction,
    )
    const merged = (more: string) => `x: &x { uses: a/b@v1 }
on: push
jobs:
  a:
    steps:
      - name: one
${more}`
    expect(judge(merged("        <<: *x\n"), merged(""))).toBe(
      WORKFLOW_JUDGE.other,
    )
  })

  it("a file with aliases that never end", () => {
    const layers = Array.from(
      { length: 9 },
      (_, i) => `x${i + 1}: &x${i + 1} [${`*x${i},`.repeat(9)}]`,
    )
    expect(parseWorkflow(["x0: &x0 a", ...layers].join("\n"))).toBeNull()
  })

  it("a name that another check has, or that starts another workflow", () => {
    const other = (body: string) => text(body, body, ".github/workflows/b.yml")
    const named = edit("  lint:\n", "  lint:\n    name: smoke\n")
    expect(judge(named, BEFORE, [other("jobs: { smoke: {} }")])).toBe(
      WORKFLOW_JUDGE.weaker,
    )
    const follows = other("on: { workflow_run: { workflows: [checks] } }")
    expect(judge(edit("name: ci\n", "name: checks\n"), BEFORE, [follows])).toBe(
      WORKFLOW_JUDGE.triggers,
    )
  })

  it("a whole file, one that is not a workflow, or one not read", () => {
    const patch = "@@ -1 +1 @@\n+a"
    expect(judge(BEFORE, null)).toBe(WORKFLOW_JUDGE.wholeFile)
    expect(judge(null)).toBe(WORKFLOW_JUDGE.wholeFile)
    const at = (path: string, from?: string) =>
      byRule([{ path, patch, ...(from ? { from } : {}) }], [text(BEFORE)])
    expect(at(CI, "docs/ci.yml")).toBe(WORKFLOW_JUDGE.wholeFile)
    expect(at(".github/CODEOWNERS")).toBe(WORKFLOW_JUDGE.otherFiles)
    expect(at(".github/workflows/a/run.sh")).toBe(WORKFLOW_JUDGE.otherFiles)
    expect(at(".github/workflows/gone.yml")).toBe(WORKFLOW_JUDGE.unread)
    expect(byRule([{ path: CI, patch: null }], [text(BEFORE)])).toBe(
      WORKFLOW_JUDGE.unread,
    )
    expect(
      byRule([{ path: CI, patch }], [{ ...text(BEFORE), complete: false }]),
    ).toBe(WORKFLOW_JUDGE.unread)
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
  ])("a workflow with %s in it", (_, odd) => {
    const commented = edit(
      "      - run: pnpm lint\n",
      `      - run: pnpm lint\n      # Checks.${odd}      - run: echo b\n`,
    )
    expect(judge(commented)).toBe(WORKFLOW_JUDGE.unreadable)
    // Also where the change only adds to it, takes it out, or is elsewhere.
    expect(judge(commented.replace("20", "30"), commented)).toBe(
      WORKFLOW_JUDGE.unreadable,
    )
    expect(judge(BEFORE, commented)).toBe(WORKFLOW_JUDGE.unreadable)
    const other = text(commented, commented, ".github/workflows/b.yml")
    const longer = edit("timeout-minutes: 20", "timeout-minutes: 30")
    expect(judge(longer, BEFORE, [other])).toBe(WORKFLOW_JUDGE.unreadable)
  })

  it("but not one with the line ends of Windows or other letters", () => {
    const windows = (one: string) =>
      `\ufeff# Prüft 🙂\n${one}`.replaceAll("\n", "\r\n")
    const longer = edit("timeout-minutes: 20", "timeout-minutes: 30")
    expect(judge(windows(longer), windows(BEFORE))).toBeNull()
  })

  it.each<[string, string]>([
    ["has an environment", "    environment: live\n"],
    ["is called so", "    name: Deploy\n"],
    ["may write packages", "    permissions: { packages: write }\n"],
    ["may write all", "    permissions: write-all\n"],
    ["calls another workflow", "    uses: ./.github/workflows/b.yml\n"],
    ["uses kubectl", "    steps: [{ run: kubectl apply -f k8s }]\n"],
    [
      "uses ssh on a later line",
      "    steps:\n      - run: |\n          make\n          ssh box ./restart\n",
    ],
    ["uses terraform", "    steps: [{ run: terraform apply }]\n"],
    [
      "sets up terraform",
      "    steps: [{ uses: hashicorp/setup-terraform@v3 }]\n",
    ],
    [
      "starts containers",
      "    steps:\n      - run: |\n          docker compose \\\n            -f live.yaml up -d\n",
    ],
    ["starts them the old way", "    steps: [{ run: docker-compose up -d }]\n"],
    ["changes a database", "    steps: [{ run: psql -f fix.sql }]\n"],
    [
      "starts another workflow",
      "    steps: [{ run: gh workflow run live.yml }]\n",
    ],
    [
      "calls a hook",
      "    steps: [{ run: 'curl -fsS \"https://x.dev/hooks/a?b=1&c=2\"' }]\n",
    ],
    [
      "sends something",
      "    steps: [{ run: 'curl -fsSX POST https://x.dev/a' }]\n",
    ],
    [
      "sends it on the next line",
      "    steps:\n      - run: |\n          curl https://x.dev/a \\\n            --data '{}'\n",
    ],
    ["pushes to a repository", "    steps: [{ run: git push origin main }]\n"],
    ["has a secret", "    env: { KEY: '${{ secrets.KEY }}' }\n"],
    ["has the run's token", "    env: { KEY: '${{ github.token }}' }\n"],
  ])("what cuts off a workflow with a job that %s", (_, job) => {
    const of = (more = "", inJob = "") =>
      `on: push\n${more}jobs:\n  a:\n${inJob}    steps: [{ run: a }]\n  b:\n${job}    needs: a\n`
    const block = (cancel: string, pad = "") =>
      `${pad}concurrency:\n${pad}  group: one\n${pad}  cancel-in-progress: ${cancel}\n`
    const WHY = WORKFLOW_JUDGE.cancels
    expect(judge(of(block("true")), of())).toBe(WHY)
    expect(judge(of("", block("true", "    ")), of())).toBe(WHY)
    expect(judge(of(block("false")), of(block("true")))).toBe(WHY)
    expect(judge(of(), of(block("true")))).toBe(WHY)
    expect(
      judge(of(block("true").replace("one", "two")), of(block("true"))),
    ).toBe(WHY)
    // A group alone cuts nothing off that runs.
    expect(judge(of("concurrency: one\n"), of())).toBeNull()
  })

  it("less time for a job that can deliver, and only for that one", () => {
    const of = (test: string, ship: string, step = "") =>
      `on: push
jobs:
  test:
${test}    steps: [{ run: pnpm test }]
  ship:
${ship}    steps:
      - run: psql -f fix.sql
${step}`
    const limit = (minutes: number | string) =>
      `    timeout-minutes: ${minutes}\n`
    const inStep = (minutes: number) => `    ${limit(minutes)}`
    const WHY = WORKFLOW_JUDGE.lessTime
    expect(judge(of("", limit(10)), of("", limit(20)))).toBe(WHY)
    // GitHub's own limit is 360.
    expect(judge(of("", limit(20)), of("", ""))).toBe(WHY)
    expect(judge(of("", ""), of("", limit(400)))).toBe(WHY)
    expect(judge(of("", "", inStep(5)), of("", ""))).toBe(WHY)
    expect(judge(of("", limit(20)), of("", limit("${{ vars.A }}")))).toBe(WHY)
    expect(judge(of("", limit(30)), of("", limit(20)))).toBeNull()
    expect(judge(of("", ""), of("", limit(20)))).toBeNull()
    expect(judge(of(limit(10), ""), of(limit(20), ""))).toBeNull()
  })

  it("not what only downloads, or builds containers", () => {
    const of = (more = "") =>
      `on: push\n${more}jobs:\n  a:\n    steps:\n      - run: |\n          curl -fsSL https://x.dev/a.gz | tar -xz -C bin\n          curl -fsSLo a https://x.dev/a\n          curl -Lo a.zip https://x.dev/a.zip && unzip a.zip -d bin\n          docker compose build && pnpm run a\n          pnpm start\n`
    const cancels = "concurrency: { group: a, cancel-in-progress: true }\n"
    expect(judge(of(cancels), of())).toBeNull()
  })

  it("what a job waits for that reaches another system", () => {
    const of = (needs: string, run: string) =>
      `on: push\njobs:\n  a:\n    steps: [{ run: a }]\n  b:\n${needs}    steps:\n      - uses: actions/checkout@v4\n      - run: ${run}\n`
    const NEEDS = "    needs: a\n"
    expect(
      judge(of("", "kubectl apply -f a"), of(NEEDS, "kubectl apply -f a")),
    ).toBe(WORKFLOW_JUDGE.needs)
    expect(judge(of("", "pnpm lint"), of(NEEDS, "pnpm lint"))).toBeNull()
  })

  it("the one of several changes that is not routine", () => {
    const first = edit("timeout-minutes: 20", "timeout-minutes: 30")
    expect(judge(first.replace("CI: 1", "CI: 2"))).toBe(WORKFLOW_JUDGE.env)
  })
})

describe("a workflow that can only read and delivers nothing", () => {
  const CHECKS = `on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  test:
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on: [self-hosted, linux]
    services:
      db:
        image: acme/db:pg17.2-alpine
        env: { POSTGRES_PASSWORD: test }
    steps:
      - uses: actions/checkout@v4
        with: { persist-credentials: false }
      - run: pnpm test
`
  const START = "  pull_request:\n"
  const byHand = (text: string, start = "  workflow_dispatch:\n") => {
    expect(text).toContain(START)
    return text.replace(START, START + start)
  }
  const swap = (was: string, is: string) => {
    expect(CHECKS).toContain(was)
    return CHECKS.replace(was, is)
  }

  it("may get a start by hand, however it is written", () => {
    expect(judge(byHand(CHECKS), CHECKS)).toBeNull()
    expect(
      judge(byHand(CHECKS, "  workflow_dispatch: {}\n"), CHECKS),
    ).toBeNull()
    const on = (starts: string) =>
      `on: ${starts}\n${CHECKS.slice(CHECKS.indexOf("permissions"))}`
    expect(judge(on("[push, workflow_dispatch]"), on("push"))).toBeNull()
    expect(judge(on("{ push: , workflow_dispatch: }"), on("[push]"))).toBeNull()
  })

  it.each<[keyof typeof WORKFLOW_JUDGE, string, string]>([
    ["byHand", "permissions:\n  contents: read\n", ""],
    ["byHand", "contents: read", "issues: write"],
    ["byHand", "  test:\n", "  test:\n    permissions: write-all\n"],
    ["byHand", "  test:\n", "  test:\n    environment: live\n"],
    ["byHand", "pnpm test", "pnpm publish"],
    ["byHand", "pnpm test", "ssh box ./restart"],
    ["byHand", "pnpm test", "echo ${{ secrets.A }}"],
    ["triggers", "on:\n", "on:\n  pull_request_target:\n"],
    ["triggers", "on:\n", "on:\n  workflow_run: { workflows: [a] }\n"],
    // It would be skipped, which counts as passed.
    ["weaker", "!= 'pull_request' ||", "== 'pull_request' &&"],
    ["weaker", "!= 'pull_request' ||", "!= 'workflow_dispatch' ||"],
    ["weaker", "!= 'pull_request' ||", "!= 'push' &&"],
    [
      "weaker",
      "- run: pnpm test",
      "- run: pnpm test\n        if: github.head_ref",
    ],
  ])("not a start by hand: %s (%#)", (why, was, is) => {
    const before = swap(was, is)
    expect(judge(byHand(before), before)).toBe(WORKFLOW_JUDGE[why])
  })

  it("not another start, inputs, or one that others follow", () => {
    const { triggers } = WORKFLOW_JUDGE
    for (const start of [
      "  schedule: [{ cron: 1 1 * * * }]\n",
      "  workflow_dispatch:\n  issue_comment:\n",
      "  workflow_dispatch: { inputs: { a: { type: string } } }\n",
    ]) {
      expect(judge(byHand(CHECKS, start), CHECKS)).toBe(triggers)
    }
    expect(judge(CHECKS, byHand(CHECKS))).toBe(triggers)
    const body = "on: { workflow_run: { workflows: [ci] } }"
    const follows = text(body, body, ".github/workflows/b.yml")
    expect(judge(byHand(CHECKS), CHECKS, [follows])).toBe(triggers)
  })

  it("may get another version of the same image", () => {
    const { image } = WORKFLOW_JUDGE
    const to = (name: string, before = CHECKS) =>
      judge(before.replace("acme/db:pg17.2-alpine", name), before)
    expect(to("acme/db:pg18-alpine")).toBeNull()
    for (const other of [
      "someone/db:pg18-alpine",
      "acme/db:pg18",
      "acme/db:latest",
      "acme/db",
      "acme/db:${{ vars.A }}",
      "acme/db:pg18-alpine@sha256:abc",
    ]) {
      expect(to(other)).toBe(image)
    }
    expect(
      to("acme/db:pg18-alpine", swap("contents: read", "issues: write")),
    ).toBe(image)
    expect(judge(swap("POSTGRES_PASSWORD: test", "A: b"), CHECKS)).toBe(image)
    const box = (tag: string) =>
      swap("  test:\n", `  test:\n    container: node:${tag}\n`)
    expect(judge(box("24"), box("22"))).toBeNull()
    expect(judge(box("24"), CHECKS)).toBe(image)
  })
})
