-- 20261228000800 dropped this column at first. Where it ran like that, the
-- column comes back, empty, so that every install has it until it goes.

ALTER TABLE "App" ADD COLUMN IF NOT EXISTS "allowedTools" TEXT[] DEFAULT ARRAY[]::TEXT[];
