/** The words for the history of the rules and instructions. */

type Of = {
  kind: "triage" | "fixer" | "pulls"
  app: { name: string } | null
  repository: string | null
}

export const HISTORY = {
  title: "Changes",
  none: "None yet. Each change from now on is kept here, with the text from before.",
  /** Whose text it is. */
  of: ({ kind, app, repository }: Of) =>
    repository
      ? `Instructions for ${repository}`
      : kind === "fixer"
        ? "General instructions"
        : kind === "pulls"
          ? app
            ? `Pull request rule, added for ${app.name}`
            : "Pull request rule"
          : app
            ? `App rules · ${app.name}`
            : "Organization rules",
  by: (change: { by: string; viaMcp: boolean; client: string | null }) =>
    change.viaMcp
      ? `${change.by}, through ${change.client ?? "an agent"}`
      : change.by,
  undid: "put an older text back",
  before: "Before",
  after: "After",
  empty: "Nothing",
  standard: "The standard rule",
  undo: "Undo",
  /** For a change that others followed. */
  putBack: "Put back the text from before this",
  older: "Show older",
}
