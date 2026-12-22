import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { visibleOnWhite } from "@/lib/core/branding/contrast"
import { logoResponse, logoType } from "@/lib/core/branding/logo"
import {
  removeLogo,
  resetBranding,
  updateBranding,
  uploadLogo,
} from "@/lib/core/branding/settings"
import { mailTheme } from "@/lib/core/mail/theme"
import { createTestDb, type TestDb } from "@/test/db"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
const base64 = (value: string | Buffer) => Buffer.from(value).toString("base64")

describe("branding", () => {
  it("keeps what is left out and normalizes addresses", async () => {
    await updateBranding(test.db, { name: "  Acme Support " })
    const result = await updateBranding(test.db, {
      primaryColor: "#1F6F6A",
      footerUrl: "example.org/privacy",
    })
    expect(result).toMatchObject({
      ok: true,
      name: "Acme Support",
      primaryColor: "#1f6f6a",
      footerUrl: "https://example.org/privacy",
    })
  })

  it.each([
    [{ primaryColor: "teal" }, "primaryColor"],
    [{ primaryColor: "#ffee88" }, "primaryColor"],
    [{ footerUrl: "javascript:alert(1)" }, "footerUrl"],
    [{ termsUrl: "ftp://example.org" }, "termsUrl"],
    [{ privacyUrl: "nonsense" }, "privacyUrl"],
  ])("refuses %o", async (change, field) => {
    expect(await updateBranding(test.db, change)).toMatchObject({
      ok: false,
      field,
    })
  })

  it("takes PNG, WebP and plain SVG only", () => {
    const type = (text: string) => logoType(Buffer.from(text))
    expect(logoType(PNG)).toBe("image/png")
    expect(type("RIFF0000WEBPVP8 ")).toBe("image/webp")
    expect(type('<?xml version="1.0"?><svg xmlns="x"></svg>')).toBe(
      "image/svg+xml",
    )
    expect(type("<svg><script>x()</script></svg>")).toBeNull()
    expect(type('<svg onload="x()"></svg>')).toBeNull()
    expect(type("GIF89a")).toBeNull()
    expect(type("<html><svg></svg></html>")).toBeNull()
  })

  it("stores, serves and removes a logo", async () => {
    expect(await uploadLogo(test.db, base64("GIF89a"))).toMatchObject({
      ok: false,
    })
    expect(
      await uploadLogo(test.db, base64(Buffer.alloc(600_000, 1))),
    ).toMatchObject({ ok: false })
    const saved = await uploadLogo(test.db, base64(PNG))
    expect(saved).toMatchObject({ ok: true })

    const served = await logoResponse(test.db, { versioned: true })
    expect(served.headers.get("content-type")).toBe("image/png")
    expect(served.headers.get("content-security-policy")).toContain("sandbox")
    expect(Buffer.from(await served.arrayBuffer())).toEqual(PNG)

    await removeLogo(test.db)
    expect((await logoResponse(test.db, { versioned: false })).status).toBe(404)
  })

  it("resets the look but keeps the legal links", async () => {
    await updateBranding(test.db, { termsUrl: "https://example.org/terms" })
    expect(await resetBranding(test.db)).toMatchObject({
      name: "Support",
      footerUrl: null,
      termsUrl: "https://example.org/terms",
    })
  })

  it("builds a mail theme, without an SVG logo", () => {
    const branding = {
      name: "Acme",
      logoUrl: "/branding/logo?v=1",
      primaryColor: "#2a56c6",
      footerLabel: null,
      footerUrl: null,
      termsUrl: null,
      privacyUrl: null,
    }
    expect(
      mailTheme(branding, "https://x.example", "image/png").logo?.url,
    ).toBe("https://x.example/branding/logo?v=1")
    expect(
      mailTheme(branding, "https://x.example", "image/svg+xml").logo,
    ).toBeUndefined()
    expect(visibleOnWhite("#ffffff")).toBe(false)
  })
})
