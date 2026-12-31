-- The fixer can put a dependency bot's update on hold: until what, and the
-- title it had then, by which another version is known. Both are null on a
-- person's hold. The release before never reads them.

ALTER TABLE "PullHold" ADD COLUMN "why" TEXT,
ADD COLUMN "title" TEXT;
