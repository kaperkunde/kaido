-- An app's key may say that a report comes from an account the app trusts.
-- Off until an admin turns it on for the key. Only adds.

ALTER TABLE "ApiKey" ADD COLUMN "trustedAt" TIMESTAMP(3);
ALTER TABLE "ApiKey" ADD COLUMN "trustedByName" TEXT;

ALTER TABLE "Report" ADD COLUMN "vouchedKeyId" TEXT;
