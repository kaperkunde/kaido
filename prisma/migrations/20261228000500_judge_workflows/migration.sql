-- Routine workflow changes of the fixer that merge without a person, where a
-- repository allows it, and what the model said of each. Only adds.

ALTER TABLE "Repo" ADD COLUMN "judgeWorkflows" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WorkflowJudgement" (
    "repoId" TEXT NOT NULL,
    "diff" TEXT NOT NULL,
    "routine" BOOLEAN NOT NULL,
    "why" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowJudgement_pkey" PRIMARY KEY ("repoId","diff")
);

ALTER TABLE "WorkflowJudgement" ADD CONSTRAINT "WorkflowJudgement_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
