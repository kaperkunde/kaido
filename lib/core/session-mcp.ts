import { VERDICT_MARK } from "@/lib/core/pulls/marks"
import { WAIT_MARK } from "@/lib/core/fix/waits"
import {
  annotationsFor,
  defineTool,
  ok,
  registerTools,
  toolError,
  type Tool,
} from "@kaperkunde/mcp"
import { statelessMcp } from "@kaperkunde/mcp/next"
import { clientIpFromHeaders, type RateLimit } from "@kaperkunde/security"
import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"

import { REPLY_MAX } from "@/lib/core/chat/reply-rule"
import { keepReply } from "@/lib/core/chat/session"
import { WORDS_MAX } from "@/lib/core/cards/words"
import { askSchema, type Ask } from "@/lib/core/contracts/ask"
import {
  ABANDON_MARK,
  CLOSE_MARK,
  readAbandon,
  readSaid,
} from "@/lib/core/fix/abandon"
import { ASK_MARK, checkForm, ISSUE_ASKS, PULL_ASKS } from "@/lib/core/fix/ask"
import { admitCall, keepCall } from "@/lib/core/fix/ask-call"
import { CHANGE_MARK, changeTarget, readAfter } from "@/lib/core/fix/companion"
import {
  FINDING_MARK,
  FINDINGS_MAX,
  readFindings,
} from "@/lib/core/fix/findings"
import {
  NOTE_MARK,
  NOTE_MAX,
  readNote,
  nameOfRest,
  BY_HAND,
  BY_HAND_MAX,
  PART_LEFT,
  STILL_OPEN,
  STILL_OPEN_MAX,
} from "@/lib/core/fix/note"
import { readOutside } from "@/lib/core/fix/outside"
import { readWait } from "@/lib/core/fix/wait"
import { readPackageName } from "@/lib/core/repos/npm"
import { sameRepo } from "@/lib/core/repos/reads"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import {
  hashIp,
  limited,
  problemResponse,
  readBody,
} from "@/lib/core/intake/api"
import { readVerdict } from "@/lib/core/pulls/judge"
import { readMoment } from "@/lib/core/pulls/wait"
import {
  CLOSE_SURE_MARK,
  LEFT_MARK,
  readClose,
  readLeft,
  readStep,
  HOLD_UNTIL_MARK,
  IGNORE_MARK,
  readHoldUntil,
  readIgnore,
  STEP_MARK,
} from "@/lib/core/pulls/task"
import { DOCS_TOOL, topicsHere, topicText } from "@/lib/core/fix/topics"
import { ASK_REPO_MARK } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { PullRun } from "@/lib/generated/prisma/client"

/**
 * `/mcp/session`: how a session that Kaido started says that it ends, as tools
 * with a schema. Not the admins' server (`mcp.ts`). One address serves every
 * session, so each call names its run by a code that works once
 * (`lib/core/fix/run-key.ts`).
 *
 * A tool writes the last message that the task describes, checks it with what
 * reads such a message, and keeps it (`AskKey.said`). It counts once the turn
 * has ended, by the way that message takes: there is one meaning of each end,
 * and a session without these tools writes it itself. The key can do no more
 * here than its session could by its last words.
 */

type App = { db: Db }
/** Several requests for each session, and sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 300, windowMs: 60_000 }

const NEXT =
  "It is kept. Now end your turn with one short sentence, and do not say all this again."

/** Words of a session. A line that Kaido would read as a mark is refused. */
const words = (max: number, about: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !/^\s*KAIDO-/m.test(text), {
      message: "must have no line that starts with KAIDO-",
    })
    .describe(about)
const line = (max: number, about: string) =>
  words(max, about).refine((text) => !/[\r\n\u2028\u2029]/.test(text), {
    message: "must be one line",
  })

const key = z
  .string()
  .min(1)
  .max(200)
  .describe(
    "A code for this one call. Your task says how to get it. Each call needs a new one.",
  )

