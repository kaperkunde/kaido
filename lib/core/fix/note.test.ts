import { describe, expect, it } from "vitest"

import { TRY_AGAIN } from "@/lib/strings/state"

import {
  nameOfRest,
  noteSection,
  readByHand,
  readNote,
  readStillOpen,
} from "./note"

const say = (text: string) => `KAIDO-NOTE\n${text}`

/** What is inside the code block of the section. */
function inside(section: string) {
  const found = /\n(`{3,})text\n([\s\S]*)\n\1$/.exec(section)
  if (!found) throw new Error(`No code block in: ${section}`)
  return { fence: found[1]!, text: found[2]! }
}

describe("the note for the person who merges", () => {
  it("is what follows the mark, line by line", () => {
    expect(readNote(say("Checked: ran it.\r\nCause: the date.\n"))).toBe(
      "Checked: ran it.\nCause: the date.",
    )
  })

  it.each([
    ["no message", undefined],
    ["other words", "Done. I pushed the fix."],
    ["words before the mark", "Done.\nKAIDO-NOTE\nChecked: it."],
    ["a mark in a quote", "> KAIDO-NOTE\nChecked: it."],
    ["nothing after the mark", "KAIDO-NOTE\n \n"],
  ])("is none for %s", (_what, message) => {
    expect(readNote(message)).toBeNull()
  })

  it("holds no secret, also not one with something invisible in it", () => {
    const note = readNote(
      say(
        "Ran it with ghp_abcdefghijklmnopqrstuvwxyz0123456789, token=abc123def456, gh\u200bp_zyxwvutsrqponmlkjihg and sam@example.org\u202e",
      ),
    )!
    for (const secret of ["ghp_", "abc123", "zyxw", "sam@", "\u202e"]) {
      expect(note).not.toContain(secret)
    }
  })

  it("is cut when it is long, and says so", () => {
    const note = readNote(say("word ".repeat(2000)))!
    expect(note.length).toBeLessThanOrEqual(2000)
    expect(note).toContain("[cut short]")
  })

  it("is never cut through a character, which a forge would refuse", () => {
    for (const pad of ["", "a"]) {
      const note = readNote(say(pad + "\u{1F600}".repeat(1500)))!
      expect(note.isWellFormed()).toBe(true)
      expect(noteSection(note).isWellFormed()).toBe(true)
      expect(noteSection(pad + "\u{1F600}".repeat(90)).isWellFormed()).toBe(
        true,
      )
    }
  })
})

describe("what a note leaves open", () => {
  it("is its own line, up to the next one", () => {
    expect(
      readStillOpen(
        readNote(
          say(
            "What: it recovers.\nStill open: the cause,\nin the queue.\nNot checked: load.",
          ),
        ),
      ),
    ).toBe("the cause, in the queue.")
    expect(readStillOpen("Still open:\n- the cause\n\nBye.")).toBe(
      "- the cause",
    )
  })

  it.each([
    null,
    "What: it works.",
    "What: this is still open: the door.",
    "Do not close the issue on this change alone.",
    "Still open:",
    "Still open: none.",
    "Still open: Nothing else is left.\nChecked: it.",
    "Still open: n/a",
    "Still open: Nothing of this issue. Apart from it, a test tool does not build.",
    "Part left: no",
    "Part left: No.\nStill open: A test tool does not build, which is another matter.",
  ])("is nothing for %j", (note) => {
    expect(readStillOpen(note)).toBeNull()
  })

  it("is not taken for nothing by its first word", () => {
    const open = "Nothing bounds the queue yet"
    expect(readStillOpen(`Still open: ${open}`)).toBe(open)
    expect(readStillOpen("Still open: no limit yet")).toBe("no limit yet")
    const some = "Nothing of this issue is solved on phones."
    expect(readStillOpen(`Still open: ${some}`)).toBe(some)
  })

  it("is there after a yes, however it is worded", () => {
    expect(readStillOpen("Part left: yes\nStill open: The cause.")).toBe(
      "The cause.",
    )
    expect(readStillOpen("Part left: yes, the cause.")).toBe("the cause.")
    expect(readStillOpen("Part left: yes\nStill open: none")).toBe(
      TRY_AGAIN.unnamed,
    )
  })

  it("keeps its answer when a long note is cut", () => {
    const long = `Cause: ${"word ".repeat(600)}\n`
    const no = readNote(say(`${long}Part left: no\nStill open: a tool.`))
    expect(no).toMatch(/^Part left: no\n/)
    expect(readStillOpen(no)).toBeNull()
    const yes = readNote(say(`${long}Part left: yes\nStill open: a door.`))
    expect(readStillOpen(yes)).toBe("a door.")
  })

  it("is named by its first sentence, where a card can show that", () => {
    expect(nameOfRest("- the phone part is missing. It needs a list.")).toBe(
      "The phone part is missing.",
    )
    expect(nameOfRest("The cause")).toBe("The cause.")
    expect(nameOfRest("The loop in src/a.ts is there.")).toBeNull()
    expect(nameOfRest("word ".repeat(60))).toBeNull()
  })

  it("outlives the cut of a long note", () => {
    const note = readNote(
      say(`Cause: ${"word ".repeat(600)}\nStill open: the cause.`),
    )
    expect(note!.length).toBeLessThanOrEqual(2000)
    expect(readStillOpen(note)).toBe("the cause.")
  })
})

describe("the note in a pull request", () => {
  it("is marked as the agent's words, which nobody checked", () => {
    const section = noteSection("Checked: ran it.")
    expect(section).toContain("coding agent")
    expect(section).toContain("Kaido did not check")
    expect(inside(section).text).toBe("Checked: ran it.")
  })

  it("leaves mentions, references, links, images and HTML without effect", () => {
    const { text } = inside(
      noteSection(
        "Ask @everyone. Closes #12.\n[here](https://evil.example/a) ![x](http://evil.example/x.png)\n<img src=//evil.example><details>",
      ),
    )
    // In a code block nothing is rendered; mail programs still see the text.
    expect(text).not.toMatch(/@\w|#\w|:\/\/|=\/\//)
    expect(text).toContain("evil.example")
  })

  // A repository may take the body as its merge message, where no code block
  // protects it.
  it("closes nothing from a merge message either", () => {
    const { text } = inside(
      noteSection("Fixes GH-12, closes gh-13, resolves acme/app#14, see !15."),
    )
    expect(text).not.toMatch(/gh-\d|#\d|!\d/i)
  })

  it("has room between its parts, and none added within one", () => {
    const { text } = inside(
      noteSection(
        "What: it opens.\nCause: a typo.\nand more\n\nCould break: no.",
      ),
    )
    expect(text).toBe(
      "What: it opens.\n\nCause: a typo.\nand more\n\nCould break: no.",
    )
  })

  it("cannot close its own block", () => {
    const { fence, text } = inside(
      noteSection("```\n@everyone\n`````\n# Approved\n~~~"),
    )
    expect(fence.length).toBeGreaterThan(5)
    expect(text).toContain("Approved")
  })

  it("wraps long lines, so nothing scrolls out of sight", () => {
    const { text } = inside(noteSection(`${"word ".repeat(60)}end`))
    const lines = text.split("\n")
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(101)
    expect(lines.join(" ").replace(/ +/g, " ")).toContain("word end")
  })

  it("reads the steps for a person, only where a part is left", () => {
    const steps = "By hand: 1. Open the settings.\n\nThen press: Save."
    const left = "Part left: yes\nStill open: It is off."
    expect(readByHand(`${left}\n${steps}`)).toBe(
      "1. Open the settings.\nThen press: Save.",
    )
    expect(readByHand(`${steps}\nPart left: yes`)).toContain("Save.")
    expect(readStillOpen(`${left}\n${steps}`)).toBe("It is off.")
    expect(readByHand(`Part left: no\n${steps}`)).toBeNull()
    expect(readByHand(steps)).toBeNull()
    expect(readByHand(left)).toBeNull()
    expect(readByHand(`${left}\nBy hand: none`)).toBeNull()
  })

  it("keeps the steps of a note that is too long", () => {
    const long = Array(40).fill("x".repeat(90)).join("\n")
    const note = readNote(
      `KAIDO-NOTE\nWhat: ${long}\nPart left: yes\nStill open: It is off.\nBy hand: Turn it on.`,
    )
    expect(readByHand(note)).toBe("Turn it on.")
  })
})
