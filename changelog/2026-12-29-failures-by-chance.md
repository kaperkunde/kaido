- A check that failed twice with a change in a batch, and then passed, only
  counts against the change where it also passed without it: in another test of
  the batch, or on the target branch itself.
- What failed with a change in a batch still counts when it is tested again,
  after its session waited for checks or somebody pressed Merge: it then has to
  pass twice before it lands. A new commit starts anew.
