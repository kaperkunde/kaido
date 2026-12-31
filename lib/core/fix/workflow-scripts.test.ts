import { describe, expect, it } from "vitest"

import { WORKFLOW_JUDGE } from "@/lib/strings/fix"
import { fakeForge } from "@/test/fake-forge"

import { riskyScripts } from "./workflow-judge"
import { scriptsIn } from "./workflow-scripts"

const step = (step: string, job = "") =>
  `on: push\njobs:\n  a:\n${job}    steps:\n      - ${step}\n`

type Texts = Record<string, [string | null, string | null] | null>

async function look(
  workflow: string,
  changed: Texts,
  {
    scripts = {},
    from,
    files = {},
  }: {
    scripts?: object
    from?: string
    files?: Record<string, string | null>
  } = {},
) {
  const forge = fakeForge()
  const manifest = JSON.stringify({ scripts })
  for (const [path, both] of Object.entries(changed)) {
    forge.texts.set(
      `acme/web:${path}`,
      both && { before: both[0], after: both[1] },
    )
  }
  for (const [path, both] of Object.entries(files)) {
    if (path in changed) continue
    forge.texts.set(
      `acme/web:${path}`,
      both === null ? null : { before: both, after: both },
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
  const { run, risky, open } = result
  return { run, risky, ...(open.length > 0 ? { open } : {}) }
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
    await look(
      filters + step("run: bash scripts/x.sh").slice(9),
      {
        "scripts/y.sh": SENDS,
        "other/x.sh": SENDS,
        "src/deploy.ts": SENDS,
      },
      { files: { "scripts/x.sh": "true" } },
    ),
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

/** Files the workflow runs, or that these run, unchanged. */
const chain = (
  says: string,
  files: Record<string, string>,
  changed: Texts,
  more: { scripts?: object; job?: string } = {},
) => look(step(says, more.job), changed, { scripts: more.scripts, files })

const SECRETS = "    env: { A: '${{ secrets.A }}' }\n"

describe("scripts that scripts run", () => {
  it.each<[string, string, Record<string, string>, string]>([
    [
      "from the root",
      "run: bash bin/a.sh",
      { "bin/a.sh": "set -e\nbash bin/x.sh" },
      "bin/x.sh",
    ],
    [
      "beside it",
      "run: ./bin/a.sh",
      { "bin/a.sh": '. "$(dirname "$0")/b.sh"', "bin/b.sh": "./x.sh" },
      "bin/x.sh",
    ],
    [
      "by a folder in a variable",
      "run: cd bin && ./a.sh",
      { "bin/a.sh": 'HERE="$(pwd)"\nnode "$HERE/lib/x.mjs"' },
      "bin/lib/x.mjs",
    ],
    [
      "by an import",
      "run: node bin/a.mjs",
      { "bin/a.mjs": 'import { b } from "./b"', "bin/b.ts": 'import "../x"' },
      "x.ts",
    ],
    [
      "by a script of the package",
      "run: bash a.sh",
      { "a.sh": "pnpm assets" },
      "bin/x.mjs",
    ],
    [
      "by make",
      "run: make all",
      { Makefile: "all:\n\tbash bin/x.sh" },
      "bin/x.sh",
    ],
    [
      "by an action of the repository",
      "uses: ./tools/a",
      {
        "tools/a/action.yml":
          "runs:\n  using: composite\n  steps:\n    - run: bash bin/x.sh\n",
      },
      "bin/x.sh",
    ],
    [
      "while an image is built",
      "run: docker build -f a/Dockerfile .",
      {
        "a/Dockerfile": 'FROM a\nRUN bash bin/x.sh\nCMD ["node", "server.js"]',
      },
      "bin/x.sh",
    ],
    [
      "by a pattern",
      "run: bash a.sh",
      { "a.sh": "node bin/*.mjs", "bin/b.mjs": 'import "../lib/x.mjs"' },
      "lib/x.mjs",
    ],
  ])("%s", async (_, says, files, path) => {
    const more = { scripts: { assets: "node bin/x.mjs" } }
    expect(await chain(says, files, { [path]: PLAIN }, more)).toEqual({
      run: [path],
      risky: [],
    })
    expect(
      await chain(says, files, { [path]: PLAIN }, { ...more, job: SECRETS }),
    ).toMatchObject({ risky: [path] })
    expect(await chain(says, files, { [path]: SENDS }, more)).toMatchObject({
      risky: [path],
    })
    const other = { "bin/other.sh": PLAIN }
    expect(
      await chain(says, { ...files, [path]: "true" }, other, {
        ...more,
        job: SECRETS,
      }),
    ).toEqual({
      run: [],
      risky: [],
    })
  })

  it("counts what runs from one that publishes", async () => {
    const files = { "a.sh": "bash x.sh\nnpm publish" }
    expect(
      await chain("run: bash a.sh", files, { "x.sh": PLAIN }),
    ).toMatchObject({ risky: ["x.sh"] })
  })

  it.each<[string, Record<string, string>]>([
    ["a name put together", { "a.sh": 'bash "bin/$NAME.sh"' }],
    ["a name in a variable", { "a.sh": 'for f in $ALL; do bash "$f"; done' }],
    ["a command in a variable", { "a.sh": "$NEXT --now" }],
    ["a file that is not there", { "a.sh": "bash made/later.sh" }],
    ["an import put together", { "a.sh": "node b.mjs", "b.mjs": "import(at)" }],
    [
      "a file that code runs and that is not there",
      {
        "a.sh": "node b.mjs",
        "b.mjs":
          'import { execFileSync } from "node:child_process"\nexecFileSync("node", ["made/c.mjs"])',
      },
    ],
    ["another language", { "a.sh": "python3 b.py", "b.py": "import x" }],
    [
      "too many levels",
      Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [
          i ? `a${i}.sh` : "a.sh",
          `./a${i + 1}.sh`,
        ]),
      ),
    ],
  ])("leaves %s to a person", async (_, files) => {
    const run = (changed: Texts, job?: string) =>
      chain("run: bash a.sh", files, changed, { job })
    const all = { "bin/x.sh": PLAIN, "docs/x.md": PLAIN }
    expect(await run(all, SECRETS)).toEqual({
      run: [],
      risky: ["bin/x.sh"],
      open: ["bin/x.sh"],
    })
    // With nothing to lose, what the changed file holds decides.
    expect((await run(all)).risky).toEqual([])
    expect((await run({ "bin/x.sh": SENDS })).risky).toEqual(["bin/x.sh"])
  })

  it("knows a pattern from a comment", async () => {
    const files = {
      "a.sh": 'case "$1" in\n  */* | /*) exit 1 ;;\nesac\nnode b.mjs',
      "b.mjs": "/** What it does. */\nrun() /* now */",
    }
    const changed = { "src/x.ts": PLAIN, "bin/x.sh": PLAIN, "x.sql": PLAIN }
    expect(
      await chain("run: bash a.sh", files, changed, { job: SECRETS }),
    ).toEqual({ run: [], risky: [] })
    // Whatever is there is run.
    expect(
      await chain("run: bash ./*", {}, { "x.sh": PLAIN }, { job: SECRETS }),
    ).toMatchObject({ open: ["x.sh"] })
  })

  it("never counts text and pictures", async () => {
    const files = { "a.mjs": "// See NOTES.md.\nread('shots/a.png')" }
    const changed = { "NOTES.md": SENDS, "shots/a.png": null }
    expect(
      await chain("run: node a.mjs", files, changed, { job: SECRETS }),
    ).toEqual({ run: [], risky: [] })
  })

  describe("where only a shell's command is not known", () => {
    const MODULE: [string, string] = ["export const token = 1", "export {}"]
    const changed = {
      "src/x.ts": MODULE,
      "src/x.test.ts": PLAIN,
      "src/x.tsx": PLAIN,
      "bin/plain.mjs": PLAIN,
      "bin/both.mjs": [
        "export const a = 1",
        "export const a = 1\nif (process.argv[2]) a()",
      ] as [string, string],
      "bin/x.sh": PLAIN,
    }
    const open = async (text: string) =>
      (
        await chain("run: bash a.sh", { "a.sh": text }, changed, {
          job: SECRETS,
        })
      ).open

    it.each([
      '"$RUNTIME" pull a',
      'docker run --entrypoint node "$IMAGE" -e 1',
    ])("leaves what can be started by itself to a person: %s", async (text) => {
      expect((await open(`"$RUNTIME" ps\n${text}`))?.toSorted()).toEqual([
        "bin/both.mjs",
        "bin/plain.mjs",
        "bin/x.sh",
      ])
    })

    it("leaves all code to a person where code is started", async () => {
      expect(await open('node "$NEXT"')).toHaveLength(6)
      expect(await open('"$RUNTIME" ps\nls | xargs node')).toHaveLength(6)
    })
  })

  describe("in checks that the pull request ran", () => {
    const checks = (step: string, job = "") =>
      `on:\n  pull_request:\njobs:\n  a:\n${job}    steps:\n      - ${step}\n`
    const TOKEN: [string, string] = ["const token = 1", "const token = 2"]
    const files = {
      "a.test.ts": 'import { x } from "./src/x"\nconst a = "release"',
    }
    const run = (text: string) => look(text, { "src/x.ts": TOKEN }, { files })

    it("does not count what a test loads", async () => {
      const says = "run: node a.test.ts"
      expect(await run(checks(says))).toEqual({ run: [], risky: [] })
      for (const text of [
        step(says),
        checks(says, SECRETS),
        checks(says, "    if: github.ref == 'refs/heads/main'\n"),
      ]) {
        expect(await run(text)).toMatchObject({ risky: ["src/x.ts"] })
      }
    })

    it("still counts a script that a step names and that publishes", async () => {
      expect(
        await look(checks("run: bash x.sh"), { "x.sh": SENDS }),
      ).toMatchObject({ risky: ["x.sh"] })
    })

    it("leaves room to follow the scripts with secrets", async () => {
      const app = Object.fromEntries(
        Array.from({ length: 70 }, (_, i) => [`src/m${i}.ts`, "export {}"]),
      )
      const imports = Object.keys(app).map((path) => `import "./${path}"`)
      const text = `${checks("run: node a.test.ts")}  b:\n${SECRETS}    steps:\n      - run: node b.mjs\n`
      expect(
        await look(
          text,
          { "bin/x.sh": PLAIN },
          {
            files: {
              ...app,
              "a.test.ts": imports.join("\n"),
              "b.mjs": 'import "./c.mjs"',
              "c.mjs": 'import "./d.mjs"',
              "d.mjs": "1",
            },
          },
        ),
      ).toEqual({ run: [], risky: [] })
    })
  })

  it("does not count what only names a cache", async () => {
    const says =
      "{ uses: a/cache@v1, with: { key: \"${{ hashFiles('src/**') }}\" } }"
    expect(
      await chain(says, {}, { "src/x.ts": PLAIN }, { job: SECRETS }),
    ).toEqual({ run: [], risky: [] })
  })

  it("leaves one that it cannot read to a person", async () => {
    const changed = { "x.sh": PLAIN }
    const unread = await look(step("run: bash a.sh", SECRETS), changed, {
      files: { "a.sh": null },
    })
    expect(unread.risky).toEqual(["x.sh"])
  })

  it("ends where scripts run each other", async () => {
    const files = { "a.sh": "./b.sh", "b.sh": "./a.sh" }
    expect(
      await chain("run: ./a.sh", files, { "x.sh": PLAIN }, { job: SECRETS }),
    ).toEqual({ run: [], risky: [] })
  })

  it("is not put off by what is outside the repository", async () => {
    const files = {
      "a.sh":
        '# See other.sh.\ncurl -fsS https://x.dev/get.sh -o /tmp/get.sh\n. "$HOME/env.sh"\necho "$A" | docker login\nexec "$@"',
    }
    expect(
      await chain("run: ./a.sh", files, { "x.sh": PLAIN }, { job: SECRETS }),
    ).toEqual({ run: [], risky: [] })
  })

  it("says why: what is known to run first", async () => {
    const forge = fakeForge()
    const both = (text: string) => ({ before: text, after: text })
    const why = async (...changed: string[]) => {
      const result = await riskyScripts(
        { forge, repo: "acme/web", base: "main", head: "topic" },
        changed.map((path) => ({ path, patch: "@@ -1 +1 @@" })),
      )
      return result.ok ? result.found?.why : result.message
    }
    forge.texts.set(
      "acme/web:.github/workflows/ci.yml",
      both(step("run: bash a.sh", SECRETS)),
    )
    forge.texts.set("acme/web:a.sh", both('bash b.sh\nbash "$NEXT"'))
    forge.texts.set("acme/web:b.sh", both("true"))
    forge.texts.set("acme/web:c.sh", both("true"))
    expect(await why("c.sh")).toBe(WORKFLOW_JUDGE.mayRun("c.sh"))
    expect(await why("c.sh", "b.sh")).toBe(WORKFLOW_JUDGE.scripts("b.sh"))
  })
})
