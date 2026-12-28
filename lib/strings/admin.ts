/** The words of the admin area: organizations, apps, keys, setup, admins. */

export const common = {
  save: "Save",
  saveChanges: "Save changes",
  saving: "Saving…",
  saved: "Saved",
  back: "← Back",
  confirm: "Confirm?",
  revoke: "Revoke",
  revoked: "Revoked",
  never: "Never",
  name: "Name",
  email: "Email",
  optional: "optional",
  urlExample: "https://example.com/…",
}

export const orgStrings = {
  title: "Organization",
  lead: "An organization holds your apps and the rules that apply to all of them.",
  createTitle: "Create your organization",
  create: "Create organization",
  creating: "Creating…",
  name: "Organization name",
  slug: "Short name for links",
  slugHint: (site: string) =>
    `The last part of your portal links: ${site}/acme. Leave it empty to use the organization name.`,
  slugChangeHint: (site: string) =>
    `The last part of your portal links: ${site}/acme. Changing it breaks existing links.`,
  rules: "Org-wide rules (optional)",
  rulesHint:
    "Plain prose. Apps can add their own later, which win where they conflict. Rules are read by the AI issue reviewer, never by fixers.",
  another: "New organization",
  none: "No organization yet",
}

export const trustStrings = {
  title: "Who may report",
  hint: "Trust is passed to the AI issue reviewer as data. Your app rules can treat levels differently.",
  levels: {
    verified_email: [
      "Verified email",
      "Confirmed by link, or trusted by your app via the API",
    ],
    unverified_email: [
      "Unverified email",
      "Address given, not confirmed. Gets updates only if confirmed later",
    ],
    anonymous: ["Anonymous", "No contact details. Never gets updates"],
  },
  summary: {
    verified_email: "Verified",
    unverified_email: "Unverified",
    anonymous: "Anonymous",
    forge_account: "Forge",
  },
} as const

export const appStrings = {
  title: "Apps",
  lead: "Each app has its own keys, rules, thresholds and repositories",
  add: "Add app",
  none: "No apps yet",
  firstTitle: "Add your first app",
  firstText:
    "An app is one product that sends you feedback. It can span several repositories.",
  create: "Create app",
  creating: "Creating…",
  name: "App name",
  slug: "Short name for links",
  slugHint: (orgUrl: string) =>
    `The last part of this app’s portal link: ${orgUrl}/my-app. Leave it empty to use the app name.`,
  changeLater: "You can change this per app later.",
  columns: {
    app: "App",
    repositories: "Repositories",
    open: "Open issues",
    accepts: "Accepts",
    portal: "Portal",
    fixing: "Fixing",
  },
  on: "On",
  off: "Off",
  noRepositories: "None",
  fixingNone: "Not set up",
  fixing: (on: number, all: number) => `${on} of ${all}`,
  agentsTitle: "Add another app from your editor",
  agentsText:
    "A coding agent in your app’s repo can create the app here, get a key and wire up reporting.",
  agentsLink: "Open Agents page",
  viewIssues: "View issues",
}

export const removalStrings = {
  title: "Remove app",
  text: {
    delete:
      "It has no issues or reports, so it is deleted, with its keys and its links to repositories. The repositories stay.",
    archive:
      "It has issues or reports, so it is archived: its portal closes and its keys stop working. Its issues stay readable, and you can bring it back.",
  },
  button: { delete: "Delete app", archive: "Archive app" },
  confirm: {
    delete: (name: string) => `Delete ${name}? This cannot be undone.`,
    archive: (name: string) => `Archive ${name}?`,
  },
  archivedTitle: "Archived apps",
  archived: "This app is archived",
  archivedText:
    "Its portal is closed and its keys do not work. Nothing new comes in, and its open issues are not worked on.",
  restore: "Bring back",
  viewIssues: "View its issues",
  archivedFirst: (name: string) => `${name} is archived. Bring it back first.`,
  fixRunning:
    "A fix is under way for one of its issues. Cancel it or let it finish first.",
}

export const webhookStrings = {
  title: "Notifications",
  url: "Webhook URL",
  urlHint:
    "Called with a signed POST when Kaido posts on an issue a reporter watches.",
  secret: "Signing secret",
  rotate: "Rotate",
  newSecret: "New signing secret. It is shown once.",
  test: "Send test webhook",
  testing: "Sending…",
  last: "Last delivery",
  ok: (status: number | null) => `${status ?? ""} OK`.trim(),
}

export const dedupeStrings = {
  title: "Duplicate detection",
  lead: "Every new report is compared with open and recent issues.",
  below: "Below: new issue",
  maybe: "Maybe duplicate",
  auto: "Auto-merge",
  high: "Auto-merge above",
  highHint: "The reporter becomes a +1 and is told “added to #N”",
  low: "Maybe duplicate above",
  lowHint: "Left open for the AI issue reviewer",
}

