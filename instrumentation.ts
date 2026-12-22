/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return
  const { start } = await import("./lib/server/start")
  await start()
}
