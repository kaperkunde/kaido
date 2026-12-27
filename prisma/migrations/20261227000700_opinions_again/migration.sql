-- An empty code search was taken for "not used", which a merge or a close can
-- rest on, and no row says so. They are made again, for open pull requests
-- only, as nothing else is looked at. What they say holds until then. Not at
-- once: the old version still runs while this does, and would do it again.

UPDATE "PullOpinion"
SET "pending" = true,
    "tries" = 0,
    "limited" = false,
    "retryAt" = (now() AT TIME ZONE 'utc') + INTERVAL '10 minutes'
WHERE "verdict" IN ('merge', 'close') AND NOT "pending";
