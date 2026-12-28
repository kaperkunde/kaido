import { redact } from "@kaperkunde/security"

/** Takes out what looks like a secret or an address, from text people wrote. */
export function scrub(text: string, { keepEmails = false } = {}): string {
  const clean = redact(text)
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /\b(gh[pousr]_|github_pat_|kd_live_|kd_outage_|kd_ask_|kd_tools_|whsec_|xox[abprs]-|sk_|AKIA)[A-Za-z0-9_-]{8,}/g,
      "[redacted]",
    )
    // PCP's: long and random. Names that begin so are words in small letters.
    .replace(
      /\bpcp_(?=(?:[a-z_-]*[A-Z0-9]){4})[A-Za-z0-9_-]{16,}/g,
      "[redacted]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      "[redacted]",
    )
    .replace(
      /\b((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s"',;]+/gi,
      "$1[redacted]",
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redacted]@")
  return keepEmails
    ? clean
    : clean.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
}
