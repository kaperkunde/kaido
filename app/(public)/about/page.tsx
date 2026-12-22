import { Card, CardContent } from "@kaperkunde/ui/card"
import type { Metadata } from "next"

import { publicStrings as t } from "@/lib/strings/public"

export const metadata: Metadata = { title: t.aboutTitle }

const REPOSITORY = "https://github.com/kaperkunde/kaido"

export default function AboutPage() {
  const link = (href: string, label: string) => (
    <a href={href} className="inline-flex min-h-11 items-center underline">
      {label}
    </a>
  )
  return (
    <>
      <div className="flex flex-col items-center gap-2 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/kaido/logo-96.png" alt="" width={96} height={96} />
        <h1>{t.aboutTitle}</h1>
        <p className="font-semibold">{t.aboutTagline}</p>
        <p className="text-muted-foreground">{t.aboutIntro}</p>
      </div>
      <ol className="flex flex-col gap-2">
        {t.aboutSteps.map(([title, text], at) => (
          <li key={title}>
            <Card>
              <CardContent className="flex flex-row gap-3">
                <span className="text-primary font-bold">{at + 1}</span>
                <span>
                  <span className="block font-semibold">{title}</span>
                  <span className="text-muted-foreground">{text}</span>
                </span>
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
      <p className="flex justify-center gap-6">
        {link(REPOSITORY, t.source)}
        {link(`${REPOSITORY}#readme`, t.docs)}
      </p>
    </>
  )
}
