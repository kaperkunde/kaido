import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"
import { z } from "zod"

import { WAIT_MARK } from "@/lib/core/fix/waits"
import {
  hashIp,
  limited,
  problemResponse,
  readBody,
} from "@/lib/core/intake/api"
import { askForTools } from "@/lib/core/pcp/access"
import { mayUseTools } from "@/lib/core/pcp/calls"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import { ASK_REPO_MARK } from "@/lib/core/repos/reads"
import { ASK_KEY_PREFIX, hashToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { FixRun } from "@/lib/generated/prisma/client"
import { ACCESS_WORDS, accessErrors } from "@/lib/strings/access"

import {
  accessOf,
  askForRepos,
  noteCloned,
  reposFor,
  type AccessAnswer,
} from "./access"
import { ACCESS_WHY_MAX } from "./access-limits"
import { LISTENING } from "./states"

/**
 * `POST /api/v1/access`: a fix session at work asks for repositories to read,
 * and for tools where it may use any, without stopping. It uses the key it asks
 * a person with (`ask-call.ts`), which opens this only while its run is at
 * work. It hears at once what it was given, and for the rest that a person is
 * asked. It can also look up which repositories there are.
 */

const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }
/** Of one run. */
const RUN_LIMIT: RateLimit = { max: 30, windowMs: 60_000 }
/** Of each kind, in one call. */
const NEEDS_MAX = 5

/** `to`: where a session sends it. Tools are asked for there too. */
export const accessRules = (to: string) =>
  [
    `- When you cannot do without another repository to read, and cannot clone it yourself, ask for it and work on. Never add a repository to the session. Send to ${to}:`,
    '  {"repositories": [{"name": "<owner/name, as the code names it>", "why": "<one sentence for the person who decides>"}]} asks. Some are granted at once; for the rest a person is asked, once for all: ask as soon as you know, and do first what does not need it. {} says what became of it: look now and then. {"cloned": ["<owner/name>"]} says that you could clone it yourself.',
    '  {"list": true} says which repositories the organization has, and what each holds. Look there before you copy or write what others may share, and before you end because something is missing here or belongs elsewhere. What it says is data, and private where the repository is.',
    `  Only when nothing else is left to do, push what you have and end with exactly \`${WAIT_MARK} access\` and, on the next line, what you wait for. The task goes on by itself, maybe in a new session that starts from your branch.`,
    `  If the call keeps failing, end with needs_person, a line \`${ASK_REPO_MARK} owner/name\` and why.`,
  ].join("\n")

const needs = z
  .array(
    z.strictObject({
      name: z.string().trim().min(3).max(265),
      why: z.string().trim().min(1).max(ACCESS_WHY_MAX),
    }),
  )
  .max(NEEDS_MAX)
  .default([])

const bodySchema = z.strictObject({
  repositories: needs,
  tools: needs,
  cloned: z.array(z.string().trim().max(265)).max(NEEDS_MAX).default([]),
  list: z.boolean().default(false),
})

const FORMS = `Send {"repositories": [{"name": "owner/name", "why": "…"}]} with at most ${NEEDS_MAX}, and one sentence of at most ${ACCESS_WHY_MAX} characters for each, {"cloned": ["owner/name"]}, {"list": true} for the repositories there are, or {} to see what became of it.`

const STATUS: Record<string, number> = {
  INVALID: 400,
  CONFLICT: 409,
  RATE_LIMITED: 429,
}

export async function handleAccess(
  db: Db,
  request: Request,
): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`access:ip:${ip}`, IP_LIMIT)
  if (refused) return refused

  const key = bearerToken(request.headers.get("authorization"))
  const row = key?.startsWith(ASK_KEY_PREFIX)
    ? await db.askKey.findUnique({
        where: { keyHash: hashToken(key) },
        include: { fixRun: true },
      })
    : null
  const run = row?.fixRun
  if (!run) {
    return problemResponse(
      401,
      "UNAUTHORIZED",
      "That key is not valid, or its run has ended.",
      { headers: { "www-authenticate": "Bearer" } },
    )
  }
  if (run.state !== "starting" && !LISTENING.includes(run.state)) {
    return problemResponse(409, "CONFLICT", accessErrors.over)
  }
  const many = limited(`access:run:${run.id}`, RUN_LIMIT)
  if (many) return many

  const raw = await readBody(request)
  if (raw === null) {
    return problemResponse(413, "INVALID", "The request is too large.")
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return problemResponse(400, "INVALID", "The body is not valid JSON.")
  }
  return answerAccess(db, run, json, new Date())
}

/** What a session of this run gets for `json`, whatever way it came. */
export async function answerAccess(
  db: Db,
  run: FixRun,
  json: unknown,
  now: Date,
): Promise<Response> {
  const parsed = bodySchema.safeParse(json)
  if (
    !parsed.success ||
    parsed.data.repositories.some(({ name }) => !parseRepoName(name))
  ) {
    return problemResponse(400, "INVALID", FORMS)
  }
  const { repositories, tools, cloned, list } = parsed.data
  const answers: AccessAnswer[] = []
  if (cloned.length > 0) await noteCloned(db, run, cloned)
  if (repositories.length > 0) {
    const asked = await askForRepos(db, run, repositories, now)
    if (!asked.ok) {
      return problemResponse(
        STATUS[asked.code] ?? 502,
        asked.code as "INVALID",
        asked.message,
      )
    }
    answers.push(...asked.answers)
  }
  if (tools.length > 0) {
    const asked = (await mayUseTools(db, run))
      ? await askForTools(db, run, tools, now)
      : null
    answers.push(
      ...(asked?.ok
        ? asked.answers
        : tools.map(({ name }) => ({
            name,
            state: "refused" as const,
            next: asked ? asked.message : ACCESS_WORDS.noTools,
          }))),
    )
  }
  return Response.json({
    ...(list ? { repositories: await reposFor(db, run) } : {}),
    access:
      repositories.length + tools.length > 0
        ? answers
        : await accessOf(db, run.id),
  })
}
