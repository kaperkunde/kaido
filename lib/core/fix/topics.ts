import { clientIpFromHeaders, type RateLimit } from "@kaperkunde/security"

import { hashIp, limited, problemResponse } from "@/lib/core/intake/api"
import { ASK_REPO_MARK } from "@/lib/core/repos/reads"
import { absolute, paths } from "@/lib/core/urls"
import { env } from "@/lib/env"

import { CLOSE_RULE } from "./abandon"
import { accessRules } from "./access-call"
import { ASK_RULES } from "./ask"
import { askCallRules, TOOLS_OF } from "./ask-call"
import { CHANGE_MARK, CHANGE_RULES } from "./companion"
import { FINDING_MARK, findingRules } from "./findings"
import { waitRules } from "./wait"
import { WAIT_MARK } from "./waits"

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
] as const
export type Topic = (typeof TOPICS)[number]

/** Sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }

const SEND = "  Your task says how to send something to an address of Kaido."

export function topicText(topic: Topic): string {
  switch (topic) {
    case "asking":
      return [
        "- To ask a person, end with needs_person. With the tool ask_person, give the form as its argument instead of all that follows about sending it.",
        ...ASK_RULES,
        askCallRules({ url: absolute(paths.apiAsk()) }),
        SEND,
        CLOSE_RULE,
      ].join("\n")
    case "waiting":
      return waitRules(null, false)
    case "access":
      return `${accessRules({ url: absolute(paths.apiAccess()) })}\n${SEND}`
    case "other_repositories":
      return CHANGE_RULES
    case "problems":
      return findingRules(true)
  }
}

export function handleDocs(request: Request, name: string): Response {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`docs:ip:${ip}`, IP_LIMIT)
  if (refused) return refused
  const topic = TOPICS.find((one) => one === name)
  if (!topic) {
    return problemResponse(
      404,
      "NOT_FOUND",
      `There is no such topic. There are: ${TOPICS.join(", ")}.`,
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
 * The lines in a task: when to look each up, and enough to end properly where
 * Kaido does not answer.
 */
export function topicRules(
  issues: number[],
  { trusted, tools }: { trusted: boolean; tools: boolean },
): string {
  const curl = `curl -fsS -m 30 ${absolute(paths.apiDocs("<topic>"))}`
  const underWay =
    issues.length > 0
      ? ` For another fix that is under way here (${issues.join(", ")}), write merged${trusted ? "" : ", or pull_request to build on its pull request,"} in place of live.`
      : ""
  return [
    `- Look a topic up before you do what it is about, and only then: ${
      tools
        ? `with the tool ${DOCS_TOOL} ${TOOLS_OF}, or without it with  ${curl}`
        : `with  ${curl}`
    }  . What it says belongs to these rules. If Kaido does not answer, do what stands here:`,
    "  asking: before you end with needs_person. Else as said above.",
    `  waiting: when yours may depend on another change, or an open pull request may make it already. Check that in the code, before you change anything. Else push nothing and make your last message exactly \`${WAIT_MARK} <Kaido issue number> live\` or \`${WAIT_MARK} pull request <number>\`, and why on the next line.${underWay}`,
    `  access: when you cannot do without another repository, or before you copy or write what others may share. Never add a repository to the session. Else end with needs_person, a line \`${ASK_REPO_MARK} owner/name\` and why.`,
    `  other_repositories: when your fix needs a change in one, or a part of the issue belongs there. Do your part here; another session makes that one. Else put at the end of your last message \`${CHANGE_MARK} owner/name\`, then lines that start with Title:, Needed:, Change: and Interface:.`,
    `  problems: when a fault or limit of Kaido, which gave you this task, something you lack here or a separate bug stands in your way or turns up. Else put at the end of your last message \`${FINDING_MARK} <kaido, owner/name, or app for anything else>\`, a line that starts with Title:, and what you found. No secrets, code, links or names of people there.`,
  ].join("\n")
}
