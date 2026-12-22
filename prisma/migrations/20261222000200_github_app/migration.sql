-- AlterTable
ALTER TABLE "ForgeConnection" DROP COLUMN "authKind",
DROP COLUMN "settings",
ADD COLUMN     "accountLogin" TEXT,
ADD COLUMN     "installationId" TEXT,
ALTER COLUMN "tokenBox" DROP NOT NULL,
ALTER COLUMN "webhookSecretBox" DROP NOT NULL;

-- DropEnum
DROP TYPE "ForgeAuthKind";

-- CreateTable
CREATE TABLE "GithubApp" (
    "id" TEXT NOT NULL DEFAULT 'install',
    "appId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "htmlUrl" TEXT NOT NULL,
    "ownerLogin" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretBox" TEXT NOT NULL,
    "privateKeyBox" TEXT NOT NULL,
    "webhookSecretBox" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GithubApp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ForgeSetupState" (
    "stateHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "returnTo" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ForgeSetupState_pkey" PRIMARY KEY ("stateHash")
);

-- CreateIndex
CREATE INDEX "ForgeConnection_installationId_idx" ON "ForgeConnection"("installationId");

-- CreateIndex
CREATE UNIQUE INDEX "ForgeConnection_orgId_installationId_key" ON "ForgeConnection"("orgId", "installationId");

