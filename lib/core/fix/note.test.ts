import { describe, expect, it } from "vitest"

import { noteSection, readNote } from "./note"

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
})
