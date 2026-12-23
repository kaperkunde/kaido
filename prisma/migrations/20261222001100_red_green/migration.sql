-- CreateEnum
CREATE TYPE "FixStep" AS ENUM ('reproduce', 'fix');

-- CreateEnum
CREATE TYPE "ReproResult" AS ENUM ('reproduced', 'not_reproduced');

-- AlterEnum
ALTER TYPE "FixState" ADD VALUE 'reproduced';
ALTER TYPE "FixState" ADD VALUE 'not_reproduced';

-- AlterTable
ALTER TABLE "Repo" ADD COLUMN     "redGreen" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "onlyReproduced" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "testable" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "FixRun" ADD COLUMN     "step" "FixStep" NOT NULL DEFAULT 'fix',
ADD COLUMN     "reproduceOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "testResult" "ReproResult",
ADD COLUMN     "testBranch" TEXT,
ADD COLUMN     "testSha" TEXT,
ADD COLUMN     "testFiles" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "testNote" TEXT,
ADD COLUMN     "testTaskText" TEXT;

-- AlterTable
ALTER TABLE "Verdict" ADD COLUMN     "fixerNoteStep" "FixStep";
