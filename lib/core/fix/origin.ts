import { hashToken } from "@/lib/core/security/tokens"
import { OTHERS_COMMENTS, trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type { FixRun, Prisma, PullRun } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { UNTRUSTED_APPROVAL } from "@/lib/strings/review"

import {
  approvedAhead,
  askedElsewhere,
  foundThere,
  notListed,
} from "./companion"
import { fromFixer, privateHere, sendKeys } from "./findings"

/**
 * Why a person approves a fix that the AI issue reviewer wants, or null: the
 * fixer filed the issue, or a part of it, and gives itself no work, unless it
 * carries on what trusted people asked for (`carriedTrust`), or the
 * organization lets it and it all began with somebody trusted. That goes for
 * what it only found in another repository too. For a change that its work needs
 * there, only an admin's approval ahead for `repoId` lets it. Neither where that
 * is null, as it is not known yet what is fixed, nor where the words may hold
 * something private that others could read in what is pushed.
 */
export async function findingNeedsPerson(
  db: Db,
  issueId: string,
  repoId: string | null,
): Promise<string | null> {
  if (!(await fromFixer(db, issueId))) return null
  const repo =
    repoId === null
      ? null
      : await db.repo.findUnique({
          where: { id: repoId },
          select: { private: true },
        })
  if (await privateHere(db, issueId, repo)) return FINDING.privateApproval
  const elsewhere = await askedElsewhere(db, issueId)
  const inPlace =
    elsewhere === null ||
    (repoId !== null && (await foundThere(db, issueId, repoId)))
  if (inPlace && (await carriedTrust(db, issueId))) return null
  if (elsewhere === "needed") {
    return repoId !== null &&
      (await approvedAhead(db, issueId, repoId)) &&
      (await fromTrusted(db, issueId))
      ? null
      : FINDING.changeApproval
  }
  const { org } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { org: { select: { fixFindings: true } } },
  })
  if (!org.fixFindings) {
    return elsewhere ? FINDING.elsewhereOff : FINDING.approval
  }
  if (!inPlace) {
    return FINDING.elsewhereApproval
  }
  return (await fromTrusted(db, issueId)) ? null : FINDING.origin
}

export type Carried = {
  /** Who asked for the work it was filed in, as Kaido names them. */
  names: string[]
  /** The issues that work was on. */
  issues: {
    number: number
    orgId: string
    title: string | null
    confidential: boolean
  }[]
  /** That work needs it, or an admin filed it. Else a setting lets it start. */
  needed: boolean
}

/**
 * Whose approval an issue that a fixer filed carries, or null. Only what the
 * work it was filed in needs is within that approval, and what an admin read and
 * filed; what is just met on the way is where the organization says so
 * (`fixFindings`). All of it goes back to people who are trusted, whatever
 * `askUntrusted` says, and for the app the issue is in as well: who is listed
 * for one app, or whom one app vouches for, starts nothing in another.
 */
export async function carriedTrust(
  db: Db,
  issueId: string,
): Promise<Carried | null> {
  const { appId, orgId, org, findings } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: {
      appId: true,
      orgId: true,
      org: { select: { fixFindings: true } },
      findings: {
        select: { id: true, aside: true, repository: true, wait: true },
      },
    },
  })
  if (findings.length === 0) return null
  const byHand = await db.report.findMany({
    where: {
      channel: "fixer",
      adminId: { not: null },
      sendKeyHash: { in: findings.map(({ id }) => filedHash(id)) },
    },
    select: { sendKeyHash: true },
  })
  const needed = findings.every(
    ({ id, aside, repository, wait }) =>
      wait ||
      (repository !== null && !aside) ||
      byHand.some(({ sendKeyHash }) => sendKeyHash === filedHash(id)),
  )
  if (!needed && !org.fixFindings) return null
  const names = new Set<string>()
  let from: string[] = []
  const trusted = await allTheWay(db, issueId, async (db, id) => {
    const before = await workedOn(db, id, {
      strict: true,
      at: { appId, orgId },
      names,
    })
    if (id === issueId) from = before ?? []
    return before
  })
  if (!trusted || names.size === 0) return null
  const issues = await db.issue.findMany({
    where: { id: { in: from } },
    orderBy: { createdAt: "asc" },
    select: { number: true, orgId: true, title: true, confidential: true },
  })
  return { names: [...names], issues, needed }
}

/**
 * The setting that alone has a person asked about a change in `repoId`
 * (`Repo.companions`): of which repositories, or null where something else is in
 * the way too.
 */
export async function aheadFrom(db: Db, issueId: string, repoId: string) {
  const found = await notListed(db, issueId, repoId)
  if (!found || found.askers.length === 0) return null
  if (await privateHere(db, issueId, found.repo)) return null
  const { app } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { app: { select: { alwaysReviewFixes: true } } },
  })
  return !app.alwaysReviewFixes && (await fromTrusted(db, issueId))
    ? found
    : null
}