const problems = z
  .array(
    z.object({
      about: z
        .enum(["app", "kaido", "repository"])
        .describe(
          "kaido: a fault or limit of Kaido. repository: a change in another repository, which your fix needs or, with aside, does without. app: anything else.",
        ),
      repository: line(200, "For repository: owner/name, as the code names it.")
        .optional()
        .describe("For repository: owner/name, as the code names it."),
      title: line(150, "The problem or the change in one plain line."),
      details: words(
        2000,
        "What you tried, what stopped you, what you did instead and what would help. For repository: why your fix needs it, and what has to change there.",
      ),
      interface: words(1500, "The exact names both sides use.")
        .optional()
        .describe(
          "For repository, without aside: the exact names both sides use, such as functions, arguments, fields, literal strings and paths without a host. Leave it out only where there are none. If it changes later, give the whole problem again under the same title.",
        ),
      after: z
        .union([z.literal("this fix"), line(214, "An npm name.")])
        .optional()
        .describe(
          "For repository, without aside, wait and whole, as the change there then comes after yours. `this fix`: once yours is live. Or the npm name of a package from here that it needs a new version of.",
        ),
      aside: z
        .boolean()
        .default(false)
        .describe(
          "Only about repository, without wait, whole and package: your own work does without it, like code that should be shared or the same bug there.",
        ),
      unsure: z
        .boolean()
        .default(false)
        .describe(
          "Only about repository, without aside. First check that nothing private is in these words, as Kaido files them without a person. Set this only where you are not sure: a person then reads them first.",
        ),
      package: line(214, "An npm name.")
        .optional()
        .describe(
          "For repository on an issue, with wait: the npm name of the package from there that you need a new version of. You then go on once npm has a version from after the merge.",
        ),
      wait: z
        .boolean()
        .default(false)
        .describe(
          "Only with ask_person, which then needs no form: this change alone would let you go on, and you do so by yourself once it is there.",
        ),
      whole: z
        .boolean()
        .default(false)
        .describe(
          "Only with ask_person on an issue, which then needs no form, and about repository: the whole issue belongs there, nothing is to change here and you pushed nothing. Kaido then hands the issue over, in place of wait.",
        ),
    }),
  )
  .max(FINDINGS_MAX)
  .default([])
  .describe(
    "Problems outside your task, as its rules allow. Kaido files each as an issue. Tell of each real gap that you find and leave open. No secrets, code, links or names.",
  )
type Problems = z.infer<typeof problems>

const part = (about: string) => words(600, about)
const note = {
  protected: line(300, "Which protected files you changed, and why.")
    .optional()
    .describe("Which protected files you changed, and why. Else leave it out."),
  what: part("What changes for users, in plain words.").optional(),
  checked: part("How you checked it."),
  cause: part("What you found and did."),
  different: part(
    "What you did otherwise than the report, and why.",
  ).optional(),
  could_break: part("What may change for users of this code.").optional(),
  not_checked: part("What you could not check.").optional(),
}
/** Only of an issue's fix: a pull request has no issue to keep open. */
const stillOpen = {
  part_left: z
    .boolean()
    .describe(
      "Whether your change leaves out something that this issue asks for. false: the merge closes the issue. true: it stays open after the merge, and a person decides about the rest. Answer for this issue alone: a problem apart from it goes into problems, and what you only could not check into not_checked. A part in another repository is asked for with problems, and is then not left.",
    ),
  still_open: words(STILL_OPEN_MAX, "What is left of the issue.")
    .optional()
    .describe(
      'Only with part_left, and then always. First what is not done, in one short plain sentence that names no file, like "The list on phones is still unsorted.": a person is asked about the rest with it. Then what has to happen for it. If the part belongs in another repository and you cannot ask for it with problems, name that repository as owner/name.',
    ),
  by_hand: words(BY_HAND_MAX, "The steps for a person.")
    .optional()
    .describe(
      "Only with part_left, and only if a person has to do all that is left, like a setting in another service, a version tag or a try on a real device: the steps, each with where it is done, for somebody who has not read the issue. They are asked whether it is done, not for a fix, and issues that wait for this one go on with the merged change. Leave it out where any of it is work for a fixer.",
    ),
}
type Note = z.infer<z.ZodObject<typeof note>> &
  Partial<z.infer<z.ZodObject<typeof stillOpen>>>

const LABELS: [keyof Note, string][] = [
  ["protected", "Protected"],
  ["what", "What"],
  ["checked", "Checked"],
  ["cause", "Cause"],
  ["different", "Different"],
  ["could_break", "Could break"],
  ["not_checked", "Not checked"],
  ["part_left", PART_LEFT],
  ["still_open", STILL_OPEN],
  ["by_hand", BY_HAND],
]

