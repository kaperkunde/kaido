-- A tool that is always allowed is kept with what it did and took at that time.
-- That was not known of those in the old list, so they are asked for anew.
-- The old list, App.allowedTools, stays for one release: the version before
-- reads it.

CREATE TABLE "AllowedTool" (
    "appId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "inputSchema" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AllowedTool_pkey" PRIMARY KEY ("appId","tool")
);

ALTER TABLE "AllowedTool" ADD CONSTRAINT "AllowedTool_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolCall" ADD COLUMN     "inputSchema" TEXT;
