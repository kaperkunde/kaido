-- Browsers of reporters who are signed in to the portal. Only adds.

CREATE TABLE "ReporterSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "linkId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReporterSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReporterSession_tokenHash_key" ON "ReporterSession"("tokenHash");
CREATE UNIQUE INDEX "ReporterSession_linkId_key" ON "ReporterSession"("linkId");
