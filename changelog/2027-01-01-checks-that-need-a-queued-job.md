- **A check that needs another job is waited for:** a required or slow check that
  only shows once another job is done no longer counts as missing while that job is
  queued or runs within its limit. Fixes, merges you asked for and merges that are
  tested together wait for it, for 3 days at most in the queue. One that never runs
  still stops the merge.
