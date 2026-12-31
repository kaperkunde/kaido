- Fix and pull request sessions have one rule for a test that was broken or
  flaky before: check it by itself on the newest code, leave it to a branch that
  fixes it already, and else fix it only where their own checks need that, or
  report it once. The general instructions, or those of a repository, can say
  otherwise.