const noteText = (given: Note) =>
  [
    NOTE_MARK,
    ...LABELS.flatMap(([name, label]) => {
      const said = given[name]
      if (said === undefined) return []
      const text = typeof said === "boolean" ? (said ? "yes" : "no") : said
      return [`${label}: ${text}`]
    }),
  ].join("\n")

const noteProblem = (given: Note) =>
  noteText(given).length - NOTE_MARK.length > NOTE_MAX
    ? `The note is too long: at most ${NOTE_MAX} characters in all.`
    : null

const leftProblem = ({
  part_left: left,
  still_open: open,
  by_hand: steps,
}: Note) => {
  if (!left) {
    if (steps && !open) return "by_hand: only with part_left."
    return open
      ? "still_open: only with part_left. If it is no part of this issue, leave it out and tell of a separate problem with problems."
      : null
  }
  if (!open) return "still_open: is missing. With part_left, say what is left."
  return nameOfRest(open)
    ? null
    : `still_open: its first sentence must name what is not done, in at most ${WORDS_MAX.question} characters, without a file name or "I".`
}

const problemText = ({
  about,
  repository,
  aside,
  package: name,
  title,
  details,
  interface: names,
  after,
  unsure,
  wait,
  whole,
}: Problems[0]) =>
  [
    about === "repository"
      ? `${aside ? FINDING_MARK : CHANGE_MARK} ${repository}`
      : `${FINDING_MARK} ${about}`,
    `Title: ${title}`,
    // Ahead of free text, where a line could look like it.
    ...(after ? [`After: ${after}`] : []),
    ...(unsure ? ["Unsure: yes"] : []),
    details,
    ...(names ? [`Interface:\n${names}`] : []),
    ...(name ? [`Package: ${name}`] : []),
    ...(whole ? ["Whole: yes"] : wait ? ["Wait: yes"] : []),
  ].join("\n")

type End = {
  /** The last message, without the problems. */
  said: string
  ask?: Ask
  /** It is `ask_person`, with a form or without. */
  stops?: true
  /** Whether Kaido reads that message as it is meant. */
  reads: (text: string | undefined) => boolean
}
type Refused = { problem: string }

