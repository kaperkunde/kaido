-- Mail to admins: a daily summary, and events they choose. Only adds.

CREATE TABLE "AdminMailChoice" (
    "userId" TEXT NOT NULL,
    "daily" BOOLEAN NOT NULL DEFAULT true,
    "dailyTime" TEXT NOT NULL DEFAULT '08:00',
    "timezone" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminMailChoice_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "AdminMailEvent" (
    "userId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "since" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminMailEvent_pkey" PRIMARY KEY ("userId","event")
);

CREATE TABLE "AdminMail" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "orgId" TEXT,
    "issueId" TEXT,
    "title" TEXT,
    "detail" TEXT,
    "path" TEXT,
    "status" "NotificationStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "AdminMail_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AdminMailWatch" (
    "id" TEXT NOT NULL,
    "asking" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminMailWatch_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AdminMail_status_nextAttemptAt_idx" ON "AdminMail"("status", "nextAttemptAt");

CREATE INDEX "AdminMail_issueId_idx" ON "AdminMail"("issueId");

CREATE UNIQUE INDEX "AdminMail_userId_key_key" ON "AdminMail"("userId", "key");

ALTER TABLE "AdminMailChoice" ADD CONSTRAINT "AdminMailChoice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AdminMailEvent" ADD CONSTRAINT "AdminMailEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AdminMail" ADD CONSTRAINT "AdminMail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AdminMail" ADD CONSTRAINT "AdminMail_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AdminMail" ADD CONSTRAINT "AdminMail_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

