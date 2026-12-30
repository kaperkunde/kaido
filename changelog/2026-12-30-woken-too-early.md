- A fix that waits until another one is merged keeps waiting when that one's pull
  request goes to a person. Before, it went on at once, without the change it
  needed. When the wait ends, its session is told the commit of the merge.
- A fixer that waited for an issue is no longer told that the change is live
  where Kaido only knows that the issue is closed as fixed. It is told to check
  that a package is published, and how to wait for it.
