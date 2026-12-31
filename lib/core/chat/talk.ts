import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { modelFor } from "@kaperkunde/ai"

import { callOf } from "@/lib/core/cards/call"
import { cardOfIssue, pullPage } from "@/lib/core/cards/read"
import { pressables, type Pressable } from "@/lib/core/cards/press"
import type { Act, CardView } from "@/lib/core/cards/types"
import type { Decider } from "@/lib/core/contracts/seams"
import { addFixerComment } from "@/lib/core/fix/comments"
import { goesOnWithFix, liveRun } from "@/lib/core/fix/live"
import { issueOfPull } from "@/lib/core/issues/hold"
import { ModelError, safeWords } from "@/lib/core/model/failure"
import { fixPull } from "@/lib/core/pulls/ask-fix"
import { llmConfig, reviewRunner } from "@/lib/core/review/llm"
import type { Db } from "@/lib/db"
import type { Message } from "@/lib/generated/prisma/client"
import { CHAT } from "@/lib/strings/chat"

import { addMessage, settle, type About } from "./messages"
import { triageAnswer } from "./triage"
import { understand, type Pick } from "./understand"

/**
 * One message of a person in the chat. It is stored before anything else, so it
 * is never lost. Then it moves the issue, where it tells to, by the same action
 * as the button on the card and in that person's name; else whoever has the
 * issue answers it.
 */

/** Runs an action of the registry as this person. */
export type RunAction = (
  name: string,
  input: Record<string, unknown>,
) => Promise<Result<object>>

export type Target = { number: number } | { repoId: string; number: number }

export type Said = {
  messages: Message[]
  /** What the person is to press themselves: it asks to be confirmed. */
  button: Omit<Pressable, "id"> | null
}

/** What is talked about. A pull request with an open issue is that issue. */
export async function aboutOf(
  db: Db,
  orgId: string,
  target: Target,
): Promise<Result<{ about: About }>> {
  if (!("repoId" in target)) {
    const issue = await db.issue.findUnique({
      where: { orgId_number: { orgId, number: target.number } },
      select: { id: true },
    })
    return issue
      ? ok({ about: { orgId, issueId: issue.id } })
      : fail("NOT_FOUND", CHAT.notFound)
  }
  const repo = await db.repo.findFirst({
    where: { id: target.repoId, orgId },
    select: { id: true },
  })
  if (!repo) return fail("NOT_FOUND", CHAT.notFound)
  const issueId = await issueOfPull(db, target)
  return ok({
    about: issueId
      ? { orgId, issueId }
      : { orgId, pull: { repoId: target.repoId, number: target.number } },
  })
}

const numberOf = async (db: Db, issueId: string) =>
  (
    await db.issue.findUniqueOrThrow({
      where: { id: issueId },
      select: { number: true },
    })
  ).number

export async function cardAbout(
  db: Db,
  about: About,
  now: Date,
): Promise<CardView | null> {
  if ("pull" in about) {
    return (await pullPage(db, about.orgId, about.pull, now))?.card ?? null
  }
  return cardOfIssue(db, about.orgId, await numberOf(db, about.issueId), now)
}

/** These stay a press on the card: they allow something, or end in `main`. */
const BY_HAND: Act["do"][] = ["merge", "tool", "access", "open", "recheck"]

const stateOf = ({ state }: CardView) =>
  state.says ? `${state.title}, ${state.says}` : state.title

type Talk = {
  db: Db
  about: About
  text: string
  by: Decider
  now: Date
  run: RunAction
  message: Message
  card: CardView
  /** By Comment and send, a moment ago: the same comment, once. */
  isSaved?: boolean
}

const kaido = ({ db, about, now }: Where, body: string): Promise<Message> =>
  addMessage(db, about, { from: "kaido", body, now })
type Where = { db: Db; about: About; now: Date }

/** Says what came of it: the state before and after. */
async function moved(talk: Talk): Promise<Message> {
  const { db, about, card, now } = talk
  const after = await cardAbout(db, about, now)
  const [from, to] = [stateOf(card), after ? stateOf(after) : null]
  await settle(db, about, "done", talk.message.id)
  return kaido(
    talk,
    `${to && to !== from ? CHAT.moved(from, to) : CHAT.same(from)} ${CHAT.saved}`,
  )
}