/** A person allows such changes from now on: it is listed where they are asked for. */
export async function allowAhead(
  db: Db,
  found: NonNullable<Awaited<ReturnType<typeof aheadFrom>>>,
): Promise<void> {
  for (const { id } of found.askers) {
    // In one statement: another save may be under way.
    await db.repo.updateMany({
      where: { id, NOT: { companions: { has: found.target } } },
      data: { companions: { push: found.target } },
    })
  }
}

/**
 * Why a person approves a fix that the AI issue reviewer wants for an issue in
 * which somebody who is not trusted has a word, or null: nobody such has, or
 * the organization does not ask for that (`Organization.askUntrusted`).
 */
export async function untrustedNeedsPerson(
  db: Db,
  issueId: string,
): Promise<string | null> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { org: { select: { askUntrusted: true } } },
  })
  return issue.org.askUntrusted && !(await onlyTeamWords(db, issueId))
    ? UNTRUSTED_APPROVAL
    : null
}

/**
 * Whether nobody but trusted people and Kaido itself has a word in an issue,
 * or in what led to it. No setting makes this wider.
 */
export async function onlyTeamWords(db: Db, issueId: string): Promise<boolean> {
  const { outage, mainBranch, _count } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: {
      outage: true,
      mainBranch: true,
      _count: {
        select: {
          reports: { where: { kind: "reply" } },
          messages: { where: OTHERS_COMMENTS },
        },
      },
    },
  })
  // Kaido writes the report of these itself. Others can only reply or comment.
  if ((outage || mainBranch) && _count.reports + _count.messages === 0) {
    return true
  }
  return allTheWay(db, issueId, (db, id) => workedOn(db, id, { strict: true }))
}

/**
 * Whether all that led to an issue goes back to people whose reports start a
 * fix without a person: an admin, a trusted requester, or, where the
 * organization does not ask about people who are not trusted, an app that sent
 * the report with its key. For an issue a fixer filed it follows each run
 * it was filed in to what that run worked on, and so on, whoever approved a fix on the
 * way. What cannot be told counts as no.
 */
export const fromTrusted = (db: Db, issueId: string): Promise<boolean> =>
  allTheWay(db, issueId, (db, id) => workedOn(db, id))

/**
 * The same for the work of a run: that on its issue, or on all the issues that
 * its pull request is for.
 */
export async function runFromTrusted(
  db: Db,
  { fix, pull }: { fix?: FixRun; pull?: PullRun },
): Promise<boolean> {
  if (fix) return fromTrusted(db, fix.issueId)
  const { private: isPrivate } = await db.repo.findUniqueOrThrow({
    where: { id: pull!.repoId },
    select: { private: true },
  })
  const issueIds = await behindPull(db, pull!, isPrivate)
  for (const id of issueIds ?? []) {
    if (!(await fromTrusted(db, id))) return false
  }
  return issueIds !== null
}

/**
 * Whether somebody unknown has a word in what led to an issue: a report without
 * an address, or one sent without a key and never confirmed. It is followed
 * back the same way, and what cannot be told counts as yes.
 */
export const fromAnonymous = async (db: Db, issueId: string) =>
  !(await allTheWay(db, issueId, knownBehind))

/** The same as `workedOn`, or null where a report is from nobody known. */
async function knownBehind(db: Db, issueId: string): Promise<string[] | null> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: { reports: true, findings },
  })
  const filed = issue.reports.filter((report) => report.channel === "fixer")
  const others = issue.reports.filter((report) => report.channel !== "fixer")
  const unknown = others.some(
    (report) =>
      report.trust === "anonymous" || (report.keyless && !report.confirmedAt),
  )
  return issue.reports.length === 0 || unknown
    ? null
    : foundIn(db, issueId, filed, issue.findings)
}

/** Follows an issue back to the first ones. False once `step` says null. */
async function allTheWay(
  db: Db,
  issueId: string,
  step: (db: Db, issueId: string) => Promise<string[] | null>,
): Promise<boolean> {
  const seen = new Set<string>()
  const next = [issueId]
  while (next.length > 0) {
    const id = next.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const before = await step(db, id)
    if (!before) return false
    next.push(...before)
  }
  return true
}

/**
 * The issues that fixers worked on when they filed this one, or null: somebody
 * else has a word in it, or a run is not on record. `strict`: also where the
 * organization does not ask about people who are not trusted. `at`: an app that
 * they have to be trusted for too. `names` gets who they are.
 */
