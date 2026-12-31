- A pull request no longer waits for a check whose job was renamed or taken out
  of the workflows, on the base branch or by the pull request itself. The job has
  to have run under its new name. A check that a job still has, and one that is
  named in the repository's settings, block as before.
