-- When a session sent the question that is kept. Only adds.

ALTER TABLE "AskKey" ADD COLUMN "askedAt" TIMESTAMP(3);
