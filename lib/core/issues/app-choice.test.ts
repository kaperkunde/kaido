import { afterAll, beforeAll, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { appChoiceOf, setIssueApp } from "./app-choice"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
  useFakes()
})
afterAll(async () => {
  resetOverrides()
  await test.close()
})

it("has every app to choose from where its repository has none", async () => {
  const mail = await makeApp(test.db, { name: "Mail" })
  const shop = await makeApp(test.db, { name: "Shop", orgId: mail.orgId })
  await makeApp(test.db, { name: "Of others" })
  const issue = await makeIssue(test.db, { appId: mail.id, appUndecided: true })
  const choice = await appChoiceOf(test.db, issue)
  expect(choice!.apps.map(({ name }) => name)).toEqual(["Mail", "Shop"])

  // And each of them is taken.
  const by = { userId: (await makeAdmin(test.db)).id, name: "Sam" }
  expect(
    await setIssueApp(test.db, {
      issueId: issue.id,
      appId: shop.id,
      by,
      now: new Date(),
    }),
  ).toMatchObject({ ok: true })
  // Once it is known there is nothing to choose.
  const known = await test.db.issue.findUniqueOrThrow({
    where: { id: issue.id },
  })
  expect(await appChoiceOf(test.db, known)).toBeNull()
})
