- A pull request that your rule merges once it is old enough no longer asks you.
  It shows as waiting, with the moment it goes on, and the fixer does not look at
  it again and again until then. At that moment it is judged once more and merges
  by itself if nothing else is in the way. Failing checks, another commit of a
  person or a change of the rule have it judged sooner.
- Over MCP: `judged.verdict` can be `wait`, and `state.reason` can be
  `rule_time`, with the moment in `goesOnAt`.