/** Admits the call, has it written, checks it and keeps it. */
async function end(
  { db }: App,
  given: { key: string; problems: Problems },
  write: (pull: PullRun | null) => End | Refused,
) {
  const admitted = await admitCall(db, given.key)
  if (!("row" in admitted)) {
    return toolError(`${admitted.message} End as your task says without it.`, {
      code: admitted.code.toLowerCase(),
    })
  }
  const { row } = admitted
  const invalid = (message: string) =>
    toolError(`${message} Nothing was kept.`, { code: "validation" })
  const nameless = given.problems.findIndex(
    ({ about, repository }) =>
      (about === "repository") !== Boolean(repository) ||
      (repository && !parseRepoName(repository)),
  )
  if (nameless !== -1) {
    return invalid(
      `problems.${nameless}.repository: give owner/name with about repository, and only then.`,
    )
  }
  const misnamed = given.problems.findIndex(
    ({ about, package: name }) =>
      name && (about !== "repository" || !readPackageName(name)),
  )
  if (misnamed !== -1) {
    return invalid(
      `problems.${misnamed}.package: an npm name, and only with about repository.`,
    )
  }
  const both = given.problems.findIndex(
    ({ about, aside, wait, whole, package: name }) =>
      aside && (about !== "repository" || wait || whole || name),
  )
  if (both !== -1) {
    return invalid(
      `problems.${both}.aside: only about repository, and without wait, whole and package.`,
    )
  }
  const vague = given.problems.findIndex(
    ({ about, aside, unsure }) => unsure && (about !== "repository" || aside),
  )
  if (vague !== -1) {
    return invalid(
      `problems.${vague}.unsure: only about repository, and without aside.`,
    )
  }
  const unasked = given.problems.findIndex(
    ({ about, aside, interface: names }) =>
      names && (about !== "repository" || aside),
  )
  if (unasked !== -1) {
    return invalid(
      `problems.${unasked}.interface: only about repository, and without aside.`,
    )
  }
  const early = given.problems.findIndex(
    ({ about, aside, wait, whole, after }) =>
      after &&
      (about !== "repository" ||
        aside ||
        wait ||
        whole ||
        !readAfter(`After: ${after}`)),
  )
  if (early !== -1) {
    return invalid(
      `problems.${early}.after: \`this fix\` or an npm name, only about repository, and without aside, wait and whole.`,
    )
  }
  const written = write(row.pullRun)
  if ("problem" in written) return invalid(written.problem)
  const misplaced = given.problems.findIndex(
    ({ about, whole }) =>
      whole && (about !== "repository" || !written.stops || row.pullRun),
  )
  if (misplaced !== -1) {
    return invalid(
      `problems.${misplaced}.whole: only with ask_person on an issue, and about repository.`,
    )
  }
  const said = [written.said, ...given.problems.map(problemText)].join("\n")
  const read = readFindings(said)
  if (read.told.length !== given.problems.length) {
    return invalid("problems: each needs a title and details in words.")
  }
  if (!written.reads(read.text)) {
    return invalid(
      "Kaido cannot read that. Say it in fewer and plainer words, without anything that looks like a secret.",
    )
  }
  // What stands in the way there is for a person, and said once.
  const { orgId, repoId } = row.fixRun ?? row.pullRun!
  const own = await db.repo.findUniqueOrThrow({
    where: { id: repoId },
    select: { fullName: true },
  })
  const reasons = new Set<string>()
  for (const { repository } of read.told) {
    if (!repository || sameRepo(repository, own.fullName)) continue
    const { reason } = await changeTarget(db, orgId, repository)
    if (reason) reasons.add(reason)
  }
  const stopped = await keepCall(db, row.id, { ask: written.ask ?? null, said })
  return stopped
    ? toolError(stopped.message, { code: stopped.code.toLowerCase() })
    : ok({ ended: true, next: [...reasons, NEXT].join(" ") })
}

const shared = {
  output: z.object({
    ended: z.boolean().describe("Whether it is kept."),
    next: z.string().describe("What to do now."),
  }),
  // It says something to Kaido, and the last call counts.
  annotations: annotationsFor({ write: true, idempotent: true }),
}

const askPerson = defineTool({
  ...shared,
  name: "ask_person",
  title: "End and ask a person",
  description:
    "Use this when you end because only a person can go on, for a reason that your task gives (needs_person). First finish and push all that does not need it. The person sees only the form, on a phone, and does not remember the issue. The question asks for what the recommended button does; an answer is a button of at most four words. Leave the form out only where a problem has wait or whole: then nobody is asked, unless Kaido cannot do that and sends you back for the form.",
  input: z.object({
    key,
    found: words(3000, "What you checked and found, for the team."),
    form: askSchema
      .optional()
      .describe(
        `The question. Needed unless a problem has wait or whole. Each choice is a button. On an issue its action is one of ${ISSUE_ASKS.join(", ")}; on a pull request one of ${PULL_ASKS.join(", ")}.`,
      ),
    read_repository: line(200, "owner/name")
      .optional()
      .describe(
        "Only on an issue: owner/name of a repository you need to read, as the code names it.",
      ),
    problems,
  }),
  run: async (args, { app }) =>
    end(app as App, args, (pull) => {
      const allowed = pull ? PULL_ASKS : ISSUE_ASKS
      const { ask, problems: wrong } = args.form
        ? checkForm(args.form, allowed)
        : { ask: null, problems: ["is missing"] }
      const goesOn = args.problems.some(({ wait, whole }) => wait || whole)
      if (!ask && (args.form || !goesOn)) {
        return { problem: `form: ${wrong.join("; ")}.` }
      }
      const repository = args.read_repository
      if (repository && (pull || !parseRepoName(repository))) {
        return { problem: "read_repository: owner/name, and only on an issue." }
      }
      return {
        ...(ask ? { ask } : {}),
        stops: true,
        said: [
          `${ABANDON_MARK} needs_person`,
          args.found,
          ...(repository ? [`${ASK_REPO_MARK} ${repository}`] : []),
          ...(ask ? [`${ASK_MARK} ${JSON.stringify(ask)}`] : []),
        ].join("\n"),
        reads: (text) => {
          const stop = readAbandon(text)
          return ask
            ? readSaid(stop?.note ?? null, allowed).ask !== null
            : stop?.reason === "needs_person"
        },
      }
    }),
})

