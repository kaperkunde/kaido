import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { FixRepoForm, type FixRepo } from "./fix-repo-form"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }))
vi.mock("@/lib/actions/fix", () => ({
  updateFixSetupAction: vi.fn(),
  suggestCheckLimitAction: vi.fn(),
  tryBatchingAction: vi.fn(),
}))
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/submit-button", () => ({
  SubmitButton: () => <button type="submit" />,
}))

const repo: FixRepo = {
  id: "r1",
  enabled: false,
  strategy: "pr",
  baseBranch: "main",
  targetBranch: null,
  overtaken: null,
  rulesChooseDelivery: false,
  redGreen: false,
  onlyReproduced: false,
  requiredChecks: [],
  checkMinutes: 60,
  protectedPaths: [],
  mergeWorkflows: true,
  judgeWorkflows: false,
  workflowPermission: { missing: false, steps: [] },
  environmentId: null,
  providerEnvironments: [],
  instructions: "",
  parallelFixes: 1,
  batching: false,
  batchMax: 4,
  slowChecks: [],
  batchReady: false,
  batchTrial: null,
  batchWorkflow: "",
  companions: [],
  companionsInSession: false,
}

it("is not put back as the page loaded it after a save", () => {
  let form: ReactElement<{ onReset?: (event: unknown) => void }> | undefined
  function Page() {
    form = FixRepoForm({ repo })
    return form
  }
  renderToStaticMarkup(<Page />)
  // What React sends the form once its action is done.
  const reset = new Event("reset", { cancelable: true })
  form?.props.onReset?.(reset)
  expect(reset.defaultPrevented).toBe(true)
})

it("offers main where it has gone beyond a branch still in use", () => {
  const overtaken = { main: "main", branches: ["old"] }
  const shown = (extra: Partial<FixRepo>) =>
    renderToStaticMarkup(
      <FixRepoForm repo={{ ...repo, overtaken, ...extra }} />,
    )
  expect(shown({ baseBranch: "old" })).toContain("Switch to main")
  expect(shown({ strategy: "merge_dev", targetBranch: "old" })).toContain(
    "goes into main",
  )
  expect(shown({})).not.toContain("Switch to main")
})