export const keyStrings = {
  title: "API keys",
  create: "Create key",
  creating: "Creating…",
  label: "Label",
  defaultLabel: "Production",
  intake: "Intake key",
  once: "Shown once",
  copy: "Copy key",
  download: "Download .env",
  copyNow: "Copy it now. After you leave this page you can only rotate it.",
  columns: {
    key: "Key",
    created: "Created",
    used: "Last used",
    trust: "Trusted accounts",
  },
  mayVouch: (name: string) => `Allowed by ${name}`,
  allow: "Allow",
  stop: "Stop",
  trustNote:
    "Trusted accounts: allow it, and what the app sends with reporterTrusted is always fixed, like a trusted requester's issue. Whoever holds the key can then have changes made, so allow it only for a key on a server you trust. Only what comes in from then on counts.",
  note: "Keys are shown once and stored as hashes. Rate limits apply per key, per reporter and per IP.",
  none: "No keys yet",
}

export const inputStrings = {
  api: "Public intake API",
  apiText:
    "Your app sends reports with its key: in-app widget, webhooks or server calls.",
  openapi: "OpenAPI spec ↗",
  copyLink: "Copy spec link",
  apiNote:
    "The spec is generated from the same schemas the API validates with. 60 requests per minute per key.",
  portal: "Portal",
  portalText: "Anyone can file an issue for this app on your Kaido site.",
  open: "Open portal ↗",
  copy: "Copy link",
  enabled: "Portal on",
  askEmail: "Ask for an email, with a nudge",
  confirm: "Require email confirmation",
  confirmHint: "Off: unverified reports are still accepted",
  keyless: "Take reports without a key",
  keylessHint:
    "For software people run themselves. Anyone can then send reports through the API while the portal is on",
  limited: "Rate limited per network, per app and for all apps together.",
  total: (n: number) => `${n} ${n === 1 ? "report" : "reports"}, last 30 days`,
  via: {
    api: "via API",
    forge: "via repository",
    portal: "via portal",
    monitor: "from outages",
  },
}

export const agentStrings = {
  title: "Agents / MCP",
  lead: "Everything in the admin is also a tool an agent can call",
  endpoint: "Admin MCP endpoint",
  copyUrl: "Copy URL",
  oauth: "OAuth sign-in, as you",
  add: "Add it to Claude Code, then sign in once in the browser:",
  discovery: "Discovery:",
  tools: "Tools",
  columns: { tool: "Tool", does: "Does" },
  count: (n: number) => `${n} tools. Every one is an admin action.`,
  onboarding: "Agentic onboarding",
  onboardingText:
    "In an app’s repo, ask your coding agent: the prompt below creates the app, gets the key and adds a feedback button.",
  prompt: `Connect this project to Kaido.
Use the kaido MCP tool get_integration_instructions, create an app for this project,
store the key as KAIDO_API_KEY in .env, and add a feedback widget that posts to the intake API.`,
  copyPrompt: "Copy prompt",
  sample: "What get_integration_instructions returns",
}

export const tokenStrings = {
  title: "Access tokens",
  lead: "For agents that cannot sign in with OAuth. A token acts as you.",
  create: "Create access token",
  name: "What will use it",
  expires: "Expires",
  expiry: [
    [30, "In 30 days"],
    [90, "In 90 days"],
    [365, "In a year"],
    [0, "Never"],
  ] as const,
  shown: "Shown once. Send it as a Bearer token.",
  columns: { token: "Token", by: "By", used: "Last used", until: "Expires" },
}

export const adminStrings = {
  title: "Admins",
  lead: "Every admin sees every organization.",
  invite: "Send invitation",
  inviting: "Sending…",
  invited: "Invitation sent.",
  inviteTitle: "Invite an admin",
  pending: "Open invitations",
  expired: "Expired",
  remove: "Remove",
  you: "You",
  since: "Since",
  columns: { admin: "Admin", email: "Email" },
  acceptTitle: "Become an admin",
  accept: "Create account",
  yourName: "Your name",
  password: "Password",
  verify: "Password again",
  invalid: "This invitation is no longer valid. Ask for a new one.",
}

export const passwordStrings = {
  title: "Your password",
  lead: "Saving signs you out in every other browser. Connected agents keep their access.",
  none: "You have no password yet and sign in with a link by email.",
  current: "Current password",
  password: "New password",
  verify: "New password again",
  change: "Change password",
  set: "Set password",
  saved: "Password saved.",
}

export const setupStrings = {
  welcome: "Welcome to Kaido",
  lead: "Set up takes about five minutes. You can skip any step and come back.",
  skip: "Skip for now",
  continue: "Continue →",
  needApp: "Add an app first.",
  repoTitle: "Connect a repository",
  repoText:
    "Kaido opens pull requests here and pulls its issues in. You can skip this.",
  skipRepo: "Skip for now",
  keyTitle: "Create the app’s API credentials",
  keyText: "Your app uses this key to send reports. Kaido stores only a hash.",
  haveKey: "This app already has a key. Create another if you lost it.",
  savedKey: "I have saved the key",
  hookTitle: "Signed webhook URL (optional)",
  hookText:
    "Kaido calls this when it posts on an issue the reporter watches. Calls are signed with a secret.",
  secretButton: "Create signing secret",
  fixTitle: "Choose how fixes land",
  fixText:
    "Without this, the AI issue reviewer can’t choose the “fix” verdict for this repository.",
  needRepo: "Connect a repository first.",
  skipFix: "Skip, no fixing",
  testTitle: "Send a test report",
  testText: "Check that intake, dedupe and notifications work end to end.",
  finish: "Finish, open overview",
  anotherOrg: "New organization instead",
}
