-- A trusted requester can be an email address instead of a GitHub account.
-- Existing entries keep their account; an entry names exactly one of the two.
ALTER TABLE "TrustedRequester" ADD COLUMN "email" TEXT,
ALTER COLUMN "githubId" DROP NOT NULL,
ALTER COLUMN "login" DROP NOT NULL;

ALTER TABLE "TrustedRequester" ADD CONSTRAINT "TrustedRequester_one_identity"
  CHECK (("email" IS NULL) = ("githubId" IS NOT NULL AND "login" IS NOT NULL)
    AND ("githubId" IS NULL) = ("login" IS NULL));

CREATE INDEX "TrustedRequester_orgId_email_idx" ON "TrustedRequester"("orgId", "email");
