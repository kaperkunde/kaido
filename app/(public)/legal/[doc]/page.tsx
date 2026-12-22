import { LegalMarkdown } from "@kaperkunde/legal/react"
import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"

import { legalSite, loadLegalDoc } from "@/lib/core/portal/legal"

type Props = { params: Promise<{ doc: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await loadLegalDoc((await params).doc)
  return page ? { title: page.title } : {}
}

export default async function LegalPage({ params }: Props) {
  const page = await loadLegalDoc((await params).doc)
  if (!page) notFound()
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h1>{page.title}</h1>
        <LegalMarkdown
          markdown={page.body}
          sourcePath={page.sourcePath}
          commit={page.commit}
          site={legalSite}
          Link={Link}
          className="flex flex-col gap-3 break-words [&_a]:underline [&_h2]:mt-3 [&_h3]:font-semibold [&_hr]:border-border [&_ol]:list-decimal [&_ol]:pl-5 [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:p-2 [&_th]:text-left [&_ul]:list-disc [&_ul]:pl-5"
          tableClassName="overflow-x-auto"
        />
      </CardContent>
    </Card>
  )
}
