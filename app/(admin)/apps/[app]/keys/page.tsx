import { notFound } from "next/navigation"

import { ApiKeys } from "@/components/admin/api-keys"
import { listApiKeys } from "@/lib/core/actions/apps"
import { runQuery } from "@/lib/server/action"

export default async function ApiKeysPage({
  params,
}: {
  params: Promise<{ app: string }>
}) {
  const { app } = await params
  const result = await runQuery(listApiKeys, { app })
  if (!result.ok) notFound()
  return (
    <div className="max-w-3xl">
      <ApiKeys app={app} keys={result.keys} />
    </div>
  )
}
