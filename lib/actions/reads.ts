"use server"

import {
  describeRepository,
  listReadRepositories,
  removeReadRepository,
  setReadRepository,
} from "@/lib/core/actions/reads"
import { callAction } from "@/lib/server/action"

export const describeRepositoryAction = callAction(describeRepository)
export const listReadRepositoriesAction = callAction(listReadRepositories)
export const setReadRepositoryAction = callAction(setReadRepository)
export const removeReadRepositoryAction = callAction(removeReadRepository)
