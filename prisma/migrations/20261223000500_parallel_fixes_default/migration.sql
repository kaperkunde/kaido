-- A new repository runs three fixes at once. Those that exist keep their number.

ALTER TABLE "Repo" ALTER COLUMN "parallelFixes" SET DEFAULT 3;
