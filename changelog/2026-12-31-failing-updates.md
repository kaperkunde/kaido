- A dependency update by Renovate or Dependabot whose checks failed goes to the
  fixer as soon as all its checks are in, not at the next scheduled look, and
  nobody is asked first. It waits where another open pull request makes the same
  update.
- The fixer says whether such an update should be made at all. It gets it green
  for a merge, puts it on hold and says until what, or asks you whether to ignore
  that version. A hold of the fixer's ends by itself with the next version or
  once the checks pass.