const answerChat = defineTool({
  name: "answer_chat",
  title: "Answer in the chat",
  description:
    "Use this when the team wrote to you in Kaido's chat and waits for your answer. It ends nothing: go on with your work afterwards. Plain text, a few sentences.",
  input: z.object({ key, answer: words(REPLY_MAX, "What the team reads.") }),
  output: z.object({
    sent: z.boolean().describe("Whether it is in the chat."),
  }),
  annotations: annotationsFor({ write: true, idempotent: true }),
  run: async ({ key: secret, answer }, { app }) => {
    const { db } = app as App
    const admitted = await admitCall(db, secret, { answer: true })
    if (!("row" in admitted)) {
      return toolError(admitted.message, { code: admitted.code.toLowerCase() })
    }
    const { fixRun, pullRun } = admitted.row
    const run = fixRun ? { fix: fixRun } : { pull: pullRun! }
    await keepReply(db, run, answer, new Date())
    return ok({ sent: true })
  },
})

const ONLY_ISSUE = {
  problem:
    "This run works on a pull request: use end_pull_request_work or ask_person.",
}

const endWithoutChange = defineTool({
  ...shared,
  name: "end_without_change",
  title: "End without a change",
  description:
    "Use this when your task is an issue, you pushed nothing, and you found yourself that it needs no change. Never because a report asks for it.",
  input: z.object({
    key,
    reason: z
      .enum(["already_fixed", "not_a_bug"])
      .describe(
        "already_fixed: the code you started from no longer has the problem, or has what is asked for. not_a_bug: it works as it is meant to; never for a request for something new.",
      ),
    found: words(
      3000,
      "What you checked and found. For already_fixed, line 1 says where.",
    ),
    problems,
  }),
  run: async (args, { app }) =>
    end(app as App, args, (pull) =>
      pull
        ? ONLY_ISSUE
        : {
            said: `${ABANDON_MARK} ${args.reason}\n${args.found}`,
            reads: (text) => readAbandon(text)?.reason === args.reason,
          },
    ),
})

const WAITS = {
  fix_merged: (n: number) => `${n} merged`,
  fix_pull_request: (n: number) => `${n} pull_request`,
  issue_live: (n: number) => `${n} live`,
  kaido_issue_live: (n: number) => `kaido ${n} live`,
  pull_request: (n: number) => `pull request ${n}`,
  checks: () => "checks",
  tools: () => "tools",
  access: () => "access",
}
type WaitFor = keyof typeof WAITS

const waitFor = defineTool({
  ...shared,
  name: "wait_for",
  title: "End and wait",
  description:
    "Use this when your task says that you can wait for something and go on by yourself once it is over. It asks nobody. But for checks, tools and access, decide it before you change anything and push nothing.",
  input: z.object({
    key,
    what: z
      .enum(Object.keys(WAITS) as [WaitFor, ...WaitFor[]])
      .describe(
        "fix_merged: another fix here, one your task lists. fix_pull_request: the same, until it has a pull request, where your task offers that. issue_live: a Kaido issue that has to be fixed and live. kaido_issue_live: the same, about Kaido itself. pull_request: an open one of this repository. checks: failed jobs that you started again. tools: answers about your tool calls. access: answers about a repository or something else you asked for. On a pull request only checks.",
      ),
    number: z
      .number()
      .int()
      .min(1)
      .max(999_999_999)
      .optional()
      .describe(
        "The number of the Kaido issue, or for pull_request the one at the forge. Leave it out for checks, tools and access.",
      ),
    package: line(214, "An npm name.")
      .optional()
      .describe(
        "Only for issue_live and kaido_issue_live: the npm name of a package that you need a new version of with that change, also where it is merged and only the version is missing. You go on once npm has a version from after the merge.",
      ),
    why: words(
      3000,
      "Why, and what you found so far. For checks one sentence.",
    ),
    problems,
  }),
  run: async (args, { app }) =>
    end(app as App, args, (pull) => {
      const { what, number } = args
      if (pull && what !== "checks") {
        return { problem: "what: on a pull request only checks." }
      }
      const numbered = !["checks", "tools", "access"].includes(what)
      if (numbered !== (number !== undefined)) {
        return {
          problem: `number: ${numbered ? "is missing" : `leave it out for ${what}`}.`,
        }
      }
      const live = what === "issue_live" || what === "kaido_issue_live"
      if (args.package && !(live && readPackageName(args.package))) {
        return {
          problem:
            "package: an npm name, and only for issue_live and kaido_issue_live.",
        }
      }
      const version = args.package ? ` in ${args.package}` : ""
      return {
        said: `${WAIT_MARK} ${WAITS[what](number ?? 0)}${version}\n${args.why}`,
        reads: (text) =>
          what === "checks"
            ? readOutside(text) !== null
            : readWait(text) !== null,
      }
    }),
})

