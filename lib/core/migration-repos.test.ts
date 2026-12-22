import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Repositories moving to the organization, on an install that already has data.

const MOVE = "20261222000500_org_repositories"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name","pullBotIssues","pushIssuesToForge")
    VALUES ('app1','org1','aj','AJ',true,true), ('app2','org1','web','Web',false,false);
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","appId","connectionId","fullName","syncState","syncedAt",
      "webhookExternalId","fixingEnabled","strategy","baseBranch","targetBranch",
      "requiredChecks","protectedPaths","fixerEnvironmentId")
    VALUES
    ('repo1','app1','con1','acme/AJ','webhook','2026-12-20 10:00','hook-1',true,
      'merge_dev','main','dev',ARRAY['ci'],ARRAY['infra/**'],'env_one'),
    ('repo2','app1','con1','acme/common-public','polling',NULL,NULL,false,
      'pr','trunk',NULL,ARRAY[]::text[],ARRAY[]::text[],'env_two'),
    ('repo3','app2','con1','acme/web','webhook',NULL,'hook-3',false,
      'pr','main',NULL,ARRAY[]::text[],ARRAY[]::text[],NULL);
  INSERT INTO "Issue" ("id","orgId","appId","number","lastReportAt",
      "forgeRepoId","forgeNumber","forgeUrl")
    VALUES ('iss1','org1','app1',1,now(),'repo1',7,'https://example.test/7');
  INSERT INTO "Reporter" ("id","appId","externalId","trust")
    VALUES ('per1','app1','forge:sam','forge_account');
  INSERT INTO "Report" ("id","appId","issueId","reporterId","repoId","forgeRef",
      "channel","trust","text")
    VALUES ('rep1','app1','iss1','per1','repo1','issue:7','forge','forge_account','Broken');
  INSERT INTO "Verdict" ("id","issueId","source","kind","repoId","reasoning","state")
    VALUES ('ver1','iss1','ai','fix','repo1','Because','executed');
  INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","verdictId",
      "strategy","baseBranch","updatedAt")
    VALUES ('run1','org1',1,'iss1','repo1','ver1','merge_dev','main',now());
`

describe("repositories moving to the organization", () => {
  it("keeps every id, link and setting", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === MOVE)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    const rows = async (sql: string) => (await pg.query(sql)).rows
    const repos = `SELECT "id","connectionId","fullName","syncState","syncedAt",
      "webhookExternalId","fixingEnabled","fixerKind","strategy","baseBranch",
      "targetBranch","requiredChecks","protectedPaths","fixerEnvironmentId",
      "createdAt" FROM "Repo" ORDER BY "id"`
    const history = `SELECT r."repoId" a, i."forgeRepoId" b, v."repoId" c,
      f."repoId" d, i."appId" e, i."forgeNumber" f
      FROM "Report" r, "Issue" i, "Verdict" v, "FixRun" f`
    const before = [await rows(repos), await rows(history)]

    await pg.exec(all[at]!.sql)

    expect([await rows(repos), await rows(history)]).toEqual(before)
    expect(
      await rows(
        `SELECT "id","orgId","pullIssues","pullBotIssues","pullIssuesSince"
         FROM "Repo" ORDER BY "id"`,
      ),
    ).toEqual(
      [
        ["repo1", true],
        ["repo2", true],
        ["repo3", false],
      ].map(([id, bots]) => ({
        id,
        orgId: "org1",
        pullIssues: true,
        pullBotIssues: bots,
        pullIssuesSince: null,
      })),
    )
    expect(
      await rows(`SELECT "appId","repoId" FROM "AppRepo" ORDER BY "repoId"`),
    ).toEqual([
      { appId: "app1", repoId: "repo1" },
      { appId: "app1", repoId: "repo2" },
      { appId: "app2", repoId: "repo3" },
    ])
    expect(await rows(`SELECT "appUndecided" FROM "Issue"`)).toEqual([
      { appUndecided: false },
    ])
    expect(
      await rows(`SELECT "pushIssuesToForge" FROM "App" ORDER BY "id"`),
    ).toEqual([{ pushIssuesToForge: true }, { pushIssuesToForge: false }])

    // Another spelling of a linked repository is refused.
    await expect(
      pg.exec(`INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
        VALUES ('repo4','org1','con1','ACME/aj')`),
    ).rejects.toThrow(/lower_fullName/)
    // Deleting an app removes its links, not the repository.
    await pg.exec(`DELETE FROM "App" WHERE "id" = 'app2'`)
    expect(await rows(`SELECT count(*)::int n FROM "Repo"`)).toEqual([{ n: 3 }])
    expect(await rows(`SELECT count(*)::int n FROM "AppRepo"`)).toEqual([
      { n: 2 },
    ])
    await pg.close()
  })
})
