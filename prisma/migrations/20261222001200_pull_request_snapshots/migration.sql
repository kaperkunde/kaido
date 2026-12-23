-- A repository's open pull requests, as last read from its forge.
CREATE TABLE "PullRequestSnapshot" (
    "repoId" TEXT NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "readAt" TIMESTAMP(3),
    "triedAt" TIMESTAMP(3),
    "staleAt" TIMESTAMP(3),
    "error" TEXT,
    "truncated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PullRequestSnapshot_pkey" PRIMARY KEY ("repoId")
);

ALTER TABLE "PullRequestSnapshot" ADD CONSTRAINT "PullRequestSnapshot_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
