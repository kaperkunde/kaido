- Conflicts that the fixer solved no longer count as a failed try when the base
  branch moves on, so an agreed merge does not come back to you for them. The
  fixer waits until nobody has pushed to a person's pull request for an hour,
  and conflicts take at most half of the day's scheduled runs. Where you only
  pressed Merge and the fixer also changed files that were not in conflict, it
  names them and asks for one more press. With the work on pull requests off,
  it starts no session for a merge that only the rule wanted.
