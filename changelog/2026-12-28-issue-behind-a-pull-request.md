- Going through many pull requests with an assistant, one whose issue is
  confidential, or was closed for another reason than being fixed, is now a
  decision of yours. The plan says why, and `decide_pull_requests` takes it only
  with that reason sent back for it (`acceptIssue`).
- After Renovate or Dependabot rebased an update you wanted merged, Kaido
  compares what changes in all of the repository's protected files with what you
  saw, as it does for `.github`. If it differs, the merge asks for another
  press and names the files.
