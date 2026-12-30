import { redact } from "@kaperkunde/security"

/**
 * Takes out what looks like a secret or an address, from text people wrote.
 *
 * Its time grows with the length of the text alone, also for one long word:
 * a pattern that can begin at many places in a word takes all of the word when
 * it does not fit, so that it is not tried again from the next character. What
 * makes it a secret is then a group of its own.
 */
export function scrub(text: string, { keepEmails = false } = {}): string {
  const clean = redact(text)
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /\b(gh[pousr]_|github_pat_|kd_live_|kd_outage_|kd_ask_|kd_code_|kd_tools_|whsec_|xox[abprs]-|sk_|AKIA)[A-Za-z0-9_-]{8,}/g,
      "[redacted]",
    )
    // PCP's: long and random. Names that begin so are words in small letters.
    .replace(
      /\bpcp_((?=(?:[a-z_-]*[A-Z0-9]){4})[A-Za-z0-9_-]{16,})?[A-Za-z0-9_-]*/g,
      (word, secret?: string) => (secret ? "[redacted]" : word),
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)?/g,
      (word, secret?: string) => (secret ? "[redacted]" : word),
    )
    .replace(
      /\b((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s"',;]+/gi,
      "$1[redacted]",
    )
    .replace(
      /([a-z][a-z0-9+.-]*)(:\/\/[^\s/@:]+:[^\s/@]+@)?/gi,
      (word, scheme: string, login?: string) =>
        login ? `${scheme}://[redacted]@` : word,
    )
  return keepEmails
    ? clean
    : clean.replace(
        /[\w.+-]+(@[\w-]+(?:\.[\w-]+)+)?/g,
        (word, domain?: string) => (domain ? "[email]" : word),
      )
}
