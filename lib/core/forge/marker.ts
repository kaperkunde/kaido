/**
 * Ends everything Kaido writes on a forge, so it does not read it back as a
 * report. Only at the end: a person quoting Kaido writes below the quote.
 */
export const KAIDO_MARKER = "<!-- kaido -->"

export const marked = (body: string) => `${body}\n\n${KAIDO_MARKER}`

export const isKaidos = (body: string) => body.trimEnd().endsWith(KAIDO_MARKER)
