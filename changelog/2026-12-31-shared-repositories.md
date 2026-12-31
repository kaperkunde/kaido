- A repository can belong to several apps without Kaido asking which one is meant.
  What a fix finds in a repository its own app uses stays with that app. New
  issues and failing main branches of a shared repository, and what concerns one
  that the fix's app does not use, go to the app linked to it first, so triage no
  longer picks one. An issue can still be moved to another of its apps. Fixes of
  two apps that ask for the same change make one issue.
- A fix starts with all repositories linked to its app, and may make a matching
  change in them itself, with a pull request in each. As before, it asks for the
  change instead where somebody who is not trusted reported the issue, where
  something private could get into a public repository, for a confidential issue,
  or where another app that uses the repository wants to approve every fix.
