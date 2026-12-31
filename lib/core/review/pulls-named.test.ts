import { expect, it } from "vitest"

import { pullsIn, withoutPulls } from "./pulls-named"

it.each([
  ["Wait for acme/web pull request 12.", ["acme/web 12"]],
  ["Needs the release from web-kit PR #12", ["web-kit 12"]],
  ["After `acme/web` PR 12", ["acme/web 12"]],
  ["acme/web#12 comes first", ["acme/web 12"]],
  ["https://github.com/acme/web/pull/12/files", ["acme/web 12"]],
  ["Once pull request 12 in acme/web. is in", ["acme/web 12"]],
  ["PR 12 of the web-kit repository", ["web-kit 12"]],
  ["Only after (PR 12)", ["- 12"]],
  ["It waits for pull request 12", ["for 12", "- 12"]],
  ["Pull request 12 in time", ["time 12", "- 12"]],
  ["Issue 12, #13 and version 1.2", []],
])("reads the pull requests in: %s", (text, found) => {
  expect(
    pullsIn(text).map(({ repo, number }) => `${repo ?? "-"} ${number}`),
  ).toEqual(found)
})

it("leaves the other names in a text", () => {
  const text = "Fix acme/app after acme/web PR 12 and PR 3 of acme/kit"
  expect(withoutPulls(text)).toMatch(/acme\/app/)
  expect(withoutPulls(text)).not.toMatch(/web|kit/)
})

it("takes no time over a long word", () => {
  const start = performance.now()
  pullsIn("a".repeat(200_000))
  pullsIn("a/".repeat(100_000))
  pullsIn(`PR 1${" ".repeat(200_000)}`)
  expect(performance.now() - start).toBeLessThan(1000)
})
