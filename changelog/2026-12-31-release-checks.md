- **A bot's release pull request no longer asks you because no checks ran:**
  GitHub holds the checks of a pull request that a workflow opened with its own
  token. Where one only raises versions, writes release notes and removes used
  change files, Kaido now starts its checks. Once they pass, the fixer judges it,
  where Kaido may merge by your rule. The default rule merges such releases, which
  can publish a new version. If you wrote a rule of your own, say there whether
  Kaido may merge them.
