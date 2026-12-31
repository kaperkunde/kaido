/** The repositories a fix session gets to read beside the one it fixes. */

/** To every session: nobody has to allow what anybody can read. */
export const CLONE_PUBLIC_RULE =
  "- When your work depends on a repository that you know to be public, clone it without asking (git clone --depth 1, outside yours) and do not guess. Only read it: run, change and push nothing there."

/**
 * Nothing keeps a fix for a public repository from reading a private one, so
 * the session itself watches what gets out.
 */
export const PUBLIC_RULE =
  "- What is not public stays out of public repositories. If others than the team can read the repository you push to, check before the change, and again before you push, that no code, setting, name or internals that are not meant to be public get into it, wherever you have them from. The team's instructions may say where that line is. If you are not sure, do not push that part: end with needs_person, say what it is and where it would go, and ask whether it may be public."

/** The same where the rest is looked up (`fix/topics.ts`). */
export const BRIEF_PUBLIC_RULE =
  "- Nothing that is not meant to be public gets into a repository that others can read: no code, setting, name or internals, wherever you have them from. Check before you push. If you are not sure, leave it out and ask with needs_person."

/** The same for a task without room. */
export const SHORT_PUBLIC_RULE =
  "- Put nothing that is not meant to be public into a repository that others can read. If you are not sure, leave it out and ask with needs_person."

const list = (names: string[]) => names.join(", ")
const short = (names: string[]) =>
  names.map((name) => name.slice(name.indexOf("/") + 1)).join(", ")

export const READS = {
  title: "The fixer may also read",
  none: "Nothing else",
  private: "private",
  unknown: "may be private",
  /** A private repository beside a fix that everybody can see. */
  warning: (names: string[], repo: string) =>
    `${short(names)} may be private and ${short([repo])} may be public. The fixer is told to copy nothing from it, but Kaido cannot check that.`,
  give: (names: string[]) => `Give it ${short(names)} and go on`,
  given: (names: string[]) => `You can read ${list(names)} now. Go on.`,

  // The app's list
  listTitle: "Repositories a fix may read",
  listHint:
    "Shared packages, or services that use this app. A fix has the app’s own repositories anyway. Triage picks what a fix needs from these and from the organization’s linked repositories. It goes by what each one holds.",
  // The organization's list
  everyTitle: "Repositories every session may read",
  everyHint:
    "Shared packages that every fix and pull request session, in every repository, is told of. Say what each holds. It clones a public one when it needs it. It starts with a private one, or without it where the repository being worked on may be public. The fixer’s account at GitHub needs access to that too, or no session can start.",
  full: (max: number) =>
    `Every session can start with ${max} repositories at most. Remove one first, or put this one on an app’s own list.`,
  repository: "Repository",
  repositoryHint: "owner/name, on GitHub. The GitHub App needs access to it.",
  holds: "What it holds",
  holdsPlaceholder: "Shared UI components and sign-in",
  holdsHint: "Left empty: the description under Repositories, or GitHub’s.",
  /** Of a linked repository, under Repositories. */
  linkedHint:
    "Triage and the fixer go by this when they look for where something belongs. Left empty, it is the description at GitHub.",
  save: "Save",
  saving: "Saving…",
  saved: "Saved.",
  notGithub: "Only GitHub repositories can be read by a fix.",
  add: "Add or update",
  adding: "Checking…",
  remove: (repo: string) => `Remove ${repo}`,
  noHolds: "Not described",

  notSeen: (names: string[]) =>
    `Kaido’s GitHub App cannot see ${list(names)}. Give it access, or leave it out.`,
  askedNotSeen:
    "It asks for a repository that Kaido’s GitHub App cannot see. Give the App access to it first.",
  approval:
    "The fix would read a repository that needs your approval for a report like this.",
  /** What triage would ask the reporter names a private repository. */
  named:
    "The question may name a private repository. Read it before you send it.",
  leftOut: "Started without a repository",
  leftOutWhy: (names: string[]) =>
    `${list(names)}: no longer visible, or it needs a person’s approval now.`,
  sessionReads: (names: string[]) => `Also reads ${list(names)}.`,
  /** In the timeline: it may push a branch and open a pull request there. */
  sessionChanges: (names: string[]) => `May also change ${list(names)}.`,
  /** In the timeline: over what the fixer's provider clones for one session. */
  overLimit: (names: string[]) =>
    `Not cloned, over the fixer's limit: ${list(names)}.`,
  /** To the session, after its task. */
  notCloned: (names: string[]) =>
    [
      "These repositories to read are not cloned in this session:",
      ...names.map(
        (name) => `- ${name}: read-only, clone it yourself if needed.`,
      ),
    ].join("\n"),
  pullOpen:
    "Its pull request is open, so this fix cannot get another repository. Answer without it, or close the pull request and fix again.",
  mayStillRun: (names: string[]) =>
    `A session started without ${list(names)} and could not be stopped. Archive it at its provider, then retry.`,
  noAccess: (names: string[]) =>
    `The fixer’s account cannot open ${list(names)}. Give its GitHub access to it, or send the fix without it.`,
}
