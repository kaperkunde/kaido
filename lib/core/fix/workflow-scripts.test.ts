import { expect, it } from "vitest"

import { fakeForge } from "@/test/fake-forge"

import { scriptsIn } from "./workflow-scripts"

const step = (step: string, job = "") =>
  `on: push\njobs:\n  a:\n${job}    steps:\n      - ${step}\n`

type Texts = Record<string, [string | null, string | null] | null>

async function look(
  workflow: string,
  changed: Texts,
  { scripts = {}, from }: { scripts?: object; from?: string } = {},
) {
  const forge = fakeForge()
  const manifest = JSON.stringify({ scripts })
  for (const [path, both] of Object.entries(changed)) {
    forge.texts.set(
      `acme/web:${path}`,
      both && { before: both[0], after: both[1] },
    )
  }
  const result = await scriptsIn(
    { forge, repo: "acme/web", base: "main", head: "topic" },
    [
      {
        path: ".github/workflows/ci.yml",
        before: workflow,
        after: workflow,
        complete: true,
      },
      {
        path: "package.json",
        before: changed["package.json"]?.[0] ?? manifest,
        after: changed["package.json"]?.[1] ?? manifest,
        complete: true,
      },
    ],
    Object.keys(changed).map((path) => ({
      path,
      patch: "@@ -1 +1 @@",
      ...(from ? { from } : {}),
    })),
  )
  if (!result.ok) throw new Error(result.message)
  return { run: result.run, risky: result.risky }
}

const PLAIN: [string, string] = ["echo a", "echo b"]
const SENDS: [string, string] = ["echo a", "npm publish"]

it.each<[string, string, string]>([
  ["by its path", "run: bash scripts/x.sh", "scripts/x.sh"],
  ["from its folder", "run: cd scripts && ./x.sh", "scripts/x.sh"],
  ["below a variable", "run: $GITHUB_WORKSPACE/scripts/x.sh", "scripts/x.sh"],
  ["without its ending", "run: node scripts/x", "scripts/x.mjs"],
  ["by a pattern", "run: node --test 'scripts/*.mjs'", "scripts/x.mjs"],
  ["by make", "run: make all", "Makefile"],
  [
    "as an action's input",
    "{ uses: a/b@v1, with: { file: a/Dockerfile } }",
    "a/Dockerfile",
  ],
  ["as an action of the repository", "uses: ./tools/x", "tools/x/action.yml"],
])("sees a file that a step runs %s", async (_, says, path) => {
  expect(await look(step(says), { [path]: PLAIN })).toEqual({
    run: [path],
    risky: [],
  })
  expect(await look(step(says), { [path]: SENDS })).toMatchObject({
    risky: [path],
  })
})

it("leaves alone what no step runs", async () => {
  const filters = "on: { push: { paths: [scripts/y.sh] } }\n"
  expect(
    await look(filters + step("run: bash scripts/x.sh").slice(9), {
      "scripts/y.sh": SENDS,
      "other/x.sh": SENDS,
      "src/deploy.ts": SENDS,
    }),
  ).toEqual({ run: [], risky: [] })
})

it("follows the scripts of the package", async () => {
  const scripts = {
    build: "pnpm assets && next build",
    assets: "node scripts/assets.mjs",
    postinstall: "node scripts/after.mjs",
    unused: "node scripts/unused.mjs",
  }
  const changed = {
    "scripts/assets.mjs": SENDS,
    "scripts/after.mjs": PLAIN,
    "scripts/unused.mjs": SENDS,
  }
  const run = (says: string) => look(step(says), changed, { scripts })
  expect(await run("run: pnpm build")).toEqual({
    run: ["scripts/assets.mjs"],
    risky: ["scripts/assets.mjs"],
  })
  expect(await run("run: pnpm install --frozen-lockfile")).toEqual({
    run: ["scripts/after.mjs"],
    risky: [],
  })
})

it("looks at package.json for the scripts that run", async () => {
  const both = (was: object, is: object): Texts => ({
    "package.json": [
      JSON.stringify({ scripts: was }),
      JSON.stringify({ scripts: is, publishConfig: {} }),
    ],
  })
  const run = (texts: Texts) => look(step("run: npm run ship"), texts)
  expect(
    await run(both({ ship: "a" }, { ship: "a", b: "npm publish" })),
  ).toEqual({ run: [], risky: [] })
  expect(await run(both({ ship: "a" }, { ship: "b" }))).toEqual({
    run: ["package.json"],
    risky: [],
  })
  expect(await run(both({ ship: "a" }, { ship: "npm publish" }))).toMatchObject(
    {
      risky: ["package.json"],
    },
  )
})

it.each([
  ["a secret", step("{ run: ./x.sh, env: { A: '${{ secrets.A }}' } }")],
  [
    "the job's secret",
    step("run: ./x.sh", "    env: { A: '${{ secrets.A }}' }\n"),
  ],
  [
    "a right to write",
    step("run: ./x.sh", "    permissions: { contents: write }\n"),
  ],
  ["an environment", step("run: ./x.sh", "    environment: live\n")],
  ["who knows what", "jobs: [\n- ./x.sh"],
])("counts what is run with %s", async (_, workflow) => {
  expect(await look(workflow, { "x.sh": PLAIN })).toEqual({
    run: ["x.sh"],
    risky: ["x.sh"],
  })
})

it("counts a file by its name, by what it was, or not readable", async () => {
  const run = (path: string, both: [string, string | null] | null) =>
    look(step(`run: bash ${path}`), { [path]: both })
  expect((await run("bin/deploy.sh", PLAIN)).risky).toHaveLength(1)
  expect((await run("bin/x.sh", ["npm publish", null])).risky).toHaveLength(1)
  expect((await run("bin/x.sh", null)).risky).toHaveLength(1)
  const moved = await look(
    step("run: bash bin/x.sh"),
    { "bin/y.sh": PLAIN, "bin/x.sh": SENDS },
    { from: "bin/x.sh" },
  )
  expect(moved.run).toContain("bin/y.sh")
})
