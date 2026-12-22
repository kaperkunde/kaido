import type { CSSProperties, ReactNode } from "react"

import type { Branding } from "@/lib/core/branding/read"

/** Black or white, whichever reads better on the colour. */
export function readableOn(hex: string): "#ffffff" | "#000000" {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance > 0.179 ? "#000000" : "#ffffff"
}

/** Everything inside draws its primary colour as the install's. */
export function Branded({
  branding,
  className,
  children,
}: {
  branding: Branding
  className?: string
  children: ReactNode
}) {
  const style = {
    "--primary": branding.primaryColor,
    "--primary-foreground": readableOn(branding.primaryColor),
    "--ring": branding.primaryColor,
  } as CSSProperties
  return (
    <div style={style} className={className}>
      {children}
    </div>
  )
}
