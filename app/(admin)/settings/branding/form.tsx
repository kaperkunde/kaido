"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState, useState, useTransition } from "react"

import { BrandHeader } from "@/components/shared/brand-header"
import { Branded } from "@/components/shared/branded"
import { PoweredBy } from "@/components/shared/powered-by"
import {
  dropLogo,
  restoreBranding,
  saveBranding,
  sendLogo,
} from "@/lib/actions/branding"
import { visibleOnWhite, MIN_CONTRAST } from "@/lib/core/branding/contrast"
import type { BrandingView } from "@/lib/core/branding/settings"
import { brandingStrings as t } from "@/lib/strings/branding"

const MAX_BYTES = 512 * 1024

const base64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

export function BrandingForm({ branding }: { branding: BrandingView }) {
  const [state, save] = useActionState(saveBranding, IDLE)
  const [name, setName] = useState(branding.name)
  const [color, setColor] = useState(branding.primaryColor)
  const [footerLabel, setFooterLabel] = useState(branding.footerLabel ?? "")
  const [footerUrl, setFooterUrl] = useState(branding.footerUrl ?? "")
  const [logoError, setLogoError] = useState<string | null>(null)
  const [busy, start] = useTransition()

  const failed = state.status === "error" ? state : null
  const errorFor = (field: string) =>
    failed?.field === field ? failed.error : undefined
  const validColor = /^#[0-9a-f]{6}$/i.test(color)
  const preview = {
    ...branding,
    name: name.trim() || "Support",
    primaryColor: validColor ? color : branding.primaryColor,
    footerLabel: footerLabel || null,
    footerUrl: footerUrl
      ? /^https?:/i.test(footerUrl)
        ? footerUrl
        : `https://${footerUrl}`
      : null,
  }

  const act = (work: () => Promise<{ status: string; error?: string }>) =>
    start(async () => {
      const result = await work()
      setLogoError(result.status === "error" ? (result.error ?? null) : null)
    })

  const upload = (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_BYTES) return setLogoError(t.tooLarge)
    act(async () => sendLogo({ data: await base64(file) }))
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-2">
            <h2>{t.logo}</h2>
            <p className="text-muted-foreground text-xs">{t.logoHint}</p>
            <div className="flex flex-wrap items-center gap-3">
              {branding.logoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={branding.logoUrl}
                  alt=""
                  className="size-11 object-contain"
                />
              )}
              <label className="border-input focus-within:ring-ring inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-4 focus-within:ring-2">
                {busy ? t.uploading : t.uploadLogo}
                <input
                  type="file"
                  accept="image/png,image/webp,image/svg+xml"
                  className="sr-only"
                  disabled={busy}
                  onChange={(event) => {
                    upload(event.target.files?.[0])
                    event.target.value = ""
                  }}
                />
              </label>
              {branding.logoUrl && (
                <Button
                  variant="destructive-soft"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => act(() => dropLogo({}))}
                >
                  {t.removeLogo}
                </Button>
              )}
            </div>
            <FormError error={logoError} />
          </CardContent>
        </Card>
        <Card>
          <CardContent>
            <form action={save} className="flex flex-col gap-3">
              <Field label={t.name} htmlFor="name" hint={t.nameHint}>
                <Input
                  id="name"
                  name="name"
                  maxLength={60}
                  className="min-h-11"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field
                label={t.color}
                htmlFor="primaryColor"
                hint={t.colorHint}
                error={
                  errorFor("primaryColor") ??
                  (validColor && !visibleOnWhite(color)
                    ? t.lowContrast(MIN_CONTRAST)
                    : undefined)
                }
              >
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label={t.color}
                    className="size-11 shrink-0"
                    value={validColor ? color : branding.primaryColor}
                    onChange={(event) => setColor(event.target.value)}
                  />
                  <Input
                    id="primaryColor"
                    name="primaryColor"
                    maxLength={7}
                    className="min-h-11 font-mono"
                    value={color}
                    onChange={(event) => setColor(event.target.value)}
                  />
                </div>
              </Field>
              <Field label={t.footerLabel} htmlFor="footerLabel">
                <Input
                  id="footerLabel"
                  name="footerLabel"
                  maxLength={40}
                  className="min-h-11"
                  value={footerLabel}
                  onChange={(event) => setFooterLabel(event.target.value)}
                />
              </Field>
              <Field
                label={t.footerUrl}
                htmlFor="footerUrl"
                hint={t.footerHint}
                error={errorFor("footerUrl")}
              >
                <Input
                  id="footerUrl"
                  name="footerUrl"
                  inputMode="url"
                  placeholder={t.urlExample}
                  className="min-h-11"
                  value={footerUrl}
                  onChange={(event) => setFooterUrl(event.target.value)}
                />
              </Field>
              {branding.legal === "links" ? (
                <>
                  <Field
                    label={t.termsUrl}
                    htmlFor="termsUrl"
                    error={errorFor("termsUrl")}
                  >
                    <Input
                      id="termsUrl"
                      name="termsUrl"
                      inputMode="url"
                      placeholder={t.urlExample}
                      className="min-h-11"
                      defaultValue={
                        failed?.values?.termsUrl ?? branding.termsUrl ?? ""
                      }
                    />
                  </Field>
                  <Field
                    label={t.privacyUrl}
                    htmlFor="privacyUrl"
                    hint={t.legalHint}
                    error={errorFor("privacyUrl")}
                  >
                    <Input
                      id="privacyUrl"
                      name="privacyUrl"
                      inputMode="url"
                      placeholder={t.urlExample}
                      className="min-h-11"
                      defaultValue={
                        failed?.values?.privacyUrl ?? branding.privacyUrl ?? ""
                      }
                    />
                  </Field>
                </>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t.legalBuiltIn}
                </p>
              )}
              <FormError
                error={failed && !failed.field ? failed.error : null}
              />
              <FormNote message={state.status === "ok" ? t.saved : null} />
              <div className="flex flex-wrap gap-2">
                <SubmitButton className="min-h-11">{t.save}</SubmitButton>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(t.resetConfirm)) {
                      act(() => restoreBranding({}))
                    }
                  }}
                >
                  {t.reset}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
      <section aria-label={t.preview} className="flex flex-col gap-2">
        <h2>{t.preview}</h2>
        <p className="text-muted-foreground text-xs">{t.previewTitle}</p>
        {/* A picture of the page: nothing in it can be pressed. */}
        <div inert>
          <Branded
            branding={preview}
            className="bg-background border-border rounded-card flex flex-col gap-3 border p-4"
          >
            <BrandHeader branding={preview} />
            <p className="text-center font-semibold">{t.previewSignIn}</p>
            <div className="border-input bg-card text-muted-foreground rounded-lg border p-2">
              {t.previewEmail}
            </div>
            <div className="bg-primary text-primary-foreground rounded-lg p-2 text-center font-semibold">
              {t.previewSignIn}
            </div>
            <PoweredBy branding={preview} />
          </Branded>
        </div>
      </section>
    </div>
  )
}
