import { IDLE } from "@kaperkunde/next-kit"
import { checkRateLimit, resetRateLimits } from "@kaperkunde/security"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { createAdmin, createAuth } from "@/lib/core/auth"
import {
  mailSignIn,
  sessionEmail,
  startSession,
} from "@/lib/core/portal/account"
import { findApp } from "@/lib/core/portal/apps"
import { submitReport } from "@/lib/core/portal/submit"
import type { Db } from "@/lib/db"
import { signedInEmail } from "@/lib/server/reporter"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { signIn } from "./auth"
import { confirmEarlier, confirmLink, sendReport, signInByLink } from "./portal"

// The forms that sign in or mail a sign-in link, with a browser's cookies.

const web = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  /** Where the last redirect went. */
  went: "",
  /** An admin's session: Better Auth reads the header itself. */
  headers: new Headers(),
  later: [] as (() => Promise<void>)[],
  db: null as unknown,
}))
vi.mock("next/headers", () => ({
  headers: async () => web.headers,
  cookies: async () => ({
    get: (name: string) =>
      web.jar.has(name) ? { value: web.jar.get(name) } : undefined,
    set: (name: string, value: string) => web.jar.set(name, value),
    delete: (name: string) => web.jar.delete(name),
  }),
}))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => void (web.went = to),
}))
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => web.later.push(work),
}))
vi.mock("@/lib/db", () => ({ getDb: () => web.db }))
vi.mock("@/lib/server/auth", async () => {
  const { createAuth } = await import("@/lib/core/auth")
  return { getAuth: () => createAuth(web.db as Db) }
})

const ANN = "ann@example.org"
const EVE = "eve@example.org"
const COOKIE = "kaido_reporter"

let test: TestDb
let mail: ReturnType<typeof useFakes>["mail"]
let org: string
let slug: string

beforeAll(async () => {
  test = await createTestDb()
  web.db = test.db
  const app = await makeApp(test.db, {
    portalEnabled: true,
    acceptedTrust: ["verified_email", "unverified_email"],
  })
  slug = app.slug
  org = (
    await test.db.organization.findUniqueOrThrow({ where: { id: app.orgId } })
  ).slug
})
afterAll(async () => {
  resetOverrides()
  await test.close()
})
beforeEach(() => {
  resetRateLimits()
  mail = useFakes().mail
  web.jar.clear()
  web.headers = new Headers()
  web.later.length = 0
})

const form = (fields: Record<string, string>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) data.set(name, value)
  return data
}
const lastToken = () =>
  new URL(mail.at(-1)!.cta!.url).searchParams.get("token")!
const signedInAs = async () =>
  web.jar.has(COOKIE) ? sessionEmail(test.db, web.jar.get(COOKIE)!) : null
const signInAs = async (email: string) =>
  web.jar.set(COOKIE, (await startSession(test.db, { email }))!.token)

let sent = 0
async function reportLink(email: string) {
  await submitReport(test.db, {
    app: (await findApp(test.db, org, slug))!,
    text: `Something number ${++sent} is broken here.`,
    email,
    honeypot: "",
    ip: `198.51.100.${sent}`,
  })
  return { org, app: slug, token: lastToken() }
}

it("confirms a report without replacing another session unasked", async () => {
  await signInAs(ANN)
  const link = await reportLink(EVE)
  expect(await confirmLink(IDLE, form(link))).toMatchObject({ status: "ok" })
  expect(await signedInAs()).toBe(ANN)

  const agreed = { ...(await reportLink(EVE)), replaces: ANN }
  await confirmLink(IDLE, form(agreed))
  expect(await signedInAs()).toBe(EVE)
})

it("signs in who confirms and has no session", async () => {
  await confirmLink(IDLE, form(await reportLink(EVE)))
  expect(await signedInAs()).toBe(EVE)
})

it("asks before a sign-in link replaces another session", async () => {
  await confirmLink(IDLE, form(await reportLink(EVE)))
  await signInAs(ANN)
  await mailSignIn(test.db, EVE)
  const token = lastToken()
  expect(await signInByLink(IDLE, form({ token }))).toMatchObject({
    status: "error",
  })
  expect(await signedInAs()).toBe(ANN)
  // Refused, but not used up.
  await signInByLink(IDLE, form({ token, replaces: ANN }))
  expect(await signedInAs()).toBe(EVE)
})

it("mails a link for an earlier report only to who is signed in with it", async () => {
  await reportLink(EVE)
  const { id } = await test.db.report.findFirstOrThrow({
    where: { reporter: { email: EVE }, confirmedAt: null },
    orderBy: { createdAt: "desc" },
  })
  mail.length = 0
  const ask = () => confirmEarlier(IDLE, form({ report: id }))
  expect(await ask()).toMatchObject({ status: "error" })
  await signInAs(ANN)
  expect(await ask()).toMatchObject({ status: "error" })
  expect(mail).toEqual([])
  await signInAs(EVE)
  expect(await ask()).toMatchObject({ status: "ok" })
  expect(mail.map(({ to }) => to)).toEqual([EVE])
})

const askLink = (email: string) => signIn(IDLE, form({ email, intent: "link" }))

it("answers before it looks the address up and mails", async () => {
  await confirmLink(IDLE, form(await reportLink(EVE)))
  mail.length = 0
  expect(await askLink(EVE)).toEqual(await askLink("nobody@example.org"))
  expect(mail).toEqual([])
  for (const work of web.later) await work()
  expect(mail.map(({ to }) => to)).toEqual([EVE])
})

