import { defineLegalSite, splitTitle } from "@kaperkunde/legal"
import { readLegalDoc, readLegalManifest } from "@kaperkunde/legal/server"

import type { Branding } from "@/lib/core/branding/read"
import { paths } from "@/lib/core/urls"
import { env } from "@/lib/env"
import { publicStrings } from "@/lib/strings/public"

/**
 * The terms and privacy links. By default they are the operator's two URLs.
 * With KAIDO_LEGAL=kaperkunde they are Kaperkunde's own documents, read from
 * @kaperkunde/legal-docs, which is not a dependency and in no image:
 * deploy/legal-docs.sh fetches it at start. It is never imported.
 */

export type LegalDocName = keyof typeof publicStrings.legal

const NAMES = Object.keys(publicStrings.legal) as LegalDocName[]

export const legalSite = defineLegalSite({
  docs: NAMES.map((name) => {
    const [label, title, description] = publicStrings.legal[name]
    return {
      path: `/legal/${name}`,
      sourcePath: `kaido/${name}.md`,
      label,
      title,
      description,
    }
  }),
})

export function isLegalDoc(name: string): name is LegalDocName {
  return (NAMES as string[]).includes(name)
}

export function legalLinks(branding: Branding) {
  return env().KAIDO_LEGAL === "kaperkunde"
    ? { terms: paths.legal("terms"), privacy: paths.legal("privacy") }
    : { terms: branding.termsUrl, privacy: branding.privacyUrl }
}

export type LegalPage = {
  title: string
  body: string
  sourcePath: string
  commit: string
}

/** Null when the built-in pages are off or the documents are not there. */
export async function loadLegalDoc(
  name: string,
  { docsRoot }: { docsRoot?: string } = {},
): Promise<LegalPage | null> {
  if (env().KAIDO_LEGAL !== "kaperkunde" || !isLegalDoc(name)) return null
  const doc = legalSite.doc(`/legal/${name}`)
  try {
    const markdown = await readLegalDoc(doc, { docsRoot })
    let commit = "main"
    try {
      commit = readLegalManifest({ docsRoot }).commit
    } catch {
      // Only links to documents this site does not serve use it.
    }
    return {
      title: doc.title,
      body: splitTitle(markdown).body,
      sourcePath: doc.sourcePath,
      commit,
    }
  } catch {
    return null
  }
}
