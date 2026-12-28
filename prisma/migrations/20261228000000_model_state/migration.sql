-- How the model does, what it was used for, and which reviews it cut short.
-- Only adds.

CREATE TYPE "ModelTrouble" AS ENUM ('budget', 'key', 'rate', 'outage', 'refused');

CREATE TABLE "ModelState" (
    "id" TEXT NOT NULL DEFAULT 'install',
    "reason" "ModelTrouble",
    "status" INTEGER,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT,
    "stopped" "ModelTrouble",
    "since" TIMESTAMP(3),
    "nextLookAt" TIMESTAMP(3),
    "toldReason" "ModelTrouble",
    "toldAt" TIMESTAMP(3),

    CONSTRAINT "ModelState_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ModelUsage" (
    "month" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" BIGINT NOT NULL DEFAULT 0,
    "outputTokens" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "ModelUsage_pkey" PRIMARY KEY ("month","purpose")
);

ALTER TABLE "ReviewRun" ADD COLUMN "cutOff" BOOLEAN NOT NULL DEFAULT false;
