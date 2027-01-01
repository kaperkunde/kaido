import { fail, ok } from "@kaperkunde/next-kit"

import type {
  Fixer,
  FixerPoll,
  FixerStart,
  FixerStatus,
  FixerUsage,
} from "@/lib/core/contracts/fixer"

/** A fixer whose sessions a test moves along by hand. */
export type FakeFixer = Fixer & {
  signedIn: boolean
  /** While true, status, sign-in, start and poll fail. */
  down: boolean
  sessions: Map<
    string,
    {
      run: FixerStart
      poll: FixerPoll
      stopped: boolean
      archived: boolean
      messages: string[]
      /** What it was told with each no. */
      declined: { message: string; id?: string }[]
    }
  >
  /** While true, sending a message fails. */
  refuseSend: boolean
  /**
   * While true it is like Codex cloud: a session at work takes no message, and
   * a stop does not end its turn.
   */
  oneTurn: boolean
  /** While set, no session starts and none takes a message, with these words. */
  limit: string | null
  /** While set, no session starts, for this reason. */
  broken: string | null
  /** What else it says of itself. */
  about: Partial<FixerStatus>
  /** What it says of the plan. Null: it cannot say. */
  plan: FixerUsage | null
  /** While true, an archived session can be brought back. */
  allowUnarchive: boolean
  /** What it was asked to make. Each name gets one environment. */
  environments: Parameters<Fixer["makeEnvironment"]>[0][]
  set(externalId: string, poll: FixerPoll): void
}

export function fakeFixer(): FakeFixer {
  const unavailable = () => fail("UNAVAILABLE", "The fixer did not answer.")
  const fixer: FakeFixer = {
    signedIn: true,
    down: false,
    refuseSend: false,
    oneTurn: false,
    limit: null,
    broken: null,
    about: {},
    plan: null,
    allowUnarchive: false,
    environments: [],
    sessions: new Map(),
    set(externalId, poll) {
      const session = fixer.sessions.get(externalId)
      if (session) session.poll = poll
    },
    async status() {
      if (fixer.down) return unavailable()
      return ok({ ...fixer.about, signedIn: fixer.signedIn })
    },
    async usage() {
      return fixer.down || !fixer.plan ? unavailable() : ok(fixer.plan)
    },
    async loginStart() {
      if (fixer.down) return unavailable()
      return ok({
        url: "https://fixer.example/login",
        expiresAt: new Date(Date.now() + 15 * 60_000),
      })
    },
    async loginFinish(code) {
      if (fixer.down) return unavailable()
      if (code !== "good-code")
        return fail("INVALID", "That code did not work.")
      fixer.signedIn = true
      return ok()
    },
    async start(run) {
      if (fixer.down) return unavailable()
      if (fixer.limit) return fail("INVALID", fixer.limit)
      if (fixer.broken) return fail("INVALID", fixer.broken)
      const externalId = `session_${fixer.sessions.size + 1}`
      fixer.sessions.set(externalId, {
        run,
        poll: { state: "working" },
        stopped: false,
        archived: false,
        messages: [],
        declined: [],
      })
      return ok({
        externalId,
        url: `https://fixer.example/${externalId}`,
      })
    },
    async poll(externalId) {
      if (fixer.down) return unavailable()
      return ok(fixer.sessions.get(externalId)?.poll ?? { state: "gone" })
    },
    async send(externalId, message) {
      const session = fixer.sessions.get(externalId)
      if (fixer.down || fixer.refuseSend || !session) return unavailable()
      if (fixer.limit) return fail("INVALID", fixer.limit)
      if (fixer.oneTurn) {
        if (session.poll.state === "working") {
          return fail("CONFLICT", "Session is busy.")
        }
        session.poll = { ...session.poll, state: "working" }
      }
      session.messages.push(message)
      return ok()
    },
    async decline(externalId, message, id) {
      const session = fixer.sessions.get(externalId)
      if (fixer.down || !session) return unavailable()
      session.declined.push({ message, ...(id ? { id } : {}) })
      return ok()
    },
    async stop(externalId) {
      const session = fixer.sessions.get(externalId)
      if (session) session.stopped = true
      if (fixer.oneTurn) return ok({ acknowledged: false })
      return ok()
    },
    async archive(externalId) {
      const session = fixer.sessions.get(externalId)
      if (session) session.archived = true
      return ok()
    },
    async unarchive(externalId) {
      const session = fixer.sessions.get(externalId)
      if (fixer.down) return unavailable()
      if (!fixer.allowUnarchive || !session) {
        return fail("INVALID", "It asks for a trusted device.")
      }
      session.archived = false
      session.poll = { ...session.poll, state: "turn_ended" }
      return ok()
    },
    async makeEnvironment(asked) {
      if (fixer.down) return unavailable()
      if (fixer.broken) return fail("INVALID", fixer.broken)
      const names = fixer.environments.map(({ name }) => name)
      if (!names.includes(asked.name)) fixer.environments.push(asked)
      const at = fixer.environments.findIndex(({ name }) => name === asked.name)
      return ok({ id: `env_made_${at + 1}`, note: "Private to this account." })
    },
  }
  return fixer
}
