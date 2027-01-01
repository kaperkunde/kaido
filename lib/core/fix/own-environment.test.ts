import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { overrides } from "@/lib/core/overrides"
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import { makeConnection, makeRepo } from "@/test/factories"
import type { FakeFixer } from "@/test/fake-fixer"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"

import { environmentAt } from "./choose"
import { fixerProviders } from "./connection"
import { INSTALL } from "./fixer"
import { makeOwnEnvironment } from "./own-environment"

/** An environment a provider makes for Kaido, once an admin approved it. */

const now = new Date("2027-01-01T20:00:00Z")
const url = process.env.KAIDO_URL
const HOST = "kaido.example.org"
let test: TestDb
let main: FakeFixer
let other: FakeFixer

const site = (value: string | undefined) => {
  process.env.KAIDO_URL = value
  resetEnv()
}

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  main = useFakes().fixer
  other = fakeFixer()
  overrides.fixers = { other }
  site(`https://${HOST}`)
  await test.db.repo.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.sessionReach.deleteMany()
  await test.db.fixerConnection.create({
    data: { id: "other", position: 1, privateRepos: false },
  })
})
afterEach(() => site(url))

const offerAt = async (id: string) =>
  (await fixerProviders(test.db, now, 0)).find((one) => one.id === id)!
    .environmentOffer

const repo = (fullName: string, data: Parameters<typeof makeRepo>[1] = {}) =>
  makeRepo(test.db, { fullName, private: false, ...data })

const at = async (repoId: string, provider: string) =>
  environmentAt(
    await test.db.repo.findUniqueOrThrow({ where: { id: repoId } }),
    provider,
  )

/** Yes to what is shown now. */
async function approve(provider: string) {
  const offer = (await offerAt(provider))!
  const repos = offer.repos.map(({ id }) => id)
  return makeOwnEnvironment(test.db, { provider, host: offer.host, repos }, now)
}

const cutOffAt = (fixerId: string, environment: string) =>
  test.db.sessionReach.create({
    data: { fixerId, environment, missed: ["a", "b"], triesAt: now },
  })