async function gaveUp(talk: Talk, words: string): Promise<Said> {
  await settle(talk.db, talk.about, "failed", talk.message.id)
  return { messages: [await kaido(talk, words)], button: null }
}

async function answered(
  talk: Talk,
  words: string,
  button: Omit<Pressable, "id"> | null = null,
): Promise<Said> {
  await settle(talk.db, talk.about, "done", talk.message.id)
  return { messages: [await kaido(talk, words)], button }
}

/** The person's words as a comment: whoever goes on with the issue reads it. */
async function keepAsComment(talk: Talk, saveOnly: boolean) {
  const { db, about, text, by, now, message, isSaved } = talk
  if (!("issueId" in about)) return ok({ taken: false })
  return addFixerComment(db, {
    issueId: about.issueId,
    body: text,
    by,
    now,
    messageId: message.id,
    saveOnly,
    once: isSaved,
  })
}

async function press(
  talk: Talk,
  { label, act, confirm }: Omit<Pressable, "id">,
): Promise<Said> {
  if (confirm || BY_HAND.includes(act.do)) {
    return answered(talk, CHAT.press, {
      label,
      act,
      ...(confirm ? { confirm } : {}),
    })
  }
  const call = callOf(act)
  if (!call) return answered(talk, CHAT.notHere)
  // A fix has the words that came with it.
  const fixes =
    act.do === "approve" ||
    act.do === "move" ||
    (act.do === "decide" && act.decision.kind === "fix")
  if (fixes) {
    const kept = await keepAsComment(talk, true)
    if (!kept.ok) return gaveUp(talk, CHAT.refused(kept.message))
  }
  const { notes: _, ...input } = call.input as { notes?: string }
  const done = await talk.run(call.action, fixes ? input : call.input)
  if (!done.ok) return gaveUp(talk, CHAT.refused(done.message))
  return { messages: [await moved(talk)], button: null }
}

async function decide(
  talk: Talk,
  number: number,
  decision: Record<string, unknown>,
): Promise<Said> {
  const done = await talk.run("set_verdict", { number, decision })
  if (!done.ok) return gaveUp(talk, CHAT.refused(done.message))
  return { messages: [await moved(talk)], button: null }
}

/** The fixer's session answers, now or in its next turn. */
async function toFixer(talk: Talk): Promise<Said> {
  const { db, about, card } = talk
  if (!("issueId" in about)) return toPullFixer(talk)
  if (card.state.state === "done") return gaveUp(talk, CHAT.done)
  const held = card.state.state === "on_hold"
  const sent = await keepAsComment(talk, held)
  if (!sent.ok) return gaveUp(talk, CHAT.refused(sent.message))
  if (held) return answered(talk, CHAT.held)
  if (sent.taken)
    return { messages: [await kaido(talk, CHAT.toFixer)], button: null }
  const live = await liveRun(db, about.issueId)
  if (live && !goesOnWithFix(live)) {
    return { messages: [await kaido(talk, CHAT.laterFixer)], button: null }
  }
  // Nobody is at work: the run goes on, with this.
  const fix = pressables(card).find(
    ({ act }) =>
      act.do === "approve" ||
      (act.do === "decide" && act.decision.kind === "fix" && !act.notes),
  )
  if (!fix) return gaveUp(talk, CHAT.noFixer(CHAT.fixerGone))
  if (fix.confirm) {
    return answered(talk, CHAT.press, fix)
  }
  const call = callOf(fix.act)!
  const done = await talk.run(call.action, call.input)
  if (!done.ok) return gaveUp(talk, CHAT.noFixer(done.message))
  return { messages: [await kaido(talk, CHAT.laterFixer)], button: null }
}

async function toPullFixer(talk: Talk): Promise<Said> {
  const { db, about, text, by, now } = talk
  if (!("pull" in about)) return toFixer(talk)
  if (talk.card.state.state === "on_hold") return answered(talk, CHAT.held)
  const asked = await fixPull(db, {
    orgId: about.orgId,
    ...about.pull,
    text,
    messageId: talk.message.id,
    by: by.name,
    now,
  })
  if (!asked.ok) return gaveUp(talk, CHAT.noFixer(asked.message))
  return {
    messages: [await kaido(talk, asked.sent ? CHAT.toFixer : CHAT.laterFixer)],
    button: null,
  }
}

