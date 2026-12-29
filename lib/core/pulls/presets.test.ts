import { expect, it } from "vitest"

import { fakeForge } from "@/test/fake-forge"

import { extendedBy, presetAt, withPresets } from "./presets"

it.each([
  ["{}", []],
  [
    '{ "extends": ["config:recommended", "github>a/b"] }',
    ["config:recommended", "github>a/b"],
  ],
  ["{ extends: 'local>a/b' }", ["local>a/b"]],
  ["{ extends: [ // don't\n 'a>b', /* no */ ] }", ["a>b"]],
  ['{ "extends": ["a"], "packageRules": [{ "extends": ["b"] }] }', ["a", "b"]],
  ['{ "extends": ["a[0]"] }', null],
  ['{ "extends": 3 }', null],
])("reads what %s extends", (config, names) => {
  expect(extendedBy(config)).toEqual(names)
})

const file = (repo: string, ref: string, ...paths: string[]) => ({
  repo,
  ref,
  paths,
})
const AGE = '"minimumReleaseAge": "3 days"'

it.each([
  ["config:recommended", ""],
  [":semanticCommits", ""],
  ["config:best-practices", AGE],
  ["security:minimumReleaseAgeNpm", AGE],
  [":unpublishSafe", AGE],
  ["github>a/b", file("a/b", "HEAD", "default.json", "renovate.json")],
  ["local>a/b:strict", file("a/b", "HEAD", "strict.json")],
  ["a/b:strict/sub(x, y)", file("a/b", "HEAD", "strict.json")],
  ["github>a/b:x.json5#v1", file("a/b", "v1", "x.json5")],
  ["github>a/b//c/d/e#v1", file("a/b", "v1", "c/d/e.json")],
  ["github>a/b//e", file("a/b", "HEAD", "e.json")],
  ["gitlab>a/b", null],
  ["https://a.example/b.json", null],
  ["./near", null],
  ["@acme", null],
  ["@acme/renovate-config", null],
  ["some-package", null],
])("knows where %s is", (preset, at) => {
  expect(presetAt(preset, "acme/web")).toEqual(at)
})

it("reads presets of presets, each once, and says where it cannot", async () => {
  const forge = fakeForge()
  const put = (key: string, after: string) =>
    forge.texts.set(key, { before: after, after })
  put("a/b:default.json", '{ "extends": ["a/b:next"] }')
  put(
    "a/b:next.json",
    '{ "extends": ["github>a/b"], "minimumReleaseAge": "14 days" }',
  )
  const of = (config: string) => withPresets(forge, "acme/web", [config])
  const read = await of('{ "extends": ["github>a/b"] }')
  expect(read.ok && read.configs?.join()).toContain("14 days")
  expect(forge.calls).toHaveLength(2)
  expect(await of('{ "extends": ["github>a/none"] }')).toEqual({
    ok: true,
    configs: null,
  })
  forge.refuseTexts = true
  expect(await of('{ "extends": ["github>a/b"] }')).toMatchObject({ ok: false })
})
