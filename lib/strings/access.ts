/** What a fix run asks for beside what it has: repositories, and tools. */

const list = (names: string[]) => names.join(", ")

export const ACCESS = {
  /** In a run's timeline. */
  waits: "Waiting for an answer about what it needs",
  over: "What it asked for was answered",
  newSession: "Goes on in a new session, which has what it was given",

  /** On the card. */
  summary: (repos: string[], tools: string[]) =>
    [
      repos.length > 0 ? `It asks to read ${list(repos)}.` : null,
      tools.length > 0 ? `It asks to use ${list(tools)}.` : null,
    ]
      .filter(Boolean)
      .join(" "),
  question: (many: boolean) =>
    many ? "May the fixer have these?" : "May the fixer have this?",
  allow: "Allow for this fix",
  allowAll: "Allow all",
  oneByOne: "Only one",
  dontAllow: "Don’t allow",
  which: "Allow which one? The others keep waiting.",
  /** Asked once more, where it matters. */
  anyArguments: (tools: string[]) =>
    `For this fix, ${list(tools)} then runs with any arguments and without asking.`,
  changes: (tools: string[]) => `${list(tools)} can change something there.`,

  /** On the issue's timeline, which only the team reads. */
  activity: {
    starts: (run: number, lines: string[]) =>
      [`Fix run #${run} starts with what triage picked:`, ...lines].join("\n"),
    read: (repo: string, changes: boolean, why: string, itself = false) =>
      `${repo}, ${itself ? "which it may change too" : changes ? "to read; a change there gets an issue of its own" : "to read only"}${why ? `: ${why}` : ""}`,
    asks: (run: number, name: string, why: string) =>
      `Fix run #${run} asks for ${name}: ${why}`,
    covered: (run: number, name: string, why: string) =>
      `Fix run #${run} gets ${name}, which is on the app's list: ${why}`,
    open: (run: number, name: string, why: string) =>
      `Fix run #${run} gets ${name}, which is public: ${why}`,
    inside: (run: number, name: string, why: string) =>
      `Fix run #${run} gets ${name}, which is private like the repository it works on: ${why}`,
    allowed: (names: string[]) => `Allowed ${list(names)} for this fix`,
    declined: (names: string[]) => `Said no to ${list(names)}`,
  },
}

export const accessErrors = {
  answered: "That no longer waits for an answer.",
  over: "No session of this run is at work.",
  tooMany: "This run has asked for all it may ask for.",
}

/** To the session. */
export const ACCESS_WORDS = {
  words: "This has become of what you asked for.",
  has: "You have it already.",
  read: "Granted, to read only.",
  clone:
    "Granted, to read only. Kaido cannot add it to a running session. Clone it yourself, outside your repository, with git clone --depth 1. If that works, say so with cloned. If not, do and push all that does not need it, then end your turn with the wait for access: a new session goes on from your branch and has it.",
  elsewhere:
    "Granted, but not to this session: its provider gets no private repositories. Do not clone it. Do and push all that does not need it, then end your turn with the wait for access: a new session goes on from your branch and has it.",
  use: "Granted for this run. Ask for the call: it runs at once.",
  waiting:
    "A person was asked. Go on with what does not need it, and look again later.",
  declined: "A person said no. Go on without it, and do not ask again.",
  cancelled: "Nobody answered in time. Go on without it.",
  eachTime:
    "A person answers each call of this tool. Ask for the call itself, with its arguments.",
  notSeen:
    "Kaido cannot see such a repository. If it is public, clone it yourself, as your task says. If it is not and you cannot do without it, end with needs_person and say so.",
  pullOpen:
    "The pull request of this run is open, so it cannot get another repository.",
  publicOnly:
    "No session of this Kaido may have a private repository. If you cannot do without it, end with needs_person and say so.",
  noRoom: "This run has as many repositories as it may have.",
  noTools: "There are no tools for this run.",
}
