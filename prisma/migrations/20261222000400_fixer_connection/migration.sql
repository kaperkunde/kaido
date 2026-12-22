-- CreateTable
CREATE TABLE "FixerConnection" (
    "id" TEXT NOT NULL DEFAULT 'install',
    "signedIn" BOOLEAN NOT NULL DEFAULT false,
    "detail" TEXT,
    "checkedAt" TIMESTAMP(3),
    "loginUrl" TEXT,
    "loginExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixerConnection_pkey" PRIMARY KEY ("id")
);

