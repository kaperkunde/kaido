import type { Db } from "@/lib/db"

/** What may be a logo, and how the stored one is served. */

export const MAX_LOGO_BYTES = 512 * 1024

export type LogoType = "image/png" | "image/webp" | "image/svg+xml"

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** An SVG that could run or load anything is not taken. */
const SVG_ACTIVE =
  /<\s*(script|foreignObject|iframe|embed|object)\b|\son[a-z]+\s*=|javascript:|<!ENTITY/i

/** The type read from the bytes; null for anything else. */
export function logoType(bytes: Uint8Array): LogoType | null {
  if (PNG.every((byte, at) => bytes[at] === byte)) return "image/png"
  const ascii = (from: number, to: number) =>
    String.fromCharCode(...bytes.subarray(from, to))
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp"
  const text = new TextDecoder().decode(bytes)
  const svg = /^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i
  if (svg.test(text) && !SVG_ACTIVE.test(text)) return "image/svg+xml"
  return null
}

export async function logoResponse(
  db: Db,
  { versioned }: { versioned: boolean },
): Promise<Response> {
  const row = await db.installSettings.findUnique({
    where: { id: "install" },
    select: { logo: true, logoType: true },
  })
  if (!row?.logo || !row.logoType) return new Response(null, { status: 404 })
  return new Response(new Uint8Array(row.logo), {
    headers: {
      "Content-Type": row.logoType,
      "Cache-Control": versioned
        ? "public, max-age=31536000, immutable"
        : "public, max-age=60",
      // An SVG opened on its own must not run as a page of ours.
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
