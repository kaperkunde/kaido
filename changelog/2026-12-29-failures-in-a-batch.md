- A fix that fails alone in a batch goes back to the fixer with every failure
  seen while the batch was split: each with its links and in how many runs it
  failed with and without the change, the one that repeats first. A check that
  keeps failing with one change no longer counts as passed because it passed
  once. After the fixer runs a job again, the change is tested in a new batch,
  where before the old failure was read again and counted as a second one. When
  such a fix goes to a person, the card names the check that failed in the batch
  and does not recommend the merge.