async function workedOn(
  db: Db,
  issueId: string,
  {
    strict = false,
    at,
    names,
  }: {
    strict?: boolean
    at?: { appId: string; orgId: string }
    names?: Set<string>
  } = {},
): Promise<string[] | null> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: {
      org: { select: { askUntrusted: true } },
      _count: {
        select: { messages: { where: OTHERS_COMMENTS } },
      },
      reports: {
        include: {
          reporter: { select: { blockedAt: true } },
          app: { select: { alwaysReviewFixes: true } },
        },
      },
      findings,
    },
  })
  if (issue.reports.length === 0) return null
  const asks = strict || issue.org.askUntrusted
  // A comment from the forge by somebody else.
  if (asks && issue._count.messages > 0) return null
  const trusted = await trustedReports(db, issue)
  // As for their own fix: a person reads what they added first.
  if (trusted.some((row) => row.replied)) return null
  const there =
    at && at.appId !== issue.appId
      ? (await trustedReports(db, { id: issueId, ...at })).map(
          (row) => row.reportId,
        )
      : null
  const counted = there
    ? trusted.filter((row) => there.includes(row.reportId))
    : trusted
  const known = new Set(counted.map((row) => row.reportId))
  for (const { name } of counted) names?.add(name)
  const filed = issue.reports.filter((report) => report.channel === "fixer")
  const others = issue.reports.filter((report) => report.channel !== "fixer")
  const allMayStart = others.every(
    (report) =>
      known.has(report.id) ||
      (!asks &&
        report.channel === "api" &&
        report.trust !== "anonymous" &&
        !report.reporter.blockedAt &&
        !report.app.alwaysReviewFixes),
  )
  return allMayStart ? foundIn(db, issueId, filed, issue.findings) : null
}

const filedHash = (findingId: string) => hashToken(sendKeys.filed(findingId))

const findings = {
  include: {
    fixRun: { select: { issueId: true } },
    pullRun: {
      select: {
        repoId: true,
        prNumber: true,
        repo: { select: { private: true } },
      },
    },
  },
} satisfies Prisma.Issue$findingsArgs

/**
 * The issues of the runs that filed these reports of an issue, by its findings,
 * or null where that is not known.
 */
async function foundIn(
  db: Db,
  issueId: string,
  filed: { sendKeyHash: string | null }[],
  rows: Prisma.FixerFindingGetPayload<typeof findings>[],
): Promise<string[] | null> {
  const ids = rows.map((row) => row.id)
  if (!(await allOnRecord(db, issueId, filed, ids))) return null
  const before: string[] = []
  for (const { fixRun, pullRun } of rows) {
    if (fixRun) {
      before.push(fixRun.issueId)
      continue
    }
    const issueIds =
      pullRun && (await behindPull(db, pullRun, pullRun.repo.private))
    if (!issueIds) return null
    before.push(...issueIds)
  }
  return before
}

/** The issues a pull request is for, or null where others may have a word. */
async function behindPull(
  db: Db,
  { repoId, prNumber }: Pick<PullRun, "repoId" | "prNumber">,
  isPrivate: boolean | null,
): Promise<string[] | null> {
  // Its session reads the comments, which anybody may write on a public one.
  if (isPrivate !== true) return null
  const fixes = await db.fixRun.findMany({
    where: { repoId, prNumber },
    select: { issueId: true },
  })
  return fixes.length === 0 ? null : fixes.map((fix) => fix.issueId)
}

/**
 * Whether each report a fixer filed here still has its finding. A finding goes
 * with its run, and all of an issue's move along when it is filed again for
 * another app (`refile.ts`), which leaves one report for them all. So there
 * each report of the issue it came from has to have its own too.
 */
async function allOnRecord(
  db: Db,
  issueId: string,
  filed: { sendKeyHash: string | null }[],
  findings: string[],
): Promise<boolean> {
  const first = findings.map(filedHash)
  const seen = new Set<string>()
  const next = [{ id: issueId, filed }]
  for (let at = next.pop(); at; at = next.pop()) {
    if (seen.has(at.id)) continue
    seen.add(at.id)
    const others = at.filed.filter(
      ({ sendKeyHash }) => !sendKeyHash || !first.includes(sendKeyHash),
    )
    if (others.length === 0) continue
    const from = await db.issue.findMany({
      where: {
        id: { not: at.id },
        OR: [
          { duplicateOfId: at.id },
          // It stays open where others follow it.
          { reports: { some: { sendKeyHash: { in: first } } } },
        ],
      },
      select: {
        id: true,
        reports: {
          where: { channel: "fixer" },
          select: { sendKeyHash: true },
        },
      },
    })
    for (const { sendKeyHash } of others) {
      const source = from.find(({ id }) =>
        findings.some(
          (finding) => hashToken(sendKeys.refiled(id, finding)) === sendKeyHash,
        ),
      )
      if (!source) return false
      next.push({ id: source.id, filed: source.reports })
    }
  }
  return true
}
