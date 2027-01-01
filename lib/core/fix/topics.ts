import { clientIpFromHeaders, type RateLimit } from "@kaperkunde/security"

import { hashIp, limited, problemResponse } from "@/lib/core/intake/api"
import { usesPcp } from "@/lib/core/pcp/connection"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import {
  BROKEN_TEST_RULE,
  CI_FILES_RULE,
  defaultRules,
  FRESH_BASE_RULE,
  READING_RULE,
  TEST_RULE,
  WAITING_RULE,
} from "@/lib/strings/fix"
import { CLONE_PUBLIC_RULE } from "@/lib/strings/reads"

import { CLOSE_RULE, NEEDS_PERSON } from "./abandon"
import { accessRules } from "./access-call"
import { ASK_RULES } from "./ask"
import { askCallRules, TOOLS_OF } from "./ask-call"
import { CHANGE_RULES } from "./companion"
import { findingRules } from "./findings"
import { NOTE_FORM, STILL_OPEN_RULE } from "./note"
import { outsideRules } from "./outside"
import { readRulesText } from "./read-call"
import { sendRule } from "./run-key"
import { toolRules } from "./tool-call"
import { waitRules } from "./wait"
import { CALL_MARK } from "./waits"

/**
 * The long rules of a fix that only some sessions need. A task has a line for
 * each topic, and the session looks up the one it needs: with the tool
 * `read_docs` (`lib/core/session-mcp.ts`), or at `GET /api/v1/docs/<topic>`
 * where it lacks Kaido's tools. They are the same for every run and hold
 * nothing private, so reading them takes no key. An install that sessions
 * cannot reach has them in the task.
 */

export const DOCS_TOOL = "read_docs"

export const TOPICS = [
  "asking",
  "waiting",
  "access",
  "other_repositories",
  "problems",
  "checks",
  "part_left",
  "ending",
  "failed_runs",
  "kaido",
  "tools",
] as const
export type Topic = (typeof TOPICS)[number]

/** Those of this install: without a PCP nothing tells of its tools. */
export const topicsHere = async (db: Db): Promise<Topic[]> =>
  (await usesPcp(db)) ? [...TOPICS] : TOPICS.filter((one) => one !== "tools")

/** Sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }

export const topicText = (topic: Topic): string =>
  textOf(topic, {
    ask: [askCallRules({ url: absolute(paths.apiAsk()) }), sendRule()],
    access: absolute(paths.apiAccess()),
    read: absolute(paths.apiRead()),
    tools: absolute(paths.apiTools()),
    after: [sendRule()],
  })

/** The same for a session that asks in its messages (`message-call.ts`). */
export const topicByMessage = (topic: Topic): string => {
  const to = (what: string) =>
    `Kaido in a message, after ${CALL_MARK}, as {"${what}": <what you send>}`
  return textOf(topic, {
    ask: [],
    access: to("access"),
    read: to("read"),
    tools: to("tools"),
    after: [],
  })
}

type Ways = {
  ask: string[]
  access: string
  read: string
  tools: string
  after: string[]
}

function textOf(topic: Topic, ways: Ways): string {
  switch (topic) {
    case "asking":
      return [
        `- ${NEEDS_PERSON}`,
        "- Where you ask whether something may be public: say what it is and where it would go. The team's instructions may say where that line is.",
        "- To ask a person, end with needs_person. With the tool ask_person, give the form as its argument instead of all that follows about sending it.",
        ...ASK_RULES,
        ...ways.ask,
        CLOSE_RULE,
      ].join("\n")
    case "waiting":
      return waitRules(null, false)
    case "access":
      return [accessRules(ways.access), ...ways.after, CLONE_PUBLIC_RULE].join(
        "\n",
      )
    case "other_repositories":
      return CHANGE_RULES
    case "problems":
      return findingRules(true)
    case "checks":
      return [
        defaultRules(
          FRESH_BASE_RULE("<the branch your task names>"),
          TEST_RULE,
          BROKEN_TEST_RULE,
          READING_RULE,
          WAITING_RULE,
        ),
        CI_FILES_RULE("<owner/name of your repository>"),
      ].join("\n")
    case "part_left":
      return STILL_OPEN_RULE.trim()
    case "ending":
      return `- When you have pushed a change and lack the tools to end with, make your last message this note, as plain text, with nothing before it:\n${NOTE_FORM}`
    case "failed_runs":
      return outsideRules("<owner/name of your repository>")
    case "kaido":
      return [readRulesText(ways.read), ...ways.after].join("\n")
    case "tools":
      return [toolRules(ways.tools, ways.access), ...ways.after].join("\n")
  }
}

export async function handleDocs(
  db: Db,
  request: Request,
  name: string,
): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`docs:ip:${ip}`, IP_LIMIT)
  if (refused) return refused
  const here = await topicsHere(db)
  const topic = here.find((one) => one === name)
  if (!topic) {
    return problemResponse(
      404,
      "NOT_FOUND",
      `There is no such topic. There are: ${here.join(", ")}.`,
    )
  }
  return new Response(`${topicText(topic)}\n`, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}

/**
 * The lines in a task: when to look each up. What keeps something safe stands
 * here too, and so does what to do where Kaido does not answer.
 */
export function topicRules(
  issues: number[],
  given: {
    trusted: boolean
    /** It has the tools of `lib/core/session-mcp.ts`. */
    tools: boolean
    mainBranch: boolean
  },
): string {
  const curl = `curl -fsS -m 30 ${absolute(paths.apiDocs("<topic>"))}`
  const underWay =
    issues.length > 0
      ? ` For another fix that is under way here (${issues.join(", ")}) you can wait until it is merged${given.trusted ? "" : ", or has a pull request to build on (pull_request)"}.`
      : ""
  return [
    `- Look a topic up before you act, when its line fits: ${
      given.tools
        ? `with the tool ${DOCS_TOOL} ${TOOLS_OF}, or with  ${curl}`
        : `with  ${curl}`
    }  . It belongs to these rules. If Kaido does not answer, go on without, or end with needs_person and say what you need.`,
    "  asking: you will end with needs_person.",
    `  waiting: yours may depend on another change, or an open pull request may make it already. Check that in the code first.${underWay}`,
    "  access: you need another repository, or will write what others may share. Never add one to the session. A public one you may clone outside yours, only to read.",
    "  other_repositories: a part of the work belongs in one. Do your part here.",
    "  problems: a fault of Kaido, something you lack here or a separate bug turns up.",
    "  checks: another test fails, CI runs none, or you need a CI job or its pictures.",
    "  part_left: a part of the issue may be left.",
    "  kaido: you need to read another issue, the triage rules or how sessions stand, all in Kaido itself.",
    ...(given.tools
      ? [
          "  ending: you have pushed, and a tool to end with is missing or fails.",
        ]
      : []),
    ...(given.mainBranch
      ? [
          "  failed_runs: the cause of a failed check is outside the code and may pass by itself, like a timeout or a service that was down. Then change no code. It says how to run the failed jobs again, and when not to.",
        ]
      : []),
  ].join("\n")
}
