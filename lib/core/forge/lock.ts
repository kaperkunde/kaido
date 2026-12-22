/**
 * One thing at a time per key, so a webhook, the poll and an admin's click do
 * not create the same row twice. In memory: Kaido is one process.
 */
const tails = new Map<string, Promise<unknown>>()

export async function withLock<T>(
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const next = (tails.get(key) ?? Promise.resolve()).then(run, run)
  const tail = next.catch(() => {})
  tails.set(key, tail)
  try {
    return await next
  } finally {
    if (tails.get(key) === tail) tails.delete(key)
  }
}