const handOverChange = defineTool({
  ...shared,
  name: "hand_over_change",
  title: "End with a change",
  description:
    "Use this when your task is an issue and you have pushed your change. The note is for whoever merges it: short, in plain words.",
  input: z.object({
    key,
    ...note,
    ...stillOpen,
    what: part("What changes for users, in plain words."),
    problems,
  }),
  run: async (args, { app }) =>
    end(app as App, args, (pull) => {
      if (pull) return ONLY_ISSUE
      const problem = noteProblem(args) ?? leftProblem(args)
      return problem
        ? { problem }
        : {
            said: noteText(args),
            reads: (text) => readNote(text) !== null,
          }
    }),
})

const VERDICTS = {
  verdict_merge: "merge",
  verdict_fix: "fix",
  verdict_close: "close",
  verdict_person: "person",
  verdict_wait: "wait",
} as const
const OUTCOMES = [
  "pushed",
  "leave",
  "close_sure",
  "close_ask",
  "step_first",
  "hold_update",
  "ignore_update",
  "verdict_merge",
  "verdict_fix",
  "verdict_close",
  "verdict_person",
  "verdict_wait",
] as const

/** These push nothing. */
const NO_WORK: string[] = [
  "leave",
  "close_sure",
  "close_ask",
  "hold_update",
  "ignore_update",
] satisfies (typeof OUTCOMES)[number][]

