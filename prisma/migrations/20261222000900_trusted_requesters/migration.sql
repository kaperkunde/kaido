-- Trusted requesters. A new table, new columns (all null or with a default) and
-- one new channel. Nothing that exists is changed.
ALTER TYPE "Channel" ADD VALUE 'admin';

ALTER TABLE "Report" ADD COLUMN "authorId" TEXT,
ADD COLUMN "authorLogin" TEXT,
ADD COLUMN "authorAssociation" TEXT,
ADD COLUMN "postedVia" TEXT,
ADD COLUMN "vouchedHash" TEXT,
ADD COLUMN "openedAt" TIMESTAMP(3),
ADD COLUMN "editedByOtherAt" TIMESTAMP(3),
ADD COLUMN "repliedAt" TIMESTAMP(3),
ADD COLUMN "adminId" TEXT;

ALTER TABLE "Verdict" ADD COLUMN "trustedRequesterId" TEXT,
ADD COLUMN "trustedName" TEXT,
ADD COLUMN "reviewerSaid" TEXT;

ALTER TABLE "FixRun" ADD COLUMN "trustedPerson" TEXT,
ADD COLUMN "trustedRequesterId" TEXT,
ADD COLUMN "trustedName" TEXT,
ADD COLUMN "trustedReportIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "TrustedRequester" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "appId" TEXT,
    "githubId" TEXT NOT NULL,
    "login" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "avatarUrl" TEXT,
    "accountCreatedAt" TIMESTAMP(3),
    "dailyCap" INTEGER NOT NULL DEFAULT 5,
    "proposedById" TEXT NOT NULL,
    "proposedByName" TEXT NOT NULL,
    "proposedViaMcp" BOOLEAN NOT NULL DEFAULT false,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedById" TEXT,
    "confirmedByName" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "removedById" TEXT,
    "removedByName" TEXT,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "TrustedRequester_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TrustedRequester_orgId_githubId_idx" ON "TrustedRequester"("orgId", "githubId");

CREATE INDEX "FixRun_orgId_trustedPerson_createdAt_idx" ON "FixRun"("orgId", "trustedPerson", "createdAt");

ALTER TABLE "TrustedRequester" ADD CONSTRAINT "TrustedRequester_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
