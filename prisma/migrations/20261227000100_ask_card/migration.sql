-- What a person is asked, as a checked form. Only adds. A suggestion that
-- waits already has none: the scheduler completes it.

ALTER TABLE "Verdict" ADD COLUMN "ask" JSONB;
ALTER TABLE "Verdict" ADD COLUMN "askTries" INTEGER NOT NULL DEFAULT 0;

-- No card without a summary, a question and a recommendation.
ALTER TABLE "Verdict" ADD CONSTRAINT "Verdict_ask_complete" CHECK (
  "ask" IS NULL OR (
    COALESCE("ask" ->> 'summary', '') <> ''
    AND COALESCE("ask" ->> 'question', '') <> ''
    AND COALESCE("ask" -> 'recommended' ->> 'action', '') <> ''
  )
);

ALTER TABLE "PullRun" ADD COLUMN "ask" JSONB;