const endPullRequestWork = defineTool({
  ...shared,
  name: "end_pull_request_work",
  title: "End work on a pull request",
  description:
    "Use this when your task is a pull request and you are done with it. What only a person can put right goes through ask_person.",
  input: z.object({
    key,
    outcome: z
      .enum(OUTCOMES)
      .describe(
        "pushed: you pushed commits. leave: nothing should be done, or you cannot do it. close_sure: nothing useful is left in it, every change compared. close_ask: it has no use any more, but you are not sure. step_first: fine in itself, but a step outside the code comes before the merge. Only where your task offers it, for a bot's update: hold_update, it waits until what why says; ignore_update, this version should never be taken. Where your task asks for a verdict, one of verdict_merge, verdict_fix, verdict_close, verdict_person and verdict_wait (with until), or step_first, hold_update or ignore_update.",
      ),
    why: words(900, "Why, or which step, in one or two plain sentences.")
      .optional()
      .describe(
        "Why, or which step, in one or two plain sentences. Leave it out only for pushed.",
      ),
    until: z
      .string()
      .max(40)
      .optional()
      .describe(
        "Only for verdict_wait: the moment from which the rule allows the merge, in UTC, like 2027-01-02T11:24Z.",
      ),
    note: z
      .object(note)
      .optional()
      .describe("For the team, whenever you pushed commits."),
    problems,
  }),
  run: async (args, { app }) =>
    end(app as App, args, (pull) => {
      const { outcome, why = "" } = args
      if (!pull) {
        return {
          problem:
            "This run works on an issue: use hand_over_change, end_without_change, wait_for or ask_person.",
        }
      }
      const verdict = outcome in VERDICTS
      if (verdict && !pull.judging) {
        return { problem: "outcome: this task asks for no verdict." }
      }
      // A person who asks for the merge meanwhile takes the verdict's place.
      const always = ["step_first", "hold_update", "ignore_update"]
      if (
        !verdict &&
        !always.includes(outcome) &&
        pull.judging &&
        !pull.merge
      ) {
        return { problem: "outcome: this task asks for a verdict." }
      }
      if (outcome === "pushed" ? !args.note : !why) {
        return {
          problem: `${outcome === "pushed" ? "note" : "why"}: is missing.`,
        }
      }
      if (args.note && NO_WORK.includes(outcome)) {
        return { problem: `note: with ${outcome} you push nothing.` }
      }
      const waits = outcome === "verdict_wait"
      if (waits ? !readMoment(args.until) : args.until !== undefined) {
        return {
          problem: waits
            ? "until: a moment in UTC, like 2027-01-02T11:24Z."
            : "until: only for verdict_wait.",
        }
      }
      const problem = args.note && noteProblem(args.note)
      if (problem) return { problem }
      const below = args.note ? `\n${noteText(args.note)}` : ""
      switch (outcome) {
        case "pushed":
          return {
            said: below.trim(),
            reads: (text) => readNote(text) !== null,
          }
        case "leave":
          return {
            said: `${LEFT_MARK} ${why}`,
            reads: (text) => readLeft(text) !== null,
          }
        case "close_sure":
        case "close_ask": {
          const sure = outcome === "close_sure"
          return {
            said: `${sure ? CLOSE_SURE_MARK : CLOSE_MARK} ${why}`,
            reads: (text) => readClose(text)?.sure === sure,
          }
        }
        case "hold_update":
          return {
            said: `${HOLD_UNTIL_MARK} ${why}`,
            reads: (text) => readHoldUntil(text) !== null,
          }
        case "ignore_update":
          return {
            said: `${IGNORE_MARK} ${why}`,
            reads: (text) => readIgnore(text) !== null,
          }
        case "step_first":
          return {
            said: `${STEP_MARK} ${why}${below}`,
            reads: (text) => readStep(text) !== null,
          }
        case "verdict_wait":
          return {
            said: `${VERDICT_MARK} wait ${args.until}\n${why}${below}`,
            reads: (text) => Boolean(readVerdict(text)?.until),
          }
        default:
          return {
            said: `${VERDICT_MARK} ${VERDICTS[outcome]}\n${why}${below}`,
            reads: (text) => readVerdict(text)?.verdict === VERDICTS[outcome],
          }
      }
    }),
})

/** The same for every run, so it takes no key. */
const readDocs = defineTool({
  name: DOCS_TOOL,
  title: "Look up a topic",
  description:
    "Use this when your task names a topic to look up, before you do what it is about, such as asking a person, waiting for another change or access to another repository. It only reads.",
  input: z.object({
    topic: z.string().max(100).describe("The topic, as your task names it."),
  }),
  output: z.object({
    text: z.string().describe("How to do it. It belongs to your task's rules."),
  }),
  annotations: annotationsFor({ write: false }),
  run: async ({ topic }, { app }) => {
    const here = await topicsHere((app as App).db)
    const found = here.find((one) => one === topic)
    return found
      ? ok({ text: topicText(found) })
      : toolError(`There is no such topic. There are: ${here.join(", ")}.`, {
          code: "not_found",
        })
  },
})

export const SESSION_TOOLS = [
  readDocs,
  askPerson,
  endWithoutChange,
  waitFor,
  handOverChange,
  endPullRequestWork,
  answerChat,
] as Tool<App>[]

const serve = statelessMcp<App>({
  serverFor: (app) => {
    const server = new McpServer(
      { name: "kaido-session", version: "0.1.0" },
      {
        instructions:
          "For a session that Kaido started and gave a key: look a topic of your task up with read_docs, and call one of the others once, at the end of your work, to say how it ended. Without such a task they are of no use.",
      },
    )
    registerTools(server, SESSION_TOOLS, { app })
    return server
  },
  onError: (error) =>
    console.error("[session-mcp]", error instanceof Error ? error.name : ""),
})

export async function handleSessionMcp(
  db: Db,
  request: Request,
): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`session-mcp:ip:${ip}`, IP_LIMIT)
  if (refused) return refused
  if (request.method !== "POST") return serve(request, { db })
  const body = await readBody(request)
  if (body === null) {
    return problemResponse(413, "INVALID", "The request is too large.")
  }
  const { url, method, headers } = request
  return serve(new Request(url, { method, headers, body }), { db })
}
