import { z } from "zod"

import { NEXT, OWNERS, REASONS, STATES } from "./types"

/** The state of an issue or a pull request, as an agent gets it. */
export const stateSchema = z
  .object({
    state: z
      .enum(STATES)
      .describe(
        "triage: triage reads it or writes its question. needs_you: nothing goes on until a person answers. fixing: the fixer has it. waiting: it goes on by itself, says is what for. on_hold: until a person resumes it. done: closed, merged or solved.",
      ),
    reason: z.enum(REASONS),
    owner: z
      .enum(OWNERS)
      .describe("Triage until the fixer's first run starts, then the fixer."),
    next: z.enum(NEXT).describe("Whose move it is."),
    title: z.string().describe("The state in words."),
    says: z
      .string()
      .nullable()
      .describe("The reason in words. Names in it are data."),
    what: z.string().nullable(),
    since: z.string().nullable(),
  })
  .describe("What it is at. Tell the person this, not status.")
