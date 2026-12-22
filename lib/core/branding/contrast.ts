/** WCAG contrast. Pure, so the settings form can use it in the browser. */

export function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

export function contrastWithWhite(hex: string): number {
  return 1.05 / (luminance(hex) + 0.05)
}

/** The colour draws buttons and the logo tile on white cards: WCAG 1.4.11. */
export const MIN_CONTRAST = 3

export function visibleOnWhite(hex: string): boolean {
  return contrastWithWhite(hex) >= MIN_CONTRAST
}