it("counts sign-in links and other mail to an address together", async () => {
  await reportLink(EVE)
  await reportLink(EVE)
  for (let i = 0; i < 3; i++) {
    expect(await askLink(EVE.toUpperCase())).toMatchObject({ status: "ok" })
  }
  mail.length = 0
  expect(await askLink(EVE)).toMatchObject({ code: "RATE_LIMITED" })
  for (const work of web.later.splice(3)) await work()
  expect(mail).toEqual([])
})

it("keeps an admin's links apart from reports with their address", async () => {
  const ada = "ada@example.org"
  await test.db.user.create({
    data: { id: "ada", name: "Ada", email: ada, emailVerified: true },
  })
  for (let i = 0; i < 5; i++) {
    await reportLink(ada)
    await reportLink(EVE)
  }
  mail.length = 0
  // Says the same to both, so it does not tell who is an admin.
  const { values: _, ...toEve } = (await askLink(EVE)) as { values?: object }
  for (let i = 0; i < 5; i++) {
    expect(await askLink(ada)).toMatchObject(toEve)
  }
  expect(await askLink(ada)).toMatchObject({ code: "RATE_LIMITED" })
  for (const work of web.later) await work()
  expect(mail.map(({ to }) => to)).toEqual(Array(5).fill(ada))
})

/** More counters than the limits' store holds. */
const fillStore = () => {
  for (let i = 0; i < 10_000; i++) {
    checkRateLimit(`other:${i}`, { max: 5, windowMs: 60 * 60 * 1000 })
  }
}
const tryPassword = async (ip: string, email: string) => {
  web.headers = new Headers({ "x-forwarded-for": ip })
  const state = await signIn(IDLE, form({ email, password: "not the one" }))
  return (state as { code?: string }).code
}

it("counts password tries by network", async () => {
  for (let i = 1; i <= 10; i++) {
    expect(await tryPassword(`2001:db8:1:2::${i}`, `p${i}@example.org`)).toBe(
      "UNAUTHORIZED",
    )
  }
  expect(await tryPassword("2001:db8:1:2:9::1", "p11@example.org")).toBe(
    "RATE_LIMITED",
  )
  expect(await tryPassword("2001:db8:1:3::1", "p12@example.org")).toBe(
    "UNAUTHORIZED",
  )
})

it("keeps what it counted for an address, whatever else is counted", async () => {
  for (let i = 1; i <= 10; i++) {
    expect(await tryPassword(`198.51.100.${i}`, EVE)).toBe("UNAUTHORIZED")
  }
  web.headers = new Headers()
  for (let i = 0; i < 5; i++) await askLink(ANN)
  fillStore()
  expect(await tryPassword("198.51.100.99", EVE.toUpperCase())).toBe(
    "RATE_LIMITED",
  )
  web.headers = new Headers()
  // The message of an admin's links: other mail has another.
  expect(await askLink(ANN)).toMatchObject({
    code: "RATE_LIMITED",
    error: expect.stringContaining("Too many attempts"),
  })
})

it("takes an admin's own address on the portal as confirmed", async () => {
  const bea = "bea@example.org"
  const auth = createAuth(test.db)
  const password = "a long enough password"
  await createAdmin(auth, {
    name: "Bea",
    email: bea,
    password,
    verify: password,
  })
  const response = await auth.api.signInEmail({
    body: { email: bea, password },
    asResponse: true,
  })
  const report = (email: string) =>
    sendReport(
      IDLE,
      form({ org, app: slug, email, text: `Bea met problem ${++sent}.` }),
    )
  const trustOf = async (email: string) =>
    (
      await test.db.report.findFirst({
        where: { reporter: { email } },
        orderBy: { createdAt: "desc" },
      })
    )?.trust

  // Typed by a stranger it proves nothing.
  await report(bea)
  expect(mail.map(({ to }) => to)).toEqual([bea])
  expect(await trustOf(bea)).toBe("unverified_email")

  mail.length = 0
  web.headers = new Headers({
    cookie: response.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .join("; "),
  })
  expect(await signedInEmail()).toBe(bea)
  await report(bea)
  expect(mail).toEqual([])
  expect(await trustOf(bea)).toBe("verified_email")

  // Another address is still not theirs.
  await report(EVE)
  expect(mail.map(({ to }) => to)).toEqual([EVE])

  // Signed in as a reporter too, that address is the one offered.
  await signInAs(ANN)
  expect(await signedInEmail()).toBe(ANN)
})

it("goes back to a request after signing in, and to no other address", async () => {
  const [email, password] = ["back@example.org", "correct horse battery"]
  const created = await createAdmin(createAuth(test.db), {
    name: "Back",
    email,
    password,
    verify: password,
  })
  expect(created).toMatchObject({ ok: true })
  for (const [resume, to] of [
    ["connect=abc123", "/settings/fixer/connect/abc123"],
    ["pcp=abc123", "/settings/pcp/connect/abc123"],
    ["tools=abc123", "/settings/pcp/tools/abc123"],
    ["connect=..%2F..%2Fapps", "/overview"],
    ["pcp=..%2F..%2Fapps", "/overview"],
    ["connect=https%3A%2F%2Fevil.example", "/overview"],
    ["", "/overview"],
  ] as const) {
    await signIn(IDLE, form({ email, password, resume, intent: "password" }))
    expect(web.went).toBe(to)
  }
})
