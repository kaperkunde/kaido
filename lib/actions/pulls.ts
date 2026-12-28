"use server"

import * as pulls from "@/lib/core/actions/pulls"
import { callAction } from "@/lib/server/action"

export const listPullRequestsAction = callAction(pulls.listPullRequests)
export const getPullRuleAction = callAction(pulls.getPullRule)
export const updatePullRuleAction = callAction(pulls.updatePullRule)
export const runPullFixerAction = callAction(pulls.runPullFixer)
export const stopPullRunAction = callAction(pulls.stopPullFixer)
export const listPullRunsAction = callAction(pulls.listPullRuns)
export const getPullRunAction = callAction(pulls.getPullRun)
export const mergePullAction = callAction(pulls.mergePull)
export const closePullAction = callAction(pulls.closePullRequest)
export const takeOutOfBatchAction = callAction(pulls.takeOutOfBatch)
export const stopBatchAction = callAction(pulls.stopMergeBatch)
export const cancelPullMergeAction = callAction(pulls.cancelPullMerge)
export const requestPullOpinionAction = callAction(pulls.requestPullOpinion)
export const triagePullRequestsAction = callAction(pulls.triagePullRequests)
export const decidePullRequestsAction = callAction(pulls.decidePullRequests)
