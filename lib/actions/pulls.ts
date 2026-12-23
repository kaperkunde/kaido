"use server"

import * as pulls from "@/lib/core/actions/pulls"
import { callAction } from "@/lib/server/action"

export const listPullRequestsAction = callAction(pulls.listPullRequests)
