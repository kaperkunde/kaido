import { expect, it } from "vitest"

import { ageAsked, releasesIn } from "./age"

const HOUR = 60 * 60_000

it.each([
  [[], 24],
  [['{ "minimumReleaseAge": "3 days" }'], 72],
  [["{ minimumReleaseAge: '1 week' }"], 168],
  [['{ "stabilityDays": 2 }'], 48],
  // What it extends can say more.
  [['{ "minimumReleaseAge": "1 hour" }'], 24],
  [
    [
      '{ "minimumReleaseAge": "2 days", "packageRules": [{ "minimumReleaseAge": "5 days" }, { "minimumReleaseAge": null }] }',
    ],
    120,
  ],
  [['{ "minimumReleaseAge": "soon" }'], null],
])("reads how old %j want an update to be", (configs, hours) => {
  expect(ageAsked(configs)).toBe(hours === null ? null : hours * HOUR)
})

const lock = (...lines: string[]) => ({
  path: "pnpm-lock.yaml",
  patch: ["@@ -1 +1 @@", ...lines].join("\n"),
})

it("names each release that a lock file gets", () => {
  expect(
    releasesIn([
      { path: "package.json", patch: '+"kit": "^2.0.0"' },
      lock(
        "-  kit@1.0.0:",
        "+  kit@2.0.0:",
        "+    resolution: {integrity: sha512-x}",
        "+  '@acme/ui@3.1.0(react@19.0.0)':",
        "+  '@acme/ui@3.1.0':",
        "   other@1.0.0:",
      ),
    ]),
  ).toEqual([
    { name: "kit", version: "2.0.0" },
    { name: "@acme/ui", version: "3.1.0" },
  ])
})

it.each([
  ["no lock file", [{ path: "package.json", patch: '+"kit": "2.0.0"' }]],
  ["one that is not shown", [{ path: "pnpm-lock.yaml", patch: null }]],
  ["something else too", [lock("+  kit@2.0.0:"), { path: "a", patch: "" }]],
  ["no release", [lock("-  kit@2.0.0:")]],
  [
    "too many",
    [lock(...Array.from({ length: 21 }, (_, i) => `+  kit@${i}.0.0:`))],
  ],
])("does not guess with %s", (_, changes) => {
  expect(releasesIn(changes)).toBeNull()
})
