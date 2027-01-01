import type { StateName } from "@/lib/core/state/types"
import { env } from "@/lib/env"

/** Every address Kaido hands out, in one place. `paths` are relative. */
export const paths = {
  home: () => "/",
  about: () => "/about",
  signIn: () => "/sign-in",
  /** Then back to `connectProvider`. */
  signInToConnect: (request: string) =>
    `/sign-in?connect=${encodeURIComponent(request)}`,
  /** Then back to `connectPcp` or `giveTools`. */
  signInToPcp: (request: string) =>
    `/sign-in?pcp=${encodeURIComponent(request)}`,
  signInToTools: (request: string) =>
    `/sign-in?tools=${encodeURIComponent(request)}`,
  /** For reporters. An admin's link is Better Auth's. */
  signInLink: (token: string) =>
    `/sign-in/link?token=${encodeURIComponent(token)}`,
  myIssues: () => "/my-issues",
  setup: () => "/setup",
  invite: (token: string) => `/invite?token=${encodeURIComponent(token)}`,
  legal: (doc: "terms" | "privacy") => `/legal/${doc}`,
  logo: () => "/branding/logo",

  portal: (org: string, app: string) => `/${org}/${app}`,
  portalCheckEmail: (org: string, app: string) => `/${org}/${app}/check-email`,
  portalConfirm: (org: string, app: string, token: string) =>
    `/${org}/${app}/confirm?token=${encodeURIComponent(token)}`,
  portalReply: (org: string, app: string, token: string) =>
    `/${org}/${app}?reply=${encodeURIComponent(token)}`,
  /** Through `statusPath`, which knows the key. */
  status: (org: string, app: string, number: number, key: string) =>
    `/${org}/${app}/issues/${number}?key=${encodeURIComponent(key)}`,

  overview: () => "/overview",
  issues: () => "/issues",
  issuesAt: (state: StateName) => `/issues?state=${state}`,
  newIssue: () => "/issues/new",
  receivedReport: () => "/issues/new/received",
  reportKaido: () => "/issues/new/kaido",
  issue: (number: number) => `/issues/${number}`,
  /** A log file that came with a report, as plain text. */
  reportLog: (id: string, download = false) =>
    `/api/logs/${encodeURIComponent(id)}${download ? "?download" : ""}`,
  pullRequests: () => "/pull-requests",
  /** Only those that the badge counts. */
  pullsNeedingYou: () => "/pull-requests?needs=you",
  mainBranches: () => "/pull-requests/main-branches",
  leftBranches: () => "/pull-requests/left-branches",
  fixRuns: () => "/fix-runs",
  fixRun: (id: string) => `/fix-runs/${id}`,
  pullRun: (id: string) => `/fix-runs/pulls/${id}`,
  pull: (repoId: string, number: number) =>
    `/pull-requests/${encodeURIComponent(repoId)}/${number}`,
  apps: () => "/apps",
  newApp: () => "/apps/new",
  app: (
    slug: string,
    tab?: "repositories" | "inputs" | "fix" | "rules" | "keys",
  ) => (tab ? `/apps/${slug}/${tab}` : `/apps/${slug}`),
  repositories: () => "/repositories",
  fixSetup: (repoId: string) =>
    `/repositories?setup=${encodeURIComponent(repoId)}`,
  /** Opens the repository's fix setup at that switch. */
  workflowSwitch: (repoId: string) =>
    `/repositories?setup=${encodeURIComponent(repoId)}#mergeWorkflows-${encodeURIComponent(repoId)}`,
  rules: () => "/rules",
  reporters: () => "/reporters",
  agents: () => "/agents",
  welcome: () => "/welcome",
  settings: (
    page:
      | "organization"
      | "branding"
      | "model"
      | "fixer"
      | "admins"
      | "trusted"
      | "outages"
      | "pcp"
      | "notifications",
  ) => `/settings/${page}`,

  /** Where an admin answers an agent's request to connect a session provider. */
  connectProvider: (request: string) =>
    `/settings/fixer/connect/${encodeURIComponent(request)}`,
  /** And one to connect a PCP, or to give fixers its tools. */
  connectPcp: (request: string) =>
    `/settings/pcp/connect/${encodeURIComponent(request)}`,
  giveTools: (request: string) =>
    `/settings/pcp/tools/${encodeURIComponent(request)}`,

  apiReports: () => "/api/v1/reports",
  /** Without a key, for an app whose portal is on. */
  apiAppReports: (org: string, app: string) =>
    `/api/v1/apps/${org}/${app}/reports`,
  apiOutages: () => "/api/v1/outages",
  apiAsk: () => "/api/v1/ask",
  /** Where a session gets the key for that and the next four. */
  apiKey: () => "/api/v1/key",
  apiTools: () => "/api/v1/tools",
  apiAccess: () => "/api/v1/access",
  apiRead: () => "/api/v1/read",
  apiLog: (id: string) => `/api/v1/logs/${id}`,
  apiDocs: (topic: string) => `/api/v1/docs/${topic}`,
  apiTriageDocs: (topic: string) => `/api/v1/triage/${topic}`,
  openapi: () => "/api/v1/openapi.json",
  forgeWebhook: (provider: "github" | "forgejo") =>
    `/api/forge/${provider}/webhook`,
  /** Where GitHub sends the admin back after creating, then installing, the App. */
  githubAppCreated: () => "/api/forge/github/manifest",
  githubAppInstalled: () => "/api/forge/github/installed",
  /** Where PCP sends the admin back. */
  pcpConnected: () => "/api/pcp/connected",
  /** Such a page in that organization, for a link in a mail. */
  openIn: (org: string, path: string) =>
    `/api/open?org=${encodeURIComponent(org)}&to=${encodeURIComponent(path)}`,
  mcp: () => "/mcp",
  /** For the sessions Kaido starts, not for admins. */
  sessionMcp: () => "/mcp/session",
  protectedResourceMetadata: () => "/.well-known/oauth-protected-resource/mcp",
}

/** The install's own origin, without a trailing slash. */
export function siteUrl(): string {
  return env().KAIDO_URL.replace(/\/+$/, "")
}

/** `absolute(paths.issue(7))` */
export function absolute(path: string): string {
  return `${siteUrl()}${path}`
}