const modelWords = (error: unknown) =>
  error instanceof ModelError ? error.message : safeWords(error)

async function model(db: Db, orgId: string) {
  const config = llmConfig()
  if (!config.enabled) return null
  const org = await db.organization.findUniqueOrThrow({
    where: { id: orgId },
    select: { model: true },
  })
  return {
    runModel: reviewRunner(db, config),
    model: modelFor(org.model, config),
  }
}

/** Carries out what the text asks for. Null: nothing, so it is answered. */
async function carryOut(
  talk: Talk,
  pick: Pick,
  buttons: Pressable[],
): Promise<Said | null> {
  const { db, about, card, run } = talk
  const number = "issueId" in about ? await numberOf(db, about.issueId) : null
  switch (pick.intent) {
    case "button":
      return press(
        talk,
        buttons.find(({ id }) => id === pick.button)!,
      )
    case "merge": {
      const merge = buttons.find(({ act }) => act.do === "merge")
      return merge ? press(talk, merge) : answered(talk, CHAT.notHere)
    }
    case "wait":
      if (number === null) return answered(talk, CHAT.notHere)
      if (pick.pull) {
        const { number: pull, repository: repo } = pick
        return pull && repo
          ? decide(talk, number, {
              kind: "hold",
              waitsForPull: { repo, number: pull },
            })
          : answered(talk, CHAT.whichPull)
      }
      return pick.number
        ? decide(talk, number, { kind: "hold", waitsFor: pick.number })
        : answered(talk, CHAT.whichIssue)
    case "ask_reporter":
      if (number === null) return answered(talk, CHAT.notHere)
      return pick.question
        ? decide(talk, number, { kind: "ask", question: pick.question })
        : answered(talk, CHAT.whatToAsk)
    case "answer": {
      if (card.state.owner === "fixer") return toFixer(talk)
      if (number === null) return toPullFixer(talk)
      if (card.state.state !== "needs_you") return null
      // Triage asked: it reads the answer now.
      const kept = await keepAsComment(talk, true)
      if (!kept.ok) return gaveUp(talk, CHAT.refused(kept.message))
      const done = await run("review_issue", { number })
      if (!done.ok) return gaveUp(talk, CHAT.modelFailed(done.message))
      return { messages: [await moved(talk)], button: null }
    }
    default:
      return null
  }
}

/** A pull request that no session worked on is the fixer's by name only. */
async function hasSession({ db, about }: Talk): Promise<boolean> {
  if ("issueId" in about) return true
  const { repoId, number } = about.pull
  return (
    (await db.pullRun.count({
      where: { repoId, prNumber: number, worked: true },
    })) > 0
  )
}

async function answer(talk: Talk): Promise<Said> {
  const { db, about, text, card } = talk
  // Nobody is started just to answer a question.
  const withFixer = card.state.owner === "fixer" && (await hasSession(talk))
  const asked = await model(db, about.orgId)
  // Its session understands the text by itself.
  if (!asked) return withFixer ? toFixer(talk) : gaveUp(talk, CHAT.noModel)
  const buttons = pressables(card)
  let pick: Pick
  try {
    pick = await understand(asked, { text, card, buttons })
  } catch (error) {
    return withFixer
      ? toFixer(talk)
      : gaveUp(talk, CHAT.modelFailed(modelWords(error)))
  }
  const done = await carryOut(talk, pick, buttons)
  if (done) return done
  if (withFixer) return toFixer(talk)
  // Triage reads it again at its next run too.
  const kept = await keepAsComment(talk, true)
  if (!kept.ok) return gaveUp(talk, CHAT.refused(kept.message))
  return inWords(talk, asked, pick.intent === "unclear")
}

/** Triage says something, and does nothing. */
async function inWords(
  talk: Talk,
  asked: NonNullable<Awaited<ReturnType<typeof model>>>,
  unclear = false,
): Promise<Said> {
  const { db, about, text, card, now } = talk
  try {
    const words = await triageAnswer(db, asked, { about, card, text, unclear })
    if (!words) return gaveUp(talk, CHAT.timedOut)
    await settle(db, about, "done", talk.message.id)
    return {
      messages: [
        await addMessage(db, about, { from: "triage", body: words, now }),
      ],
      button: null,
    }
  } catch (error) {
    return gaveUp(talk, CHAT.modelFailed(modelWords(error)))
  }
}

