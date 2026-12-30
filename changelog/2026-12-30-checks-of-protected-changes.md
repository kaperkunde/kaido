- When the checks fail on a fix that waits for you because it changes protected
  files, the fixer now repairs them or runs them again by itself, instead of
  asking you to send it back. You are asked to approve the protected change, or
  told that the fixer could not get the checks to pass. Kaido still never merges
  such a change without you.
