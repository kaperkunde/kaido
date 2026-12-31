import { onlyTeamWords } from "@/lib/core/fix/origin"
import { modelStop } from "@/lib/core/model/state"
import type { Db } from "@/lib/db"
import { MODEL } from "@/lib/strings/model"
import { BY_SESSION } from "@/lib/strings/review"

import { llmConfig } from "./llm"

/**
 * Triage by sessions: which issues a session may read. A session can push to
 * its repository and no provider offers one that cannot, so it gets only what
 * trusted people wrote, whatever `Organization.askUntrusted` says. The model
 * judges the rest over the API, where it can change nothing. Without a model
 * those wait for a person.
 */

/** Read this after the text it is about: what comes in between is not in it. */
export const sessionMayRead = (db: Db, issueId: string): Promise<boolean> =>
  onlyTeamWords(db, issueId)

/** Of these issues, the ones a session may read. */
export async function readable(db: Db, ids: string[]): Promise<Set<string>> {
  const may = new Set<string>()
  for (const id of new Set(ids)) {
    if (await sessionMayRead(db, id)) may.add(id)
  }
  return may
}

/**
 * Why the model does not judge what no session may read, or null. `until`: when
 * Kaido looks at the model again. A person who asks may have just mended it.
 */
export async function modelAway(
  db: Db,
  { byPerson = false } = {},
): Promise<{ why: string; until: Date | null } | null> {
  if (!llmConfig().enabled) return { why: BY_SESSION.noModel, until: null }
  const stop = byPerson ? null : await modelStop(db)
  return stop && { why: MODEL.trouble[stop.reason], until: stop.nextLookAt }
}
