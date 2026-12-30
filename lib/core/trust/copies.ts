/**
 * A report that was copied into an older issue, as that one was opened again
 * for it (`review/reopen.ts`). Its `forgeRef` names the first one, which says
 * what happened to it since.
 */

const COPY = /^copy:([^:]+):/

export const copyRef = (reportId: string, issueId: string) =>
  `copy:${reportId}:${issueId}`

/** The report this is a copy of, or null. */
export const originOf = (forgeRef: string | null): string | null =>
  COPY.exec(forgeRef ?? "")?.[1] ?? null
