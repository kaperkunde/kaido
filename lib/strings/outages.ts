/** The words for outages: the settings page and what is written on issues. */

const minute = (date: Date) =>
  `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`

/** "4 min", "2 h 5 min", "3 d 1 h". */
export function lasted(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const parts =
    hours < 24
      ? [`${hours} h`, minutes % 60 ? `${minutes % 60} min` : ""]
      : [`${Math.floor(hours / 24)} d`, hours % 24 ? `${hours % 24} h` : ""]
  return parts.filter(Boolean).join(" ")
}

const LISTED = 3
/** "A", "A and B", "A, B, C and 4 more". */
function listed(names: string[]): string {
  if (names.length === 1) return names[0]!
  const more = names.length - LISTED
  if (more > 0) return `${names.slice(0, LISTED).join(", ")} and ${more} more`
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
}

const are = (names: string[]) => (names.length === 1 ? "is" : "are")

export type OutageFacts = {
  name: string
  kind: string
  address: string | null
  message: string
  startedAt: Date
  endedAt: Date | null
  /** How often it was down, this time included. */
  times: number
}

/** What is written on the issue. Names and messages in it are untrusted. */
export const OUTAGE_ISSUE = {
  title: (names: string[]) => `${listed(names)} ${are(names)} down`,
  created: "Made by Kaido: Uptime Kuma reports an outage",
  facts: (title: string, monitors: OutageFacts[]) =>
    [
      title,
      ...(monitors.length > 1
        ? [
            "",
            `${monitors.length} monitors went down within two minutes. The cause is probably one they share, such as their server.`,
          ]
        : []),
      ...monitors.flatMap((monitor) => [
        "",
        `Monitor: ${monitor.name}`,
        monitor.address ? `Address: ${monitor.address}` : null,
        monitor.kind === "push"
          ? "It waits for a sign of life: down means that none came in time."
          : null,
        `Down since: ${minute(monitor.startedAt)}`,
        monitor.endedAt
          ? `Up again: ${minute(monitor.endedAt)}, after ${lasted(monitor.endedAt.getTime() - monitor.startedAt.getTime())}`
          : null,
        monitor.times > 1 ? `Times down: ${monitor.times}` : null,
        monitor.message ? `Message: ${monitor.message}` : null,
      ]),
    ]
      .filter((line) => line !== null)
      .join("\n"),
  again: (names: string[], times: number) =>
    `${listed(names)} ${are(names)} down again${times > 1 ? ` (${times} times so far)` : ""}`,
  up: (name: string, ms: number) => `${name} is up again after ${lasted(ms)}`,
  closed: "Closed by itself: recovered",
}

export const OUTAGES = {
  tab: "Outages",
  title: "Outages from Uptime Kuma",
  lead: "A service that is down for 3 minutes becomes an issue. It closes by itself when the service is back, unless a fix is under way.",
  source: "Uptime Kuma",
  setup: "Set it up",
  steps: [
    "Create a key here.",
    "In Uptime Kuma, add a notification of the type Webhook with the address below, method POST and request body “Preset - application/json”.",
    "Turn on Additional Headers and paste the header you get with the key.",
    "Tick “Default enabled” and “Apply on all existing monitors”, then test and save.",
  ],
  second:
    "Keep a second notification in Uptime Kuma, such as email: Kaido cannot report its own outage.",
  address: "Webhook address",
  keys: "Keys",
  noKeys: "No keys yet",
  label: "What it is for",
  create: "Create key",
  creating: "Creating…",
  once: "Shown once. Paste this as the additional header:",
  columns: { key: "Key", created: "Created", used: "Last used" },
  monitors: "Monitors",
  monitorsLead:
    "Each monitor appears here the first time Uptime Kuma reports it. Kaido picks the app when the name or address says which one it is.",
  noMonitors: "No monitor has reported yet",
  monitor: "Monitor",
  app: "App",
  appOf: (name: string) => `App of ${name}`,
  archived: (name: string) => `${name} (archived)`,
  reviewer: "The AI issue reviewer decides",
  state: "State",
  down: "Down",
  up: "Up",
  ignored: "Ignored",
  ignore: "Ignore",
  watch: "Stop ignoring",
  lastSeen: "Last report",
  issue: (number: number) => `Issue #${number}`,
}

export const outageErrors = {
  noKey: "That key does not exist or is already revoked.",
  noMonitor: "That monitor does not exist.",
  nothing: "Say what should change: the app, or whether it is ignored.",
}