describe("an environment made for Kaido", () => {
  it("is offered only where the provider makes them, and only by looking nothing is made", async () => {
    const { id } = await repo("acme/app")
    expect(await offerAt(INSTALL)).toBeNull()
    main.about = { environments: { repos: null } }
    expect(await offerAt(INSTALL)).toEqual({
      host: HOST,
      repos: [{ id, name: "acme/app", replaces: null }],
      later: 0,
    })
    expect(await offerAt("other")).toBeNull()
    expect(main.environments).toEqual([])
    // It no longer says so.
    main.about = {}
    expect(await offerAt(INSTALL)).toBeNull()
  })

  it("needs a host that a cloud session can reach", async () => {
    await repo("acme/app")
    main.about = { environments: { repos: null } }
    for (const address of [
      `http://${HOST}`,
      `https://${HOST}:8443`,
      "https://kaido.internal",
      "https://192.168.1.4",
    ]) {
      site(address)
      expect(await offerAt(INSTALL), address).toBeNull()
    }
  })

  it("is used by the next sessions of each repository, at that provider", async () => {
    const first = await repo("acme/a")
    const second = await repo("acme/b", {
      fixerEnvironments: { third: "env_x" },
    })
    other.about = { environments: { repos: 10 } }
    expect(await approve("other")).toEqual({
      ok: true,
      environment: "env_made_1",
      repos: 2,
      note: "Private to this account.",
    })
    expect(other.environments).toEqual([
      {
        name: expect.stringMatching(/^Kaido kaido\.example\.org [0-9a-f]{8}$/),
        host: HOST,
        repos: ["acme/a", "acme/b"],
      },
    ])
    expect(await at(first.id, "other")).toBe("env_made_1")
    expect(await at(second.id, "other")).toBe("env_made_1")
    expect(await at(second.id, "third")).toBe("env_x")
    expect(await at(first.id, INSTALL)).toBeNull()
    expect(await offerAt("other")).toBeNull()

    // A new repository is not in it: that takes another one, and another yes.
    await repo("acme/c")
    await approve("other")
    expect(other.environments.map(({ repos }) => repos)).toEqual([
      ["acme/a", "acme/b"],
      ["acme/c"],
    ])
  })

  it("serves every repository where it is not bound to any", async () => {
    const first = await repo("acme/a")
    main.about = { environments: { repos: null } }
    await approve(INSTALL)
    const second = await repo("acme/b")
    await approve(INSTALL)
    expect(main.environments).toHaveLength(1)
    expect(main.environments[0]).not.toHaveProperty("repos")
    expect(await at(first.id, INSTALL)).toBe("env_made_1")
    expect(await at(second.id, INSTALL)).toBe("env_made_1")
  })

  it("leaves out what the provider may not have or could not start", async () => {
    other.about = { environments: { repos: 2 } }
    await repo("acme/private", { private: true })
    await repo("acme/unknown", { private: null })
    await repo("acme/off", { fixingEnabled: false })
    await repo("acme/forgejo", {
      connectionId: (await makeConnection(test.db, { provider: "forgejo" })).id,
    })
    const dev = await repo("acme/dev", { baseBranch: "dev" })
    await test.db.pullRequestSnapshot.create({
      data: { repoId: dev.id, mainBranch: "main" },
    })
    expect(await offerAt("other")).toBeNull()

    for (const name of ["a/app", "b/app", "b/lib", "c/web"]) await repo(name)
    const offer = (await offerAt("other"))!
    // Two of one name have no room beside each other, and two is the most.
    expect(offer.repos.map(({ name }) => name)).toEqual(["a/app", "b/lib"])
    expect(offer.later).toBe(2)
  })

  it("keeps an environment an admin chose, unless it is cut off", async () => {
    const { id } = await repo("acme/a", { fixerEnvironmentId: "env_mine" })
    main.about = { environments: { repos: null } }
    expect(await offerAt(INSTALL)).toBeNull()
    await cutOffAt(INSTALL, "env_mine")
    expect((await offerAt(INSTALL))!.repos).toEqual([
      { id, name: "acme/a", replaces: "env_mine" },
    ])
    expect(await approve(INSTALL)).toMatchObject({ ok: true, repos: 1 })
    expect(await at(id, INSTALL)).toBe("env_made_1")

    // The one that was made does not do either: the same again would not help.
    await cutOffAt(INSTALL, "env_made_1")
    expect(await approve(INSTALL)).toMatchObject({ code: "CONFLICT" })
  })

  it("makes nothing but what was approved", async () => {
    const { id } = await repo("acme/a")
    main.about = { environments: { repos: null } }
    await offerAt(INSTALL)
    const ask = (host: string, repos: string[], provider = INSTALL) =>
      makeOwnEnvironment(test.db, { provider, host, repos }, now)
    expect(await ask("evil.example.org", [id])).toMatchObject({
      code: "CONFLICT",
    })
    expect(await ask(HOST, [])).toMatchObject({ code: "CONFLICT" })
    expect(await ask(HOST, [id], "gone")).toMatchObject({ code: "NOT_FOUND" })
    await repo("acme/b")
    expect(await ask(HOST, [id])).toMatchObject({ code: "CONFLICT" })
    expect(main.environments).toEqual([])
  })

  it("changes no repository when it could not be made, or was set meanwhile", async () => {
    const first = await repo("acme/a")
    const second = await repo("acme/b")
    main.about = { environments: { repos: null } }
    main.broken = "You are signed out there."
    expect(await approve(INSTALL)).toMatchObject({
      code: "INVALID",
      message: "You are signed out there.",
    })
    expect(await at(first.id, INSTALL)).toBeNull()

    main.broken = null
    const make = main.makeEnvironment
    main.makeEnvironment = async (asked) => {
      await test.db.repo.update({
        where: { id: first.id },
        data: { fixerEnvironmentId: "env_theirs" },
      })
      return make(asked)
    }
    expect(await approve(INSTALL)).toMatchObject({ ok: true, repos: 1 })
    expect(await at(first.id, INSTALL)).toBe("env_theirs")
    expect(await at(second.id, INSTALL)).toBe("env_made_1")
  })
})
