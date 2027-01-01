import { listRuleChanges } from "@/lib/core/actions/rules"
import { runQuery } from "@/lib/server/action"

import { RuleHistoryList, type HistoryOf } from "./rule-history"

/** The history of some texts, read on the server. */
export async function RuleHistory(of: HistoryOf) {
  const first = await runQuery(listRuleChanges, of)
  if (!first.ok) return <p role="alert">{first.message}</p>
  // A new change starts the list again: what was read beyond it has moved.
  return (
    <RuleHistoryList key={first.changes[0]?.id ?? ""} first={first} of={of} />
  )
}
