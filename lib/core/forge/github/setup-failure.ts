/**
 * Whether a failed job proves that its machine is to blame: GitHub's own first
 * step failed, nothing of the workflow ran, and each error it noted is of a kind
 * that passes by itself. An action that does not exist fails in the same step,
 * so the step alone proves nothing. Nor does an error that is not known here.
 */

/** GitHub's own steps around those of the workflow. */
const SETUP = "Set up job"
const END = "Complete job"

const PASSES = [
  /no space left on device|not enough space on the disk/i,
  /connection (?:was )?(?:reset|refused|timed out)|\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)\b/i,
  /temporary failure in name resolution|could not resolve host/i,
  /the SSL connection could not be established/i,
  /\b(?:bad gateway|service unavailable|gateway time-?out|too many requests)\b/i,
]

export function failedInSetup(
  steps: { name: string; conclusion: string | null }[],
  errors: string[],
): boolean {
  const setup = steps.filter((step) => step.name === SETUP)
  return (
    setup.length === 1 &&
    setup[0]!.conclusion === "FAILURE" &&
    steps.every(
      ({ name, conclusion }) =>
        name === SETUP ||
        name === END ||
        conclusion === null ||
        conclusion === "SKIPPED",
    ) &&
    errors.length > 0 &&
    errors.every((error) => PASSES.some((kind) => kind.test(error)))
  )
}
