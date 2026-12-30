- Fix and pull request sessions are told to search first and read only the lines
  they need, one large file at a time, so that they fill their context less
  often. The general instructions, or those of a repository, can say otherwise.
