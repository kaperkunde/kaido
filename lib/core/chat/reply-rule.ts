/**
 * How a fixer's session answers a person in the chat: by the tool
 * `answer_chat`, or by lines in its last message. The answer is words on a
 * screen. It never changes what the session's end means.
 */

export const REPLY_MARK = "KAIDO-REPLY:"
export const REPLY_MAX = 2000

/** Goes with what a person wrote in the chat. */
export const REPLY_RULE = [
  "The team wrote this in Kaido's chat and reads your answer there. Answer in a few plain sentences: with the tool answer_chat of Kaido's MCP server if you have it, with a new code as its key, as your task says. Without it, put at the very end of your last message, after everything else:",
  `${REPLY_MARK} <your answer>`,
  "Then go on with your work, or end as your task says. If you still need an answer to your own question, ask it again in that way.",
].join("\n")
