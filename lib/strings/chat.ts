import type { Owner } from "@/lib/core/state/types"

/** The chat about an issue or a pull request, and its comments. */

const WHO: Record<Owner, string> = { triage: "triage", fixer: "the fixer" }

export const CHAT = {
  title: (owner: Owner, name: string) =>
    `${owner === "fixer" ? "Fixer" : "Triage"} · ${name}`,
  label: "Chat",
  write: (owner: Owner) => `Write to ${WHO[owner]}`,
  empty: (owner: Owner) =>
    `Write to ${WHO[owner]}. You can also say what should happen.`,
  writers: {
    person: "Team",
    triage: "Triage",
    fixer: "Fixer",
    kaido: "Kaido",
    forge: "Comment",
  },
  comment: "Comment",
  conversation: "Conversation",
  fromForge: "from the forge",
  thinking: (owner: Owner) =>
    owner === "fixer" ? "The fixer has yet to answer" : "Triage is reading it",
  notAnswered: "Not answered",

  moved: (from: string, to: string) => `${from} → ${to}.`,
  same: (state: string) => `Still: ${state}.`,
  saved: "Your text is saved.",
  toFixer: "The fixer has your text and answers here.",
  laterFixer: "The fixer reads it when its turn comes.",
  held: "It is on hold, so nobody answers now. Your text is saved. Press Resume to go on.",
  done: "It is done, so nobody answers. Reopen it to go on.",
  press: "Press the button to do it.",
  notHere: "That is not done from the chat. Use the buttons on the card.",
  refused: (why: string) => `Kaido could not do that: ${why}`,
  noModel:
    "Triage cannot answer: no language model is set up. Your text is saved.",
  modelFailed: (why: string) =>
    `Triage cannot answer now: ${why} Your text is saved.`,
  noFixer: (why: string) =>
    `The fixer cannot answer now: ${why} Your text is saved.`,
  fixerGone: "nothing of its work can go on.",
  merging: "the pull request is being merged.",
  ended: "it was done before it could read this. Write again to go on.",
  timedOut: "No answer came. Your text is saved.",
  whichIssue: "Which issue should it wait for? Write its number.",
  whichPull:
    "Which pull request should it wait for? Write its repository and number.",
  whatToAsk: "What should the reporter be asked?",
  notFound: "That issue or pull request does not exist.",
}

export const COMMENT_SAID = {
  /** Before a comment is posted: it would tell what a reporter wrote. */
  quotes:
    "This repeats what was written in private, so it stays in Kaido and is not posted.",
  /** Too short to be surely a quote: the person decides. */
  repeats: (forge: string) =>
    `This repeats words from a private report. Anyone can read it on ${forge}. Post it, or keep it in Kaido?`,
  asChosen: "It stays in Kaido and is not posted.",
  confidential: "The issue is confidential, so it stays in Kaido.",
  notPosted: (forge: string) => `Not posted on ${forge}`,
  notPostedWhy: (forge: string) =>
    `${forge} did not take this comment, and Kaido has stopped trying.`,
  postAgain: "Post it again",
  postingAgain: "Posting…",
  noPost: "That comment does not exist.",
}
