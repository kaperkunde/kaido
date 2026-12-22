import "@fontsource-variable/bricolage-grotesque"
import "@fontsource-variable/instrument-sans"
import "@fontsource-variable/jetbrains-mono"
import "./globals.css"

import type { Metadata, Viewport } from "next"

export const metadata: Metadata = {
  title: "Support",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