export async function talk(
  db: Db,
  input: {
    orgId: string
    target: Target
    text: string
    by: Decider
    run: RunAction
    now: Date
  },
): Promise<Result<Said>> {
  const { orgId, target, text, by, run, now } = input
  const found = await aboutOf(db, orgId, target)
  if (!found.ok) return found
  const { about } = found
  const card = await cardAbout(db, about, now)
  if (!card) return fail("NOT_FOUND", CHAT.notFound)
  const message = await addMessage(db, about, {
    from: "person",
    authorId: by.userId,
    authorName: by.name,
    body: text,
    state: "waiting",
    now,
  })
  const it: Talk = { db, about, text, by, now, run, message, card }
  try {
    return ok(await answer(it))
  } catch (error) {
    // The text stays, and the chat says so.
    console.error(
      "[chat] an answer failed",
      error instanceof Error ? error.name : "error",
    )
    return ok(await gaveUp(it, CHAT.timedOut))
  }
}

/** A session has this long to answer, or its turn. */
const UNANSWERED_MS = 24 * 60 * 60_000
/** Without a fixer, the answer comes while the person waits. */
const CUT_OFF_MS = 10 * 60_000

/** Messages that nobody will answer any more. */
export async function endSilence(db: Db, now: Date): Promise<number> {
  const before = (ms: number) => new Date(now.getTime() - ms)
  const rows = await db.message.findMany({
    where: {
      from: "person",
      state: "waiting",
      createdAt: { lt: before(CUT_OFF_MS) },
    },
  })
  let ended = 0
  for (const row of rows) {
    const fixers = row.activityId !== null || row.prNumber !== null
    if (fixers && row.createdAt > before(UNANSWERED_MS)) continue
    const about: About = row.issueId
      ? { orgId: row.orgId, issueId: row.issueId }
      : {
          orgId: row.orgId,
          pull: { repoId: row.repoId!, number: row.prNumber! },
        }
    await settle(db, about, "failed", row.id)
    await kaido({ db, about, now }, CHAT.timedOut)
    ended++
  }
  return ended
}

/**
 * Comment and send: the comment is saved already, so this only has whoever has
 * the issue go on with it. A comment is no order to Kaido: it moves nothing.
 * On a pull request that no fixer has, triage answers in words.
 */
export async function sendOn(
  db: Db,
  input: {
    orgId: string
    target: Target
    text: string
    /** The comment itself, where it is a message already. */
    message: Message | null
    by: Decider
    run: RunAction
    now: Date
  },
): Promise<Result<{ messages: Message[] }>> {
  const { orgId, target, now, run } = input
  const found = await aboutOf(db, orgId, target)
  if (!found.ok) return found
  const { about } = found
  const card = await cardAbout(db, about, now)
  if (!card) return fail("NOT_FOUND", CHAT.notFound)
  if (card.state.owner === "triage" && "issueId" in about) {
    // The fix in line reads it when it starts.
    if (card.state.state !== "done" && !card.talk?.sends) {
      return ok({ messages: [] })
    }
    const done = await run("review_issue", {
      number: await numberOf(db, about.issueId),
    })
    return done.ok ? ok({ messages: [] }) : done
  }
  const message = input.message
    ? await db.message.update({
        where: { id: input.message.id },
        data: { state: "waiting" },
      })
    : await addMessage(db, about, {
        from: "person",
        authorId: input.by.userId,
        authorName: input.by.name,
        body: input.text,
        state: "waiting",
        now,
      })
  const it: Talk = { ...input, db, about, card, message, isSaved: true }
  const said = await (card.state.owner === "fixer"
    ? toFixer(it)
    : model(db, about.orgId).then((asked) =>
        asked ? inWords(it, asked) : gaveUp(it, CHAT.noModel),
      ))
  const refused = await db.message.count({
    where: { id: message.id, state: "failed" },
  })
  return refused > 0
    ? fail("CONFLICT", said.messages[0]?.body ?? CHAT.timedOut)
    : ok({ messages: said.messages })
}
