import { publicStrings as t } from "@/lib/strings/public"

/** Nothing when the install names neither document. */
export function TermsSentence({
  terms,
  privacy,
}: {
  terms: string | null
  privacy: string | null
}) {
  if (!terms && !privacy) return null
  const link = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noreferrer" className="underline">
      {label}
    </a>
  )
  return (
    <p className="text-muted-foreground text-center text-xs">
      {t.termsBefore} {terms && link(terms, t.terms)}
      {terms && privacy && " and "}
      {privacy && link(privacy, t.privacy)}.
    </p>
  )
}
