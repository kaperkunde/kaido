-- Sessions that no fix run is on any more and whose provider did not answer
-- when Kaido stopped them: it tries again. The release before never reads it.

CREATE TABLE "LeftSession" (
    "id" TEXT NOT NULL,
    "fixerId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "triedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeftSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LeftSession_fixerId_sessionId_key" ON "LeftSession"("fixerId", "sessionId");
