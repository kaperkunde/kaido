import { expect, it } from "vitest"

import { PULLS } from "./pulls"

const CI = ".github/workflows/ci.yml"

it.each<[string[], string | null, string]>([
  [
    [CI],
    "`ci.yml`: two comments only, because the names changed.",
    "Changes ci.yml (protected): two comments only, because the names changed.",
  ],
  [[CI, CI], `${CI} - pins Node.`, "Changes ci.yml (protected): pins Node."],
  [
    [CI, ".github/workflows/e2e.yml"],
    "ci.yml and e2e.yml: Node 24.",
    "Changes ci.yml, e2e.yml (protected): Node 24.",
  ],
  // The name alone does not tell these apart.
  [["a/x.yml", "b/x.yml"], null, "Changes a/x.yml, b/x.yml (protected)."],
  [[CI], "ci.yml.bak goes.", "Changes ci.yml (protected): ci.yml.bak goes."],
])("names each protected file once: %j", (files, why, said) => {
  expect(PULLS.protected(files, why)).toBe(said)
})
