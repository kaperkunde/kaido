/**
 * One change to an issue at a time. Kaido runs in one process, so a double
 * click, a person and the scheduler all queue here.
 */
const tails = new Map<string, Promise<unknown>>()

export async function withIssueLock<T>(
  issueId: string,
  run: () => Promise<T>,
): Promise<T> {
  const next = (tails.get(issueId) ?? Promise.resolve()).then(run, run)
  const tail = next.catch(() => {})
  tails.set(issueId, tail)
  try {
    return await next
  } finally {
    if (tails.get(issueId) === tail) tails.delete(issueId)
  }
}
