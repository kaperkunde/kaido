-- Cards that wait for a fix of something the fixer filed had the reviewer's notes
-- below the question. They stay in "reasoning", which the card's details show.

UPDATE "Verdict"
SET "ask" = "ask" - 'why'
WHERE "state" = 'awaiting_review'
  AND starts_with(
    "ask" ->> 'why',
    'The fixer filed this, so a person approves a fix for it.'
  );
