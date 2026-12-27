import { confidentialCopy } from "@/lib/strings/trust"

/** What was outside already when the issue was made confidential. */
export function ConfidentialLeft({
  left,
}: {
  left: { text: string; url: string | null }[]
}) {
  if (left.length === 0) return null
  return (
    <section className="border-warning bg-card rounded-card flex flex-col gap-2 border p-4">
      <h2>{confidentialCopy.leftTitle}</h2>
      <p>{confidentialCopy.leftHint}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {left.map(({ text, url }) => (
          <li key={text} className="wrap-anywhere">
            {/* The address came from a forge: only ever link to a web page. */}
            {url && /^https?:\/\//i.test(url) ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex min-h-11 items-center underline md:min-h-0"
              >
                {text}
              </a>
            ) : (
              text
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
