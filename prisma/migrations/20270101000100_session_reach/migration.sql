-- Where sessions do not get their key from Kaido.

-- CreateTable
CREATE TABLE "SessionReach" (
    "fixerId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "missed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "triesAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionReach_pkey" PRIMARY KEY ("fixerId","environment")
);
