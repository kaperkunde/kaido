import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import IssuePage from "@/app/(admin)/issues/[number]/page"
import { commentToFixerAction } from "@/lib/actions/review"
import { COMMENTS } from "@/lib/strings/fix"

import { DEFAULT_MODE, MODES } from "./composer"

const at = "2026-01-01T00:00:00.000Z"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh() {} }),
  notFound: () => {
    throw new Error("not found")
  },
}))
// The package imports "next/link" without its extension, which Node refuses.
vi.mock("@kaperkunde/ui/button", () => ({
  Button: (props: React.ComponentProps<"button">) => <button {...props} />,
}))
vi.mock("@/components/shared/page-header", () => ({ PageHeader: nothing }))
vi.mock("@/lib/actions/review", () => ({
  commentToFixerAction: vi.fn(),
  addNoteAction: vi.fn(),
  replyToWatchersAction: vi.fn(),
  approveReviewAction: vi.fn(),
  setVerdictAction: vi.fn(),
}))
vi.mock("@/components/pulls/linked-pulls", () => ({ LinkedPulls: nothing }))
vi.mock("@/lib/core/actions/review", () => ({ getIssue: {} }))
vi.mock("@/lib/core/actions/fix", () => ({ getFixSetup: {} }))
vi.mock("@/lib/server/action", () => ({
  runQuery: async () => ({
    ok: true,
    issue: {
      id: "i",
      number: 7,
      title: "Dark mode",
      appName: "Study",
      status: "waiting_review",
      createdAt: at,
      reports: 0,
      watchers: 0,
      confidentialLeft: [],
    },
    awaiting: { reasoning: "Because.", at, recommended: null, byRules: true },
    fixRepos: [],
    repos: [],
    watchers: { total: 0, webhook: 0, email: 0, forge: 0, none: 0 },
    appChoice: null,
    reports: [],
    activity: [],
  }),
}))
// Everything around the box that needs a server.
const { nothing } = vi.hoisted(() => ({ nothing: () => null }))
vi.mock("@/components/review/decision-card", () => ({
  DecisionCard: () => <div data-decision="" />,
}))
vi.mock("@/components/review/run-button", () => ({ RunButton: nothing }))
vi.mock("@/components/review/triage-form", () => ({ TriageForm: nothing }))
vi.mock("@/components/forge/forge-issue-link", () => ({
  ForgeIssueLink: nothing,
}))
vi.mock("@/components/fix/findings", () => ({
  Findings: nothing,
  RefileFixerIssue: nothing,
}))
vi.mock("@/components/fix/fixer-pause", () => ({ FixerPause: nothing }))
vi.mock("@/components/fix/issue-fix-runs", () => ({ IssueFixRuns: nothing }))
vi.mock("@/components/fix/permissions-asked", () => ({
  PermissionsAsked: nothing,
}))
vi.mock("@/components/pcp/tools-asked", () => ({ ToolsAsked: nothing }))
vi.mock("@/components/fix/reproduction", () => ({ Reproduction: nothing }))
vi.mock("@/components/fix/waiting-fix", () => ({ WaitingFix: nothing }))
vi.mock("@/components/issues/header-actions", () => ({
  CloseOrReopen: nothing,
}))
vi.mock("@/components/issues/more-menu", () => ({ MoreMenu: nothing }))
vi.mock("@/components/issues/detail-sections", () => ({
  DetailSections: ({ activity }: { activity: React.ReactNode }) => (
    <div data-tabs="">{activity}</div>
  ),
}))

describe("the comment box", () => {
  it("is under the decision and outside the tabs", async () => {
    const html = renderToStaticMarkup(
      await IssuePage({ params: Promise.resolve({ number: "7" }) }),
    )
    const [above, tabs] = html.split("data-tabs")
    expect(above).toContain(`aria-label="${COMMENTS.write}"`)
    expect(above!.indexOf("<textarea")).toBeGreaterThan(
      above!.indexOf("data-decision"),
    )
    expect(above).toContain(COMMENTS.waiting)
    expect(tabs).not.toContain("<textarea")
  })

  it("sends a comment unless something else is chosen", () => {
    expect(MODES[DEFAULT_MODE].send).toBe(commentToFixerAction)
  })
})
