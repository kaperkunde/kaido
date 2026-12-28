-- A merge that was asked for and stopped only because its checks were not done
-- in time is asked for again, as such a merge stays now: it is looked at, and
-- goes on once they are, at the same commit and with every rule before a merge.
-- Only the newest run of a pull request, so nothing decided since is undone. No
-- run gets a merge that nobody asked for. Changes no table.

UPDATE "PullRun" AS run
SET "state" = 'checking',
    "activeKey" = run."repoId" || '#' || run."prNumber",
    "blockedOn" = 'The checks did not finish in time.',
    "stuck" = '{"code":"late"}',
    "outcome" = NULL,
    "finishedAt" = NULL,
    "version" = run."version" + 1
WHERE run."state" = 'stopped'
  AND run."merge"
  AND run."outcome" = 'Not merged. The checks did not finish in time.'
  AND NOT EXISTS (
    SELECT 1 FROM "PullRun" AS other
    WHERE other."repoId" = run."repoId"
      AND other."prNumber" = run."prNumber"
      AND other."id" <> run."id"
      AND (
        other."activeKey" IS NOT NULL
        OR (other."createdAt", other."id") > (run."createdAt", run."id")
      )
  );
