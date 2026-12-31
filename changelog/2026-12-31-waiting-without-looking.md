- Fix and pull request sessions are told to wait for a long command in one call,
  to end once their work is pushed, and to give up on a CI job that no machine
  picks up within 5 minutes. The general instructions, or those of a repository,
  can say otherwise.
