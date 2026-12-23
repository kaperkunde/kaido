-- An app may send a report again: the key it gave tells that it is the same one.

ALTER TABLE "Report" ADD COLUMN "sendKeyHash" TEXT;

CREATE INDEX "Report_appId_sendKeyHash_idx" ON "Report"("appId", "sendKeyHash");
