-- A session gets its key with a code that works once. Only adds and loosens.

ALTER TABLE "AskKey" ALTER COLUMN "keyHash" DROP NOT NULL;
ALTER TABLE "AskKey" ADD COLUMN "codeHash" TEXT;
ALTER TABLE "AskKey" ADD COLUMN "codeUntil" TIMESTAMP(3);
CREATE UNIQUE INDEX "AskKey_codeHash_key" ON "AskKey"("codeHash");

ALTER TABLE "ToolKey" ALTER COLUMN "keyHash" DROP NOT NULL;
