- Fix sessions merge the newest base branch once, just before their final checks,
  and then push even if it has moved again. So fewer pull requests have conflicts
  from the start. Sessions on a pull request do so only if there is a conflict.
  The general instructions, or those of a repository, can say otherwise.
