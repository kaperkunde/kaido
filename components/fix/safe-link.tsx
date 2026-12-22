/**
 * A link out to the forge or the fixer. What they sent is drawn as a link only
 * when it is https.
 */
export function ExternalLink({
  href,
  children,
  className = "text-primary inline-flex min-h-11 items-center font-medium break-all hover:underline",
}: {
  href: string | null
  children: React.ReactNode
  className?: string
}) {
  if (!href || !href.startsWith("https://")) return null
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  )
}
