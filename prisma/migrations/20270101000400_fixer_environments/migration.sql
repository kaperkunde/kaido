-- Whether a session provider can make environments for its sessions.

-- AlterTable
ALTER TABLE "FixerConnection" ADD COLUMN     "environments" JSONB;
