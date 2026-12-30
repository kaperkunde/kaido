/** The words of the forge area: linking repositories, inlet and outlet. */

export const forgeNames = { github: "GitHub", forgejo: "Forgejo" } as const

type Name = (typeof forgeNames)[keyof typeof forgeNames]

/**
 * Activity lines. Three of them are read back by equality (what did the forge
 * last do to this issue?), so the sets below also hold the older wording.
 */
export const forgeActivity = {
  closed: (name: Name) => `Closed on ${name}`,
  reopened: (name: Name) => `Reopened on ${name}`,
  closedByKaido: (name: Name) => `${name} issue closed`,
  pushed: (name: Name) => `${name} issue created`,
}

const everyName = Object.values(forgeNames)

export const forgeStateLines = {
  closed: ["Closed on the forge", ...everyName.map(forgeActivity.closed)],
  closedByKaido: [
    "Forge issue closed",
    ...everyName.map(forgeActivity.closedByKaido),
  ],
  reopened: ["Reopened on the forge", ...everyName.map(forgeActivity.reopened)],
}

/** Which app an issue of a shared repository went to, and who said so. */
export const routingActivity = {
  mainBranch: "Failing main branch",
  outage: "Outage",
  chosen: (issue: string, app: string, reason: string) =>
    `${issue}: triage chose ${app}. ${reason}`.trim(),
  waiting: (issue: string, reason: string, suggested: string | null) =>
    [
      `${issue}: no app chosen yet.`,
      reason,
      suggested ? `Suggested: ${suggested}.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  unlinked: (issue: string) => `${issue}: no app uses the repository now.`,
  picked: (app: string, by: string) => `${by} chose ${app}`,
  moved: (from: string, to: string, by: string) =>
    `${by} moved this from ${from} to ${to}`,
}

export const routingReasons = {
  unsure: "Triage could not tell which app this is for.",
  off: "No AI model is set up.",
  failed: "The AI model did not answer.",
  unusable: "Triage came to no usable answer.",
  blocked: "The author is blocked in that app.",
}

export const forgeErrors = {
  onlyGithub: "Only GitHub has this permission.",
  notPublic:
    "Kaido needs a public https address (KAIDO_URL) before GitHub can reach it.",
  noApp: "Create the GitHub App first.",
  appExists: "This install already has a GitHub App.",
  noRepo: "That repository does not exist.",
  notLinked: "This app does not use that repository.",
  noConnection: "That connection does not exist.",
  noApplication: "That app does not exist.",
  noIssue: "That issue does not exist.",
  confidential: "This issue is confidential: it stays in Kaido.",
  repoName: "Write the repository as owner/name.",
  baseUrl:
    "Give the address of the Forgejo server, such as https://codeberg.org.",
  token: "Give an access token.",
  alreadyAdded: "That repository is already added.",
  alreadyLinked: "This app already uses that repository.",
  hasRepos: "Remove its repositories first.",
  noOtherApp: "That issue cannot move to this app.",
  otherReports:
    "This issue also has reports that did not come from that repository, so it cannot move.",
  busy: "A fix is running for this issue.",
  chooseApp: "Choose the app for this issue first.",
  fixRunning: "A fix run is still working on this repository.",
  noFixing: "Fixing is not available for Forgejo repositories.",
  setup: "That link has expired. Start again from Kaido.",
  uninstalled: "The GitHub App was uninstalled or suspended.",
  noAccess: "The GitHub App no longer has access to this repository.",
  state: "Unknown state.",
  appUnclear: "GitHub did not say what the App's events and permissions are.",
}

/**
 * What the GitHub App needs, as GitHub's page names it, and what goes without
 * it. The keys are those of APP_EVENTS and APP_PERMISSIONS.
 */
export const appNeeds = {
  events: {
    issues: {
      label: "Issues",
      cost: "New and changed issues arrive minutes later, and one that a trusted person opens on GitHub does not count as theirs.",
    },
    issue_comment: {
      label: "Issue comment",
      cost: "What people comment on issues and pull requests on GitHub does not arrive in Kaido.",
    },
    pull_request: {
      label: "Pull request",
      cost: "A pull request that is opened, changed or closed on GitHub shows up to five minutes later.",
    },
    check_suite: {
      label: "Check suite",
      cost: "A finished check shows after a minute or more, not within seconds.",
    },
    status: {
      label: "Status",
      cost: "A finished check of a service that reports a commit status shows after a minute or more, not within seconds.",
    },
    push: {
      label: "Push",
      cost: "What reaches the main branch outside Kaido shows after about five minutes.",
    },
  },
  permissions: {
    issues: {
      label: "Issues",
      cost: "Kaido cannot create, comment on or close issues, and fixing cannot be turned on.",
    },
    pull_requests: {
      label: "Pull requests",
      cost: "Kaido cannot open or merge pull requests, so fixing cannot be turned on.",
    },
    contents: {
      label: "Contents",
      cost: "Kaido cannot merge or update branches, so fixing cannot be turned on.",
    },
    checks: {
      label: "Checks",
      cost: "Kaido cannot see whether checks passed, so fixing cannot be turned on.",
    },
    statuses: {
      label: "Commit statuses",
      cost: "Kaido cannot see commit statuses, so fixing cannot be turned on.",
    },
    metadata: {
      label: "Metadata",
      cost: "Kaido cannot read the repositories.",
    },
    workflows: {
      label: "Workflows",
      cost: "Kaido cannot merge pull requests that change workflow files. All else works.",
    },
  },
} as const

export const appCheckCopy = {
  title: "Your GitHub App lacks something",
  intro:
    "Kaido works without most of it, but slower or with less. Only the App's owner can add it, on GitHub.",
  event: (label: string) => `Event “${label}”`,
  permission: (label: string, level: string) =>
    `Permission “${label}”: ${level === "write" ? "Read and write" : "Read-only"}`,
  accept:
    "After adding a permission, each account that has the App has to accept it on GitHub.",
  open: "Open Permissions & events ↗",
}

/** What does not work without a permission that only one thing needs. */
export const withoutPermissions = (missing: string[]): string | null =>
  missing.includes("workflows")
    ? `Without “Workflows” Kaido cannot merge pull requests that change workflow files.${missing.length === 1 ? " Syncing and fixing work." : ""}`
    : null

export const forgeCopy = {
  connectTitle: "Connect a repository",
  provider: "Where is it hosted?",
  githubHint: "github.com or GitHub Enterprise",
  forgejoHint: "Also covers Gitea. Fixing is not available.",
  enterprise: "GitHub Enterprise address (empty for github.com)",
  owner: "Organization that owns the App (empty for your own account)",
  createApp: "Create GitHub App ↗",
  createAppHint: "Opens GitHub. You return here when it is done.",
  installApp: "Install GitHub App ↗",
  useInstallation: (login: string) => `Use ${login}`,
  connection: "Account",
  newConnection: "New server",
  baseUrl: "Server address",
  serverExample: "https://git.example.com",
  token: "Access token",
  tokenHint: "Stored encrypted. Needs issues and webhooks on the repository.",
  connect: "Connect",
  repository: "Repository",
  repositoryPlaceholder: "owner/name",
  repositorySearch: "Search repositories",
  repositoryLoading: "Loading repositories…",
  repositoryFailed: (reason: string) => `${reason} Type the name instead.`,
  repositoryListError: "Could not load repositories.",
  repositoryNone: "No repositories to choose from.",
  repositoryNoMatch: "No match.",
  repositoryCutOff: "The list is cut off. Type the full name for others.",
  repositoryMissing: "Missing one? Give the GitHub App access to it.",
  repositoryAccess: "Change access ↗",
  repositoryPrivate: "Private",
  repositoryAdded: "Added",
  repositoryUsedBy: (apps: string) => `Used by ${apps}`,
  link: "Add repository",
  connected: "Connected.",
  requested:
    "Installation requested. An owner of the account has to approve it.",
  repositories: "Repositories",
  none: "No repositories yet",
  noneHere: "This app uses no repository yet",
  pageIntro: "One repository can serve several apps.",
  manage: "All repositories",
  addTitle: "Add a repository",
  appsAndIssues: "Apps and issues",
  pullingOn: "Pulling issues",
  pullingOff: "Not pulling issues",
  useTitle: "Use a repository",
  use: "Use",
  apps: "Apps",
  noApps: "No app uses it, so nothing is pulled in.",
  addApp: "Add an app",
  add: "Add",
  removeFromApp: (app: string) => `Remove from ${app}`,
  removeFromAppConfirm: (repo: string, app: string) =>
    `Stop using ${repo} in ${app}?`,
  fixSetup: "Fix setup",
  usedBy: (apps: string) => `Used by ${apps}`,
  sharedFix: (apps: string) => `Used by ${apps}. These settings apply to all.`,
  issueNote: "Applies to every app that uses it.",
  connections: "Accounts",
  checkAccess: "Check access",
  accessOk: "Access is fine.",
  accessMissing: (missing: string[]) =>
    [`Missing: ${missing.join(", ")}.`, withoutPermissions(missing)]
      .filter(Boolean)
      .join(" "),
  unlink: "Remove from app",
  remove: "Remove repository",
  removeConfirm: (name: string) =>
    `Remove ${name}? Its fix run history is deleted.`,
  disconnect: "Disconnect",
  disconnectConfirm: "Disconnect this account?",
  fixingOn: "Fixing on",
  fixingOff: "Fixing off",
  noFixing: "No fixing",
  issuesTitle: (name: string) => `${name} issues`,
  pull: "Pull in issues",
  importing: "Pulling in issues…",
  importFailed: (why: string) => `Pulling in issues failed. ${why}`,
  importCut: "There are too many open issues: only the first were pulled in.",
  pullHint:
    "Off: new issues stay there. Issues already in Kaido still get comments and edits.",
  bots: "Pull in issues opened by bots",
  push: "Also push new Kaido issues",
  pushHint: "Creates an issue in the repository after triage",
  syncNow: "Sync now",
  synced: (count: number) =>
    `Read ${count} ${count === 1 ? "issue" : "issues"}.`,
  sync: {
    none: "Not synced",
    webhook: "Syncs at once",
    polling: "Syncs regularly",
    error: "Sync failed",
  },
  openIssue: (name: string) => `Open ${name} issue ↗`,
  createIssue: (name: string) => `Create ${name} issue`,
}

export const forgeIssueCopy = {
  title: (number: number) => `Kaido issue #${number}`,
  reports: (count: number) => `Reports: ${count}`,
  alsoIn: (numbers: number[]) =>
    `Also reported in ${numbers.map((n) => `#${n}`).join(", ")}`,
  link: (url: string) => `Tracked in Kaido: ${url}`,
}

/** Choosing the app of an issue from a shared repository. */
export const appChoiceCopy = {
  title: "Which app is this for?",
  undecided: "App not chosen",
  choosing: "Triage is choosing the app",
  suggested: (app: string) => `Suggested: ${app}`,
  choose: (app: string) => app,
  move: "Move to app",
}
