/** The words of the forge area: linking repositories, inlet and outlet. */

export const forgeNames = { github: "GitHub", forgejo: "Forgejo" } as const

export const forgeActivity = {
  closed: "Closed on the forge",
  reopened: "Reopened on the forge",
  closedByKaido: "Forge issue closed",
  pushed: "Forge issue created",
}

export const forgeErrors = {
  notPublic:
    "Kaido needs a public https address (KAIDO_URL) before GitHub can reach it.",
  noApp: "Create the GitHub App first.",
  appExists: "This install already has a GitHub App.",
  noRepo: "That repository is not linked.",
  noConnection: "That connection does not exist.",
  noApplication: "That app does not exist.",
  noIssue: "That issue does not exist.",
  repoName: "Write the repository as owner/name.",
  baseUrl:
    "Give the address of the Forgejo server, such as https://codeberg.org.",
  token: "Give an access token.",
  alreadyLinked: "That repository is already linked.",
  hasRepos: "Unlink its repositories first.",
  fixRunning: "A fix run is still working on this repository.",
  noFixing: "Fixing is not available for Forgejo repositories.",
  setup: "That link has expired. Start again from Kaido.",
  uninstalled: "The GitHub App was uninstalled or suspended.",
  noAccess: "The GitHub App no longer has access to this repository.",
  state: "Unknown state.",
}

export const forgeCopy = {
  connectTitle: "Connect a repository",
  connectIntro:
    "Kaido opens pull requests here and can pull forge issues in. Skip it to use Kaido without a forge.",
  provider: "Forge",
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
  repositoryLinked: "Linked",
  repositoryLinkedTo: (app: string) => `Linked to ${app}`,
  link: "Link repository",
  connected: "Connected.",
  requested:
    "Installation requested. An owner of the account has to approve it.",
  repositories: "Repositories",
  none: "No repositories linked yet",
  connections: "Accounts",
  checkAccess: "Check access",
  accessOk: "Access is fine.",
  accessMissing: (missing: string[]) => `Missing: ${missing.join(", ")}`,
  unlink: "Unlink",
  unlinkConfirm: (name: string) =>
    `Unlink ${name}? Its fix run history is deleted.`,
  disconnect: "Disconnect",
  disconnectConfirm: "Disconnect this account?",
  fixingOn: "Fixing on",
  fixingOff: "Fixing off",
  noFixing: "No fixing",
  inputsTitle: "Forge issues",
  inputsIntro:
    "Issues on linked repositories are pulled in as reports. Kaido comments on the forge issue when it has news.",
  push: "Also push new Kaido issues to the forge",
  pushHint: "Creates a forge issue once the AI issue reviewer has read it",
  bots: "Pull in issues opened by bots",
  syncNow: "Sync now",
  synced: (count: number) => `Read ${count} forge issues.`,
  sync: {
    none: "Not synced",
    webhook: "Webhook live",
    polling: "Polling",
    error: "Error",
  },
  openIssue: "Open forge issue ↗",
  createIssue: "Create forge issue",
}

export const forgeIssueCopy = {
  title: (number: number) => `Kaido issue #${number}`,
  reports: (count: number) => `Reports: ${count}`,
  alsoIn: (numbers: number[]) =>
    `Also reported in ${numbers.map((n) => `#${n}`).join(", ")}`,
  link: (url: string) => `Tracked in Kaido: ${url}`,
}
