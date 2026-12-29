- A fix that needs a new version of an npm package from another repository goes on
  once that version is published, and no longer as soon as the change is merged.
  The fixer names the package, and is told the version. Until then the card says
  "Waiting for a new version of" that package and asks nothing. Where the pull
  request that releases it waits for you, the card links to it. Kaido asks the
  public npm registry only for packages of public repositories.
