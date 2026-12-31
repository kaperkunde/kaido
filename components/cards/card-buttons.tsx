"use client"

import { Button, buttonVariants } from "@kaperkunde/ui/button"
import { cn } from "@kaperkunde/ui/cn"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@kaperkunde/ui/dialog"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId, useState } from "react"

import type { Act, CardButton, Choice, Confirm } from "@/lib/core/cards/types"
import { BUTTON, CONFIRM } from "@/lib/strings/cards"

import { usePress } from "./act"

const TALL = "h-auto min-h-11 px-4 py-2 text-[15px] font-semibold"

/**
 * Buttons joined to one row, as wide as the card on a phone. They go on in a
 * second row where they do not fit: each brings the line to its left and above
 * it, and the frame hides the outer ones.
 */
export const JOINED =
  "border-border flex w-full flex-wrap overflow-hidden rounded-lg border sm:w-auto"
export const JOIN = cn(
  "h-auto min-h-11 max-w-[calc(100%+1px)] min-w-0 flex-auto shrink gap-2 px-3 py-2 text-[15px] font-semibold whitespace-normal sm:flex-none sm:px-4",
  "border-border -mt-px -ml-px rounded-none border-0 border-t border-l bg-clip-border shadow-none focus-visible:ring-inset",
)

type Asking =
  | { act: Act; confirm: Confirm; label: string }
  | { choose: NonNullable<CardButton["choose"]> }

/** The number a person wrote goes into the decision. */
const withNumber = (act: Act, value: number): Act =>
  act.do === "decide" && act.decision.kind === "duplicate"
    ? { ...act, decision: { ...act.decision, duplicateOf: value } }
    : act

function Group({
  buttons,
  blue,
  pending,
  onPress,
}: {
  buttons: CardButton[]
  /** The first one is what is recommended. */
  blue: boolean
  pending: boolean
  onPress: (button: CardButton) => void
}) {
  if (buttons.length === 0) return null
  return (
    <div role="group" className={JOINED}>
      {buttons.map((button, index) => {
        const variant = blue && index === 0 ? "default" : "outline"
        const key = `${button.kind}-${button.label}`
        return button.act?.do === "open" ? (
          <a
            key={key}
            href={button.act.url}
            // A setting of Kaido's own opens here.
            {...(button.act.url.startsWith("/")
              ? {}
              : { target: "_blank", rel: "noreferrer" })}
            className={cn(buttonVariants({ variant }), JOIN)}
          >
            {button.label}
          </a>
        ) : (
          <Button
            key={key}
            variant={variant}
            className={JOIN}
            disabled={pending}
            onClick={() => onPress(button)}
          >
            {button.label}
          </Button>
        )
      })}
    </div>
  )
}

/** What is sent, all of it: plain text. */
export const Sent = ({
  text,
  className,
}: {
  text: string
  className: string
}) => (
  <pre
    className={cn(
      "bg-muted overflow-auto rounded-md p-3 text-xs wrap-anywhere whitespace-pre-wrap",
      className,
    )}
  >
    {text}
  </pre>
)

/** One of a dialog's choices. A duplicate takes the other issue's number. */
function ChoiceRow({
  choice,
  pending,
  onChoose,
}: {
  choice: Choice
  pending: boolean
  onChoose: (act: Act, choice: Choice) => void
}) {
  const id = useId()
  const [value, setValue] = useState(String(choice.number?.value ?? ""))
  if (!choice.number) {
    return (
      <Button
        variant="outline"
        className={cn(TALL, "justify-start")}
        disabled={pending}
        onClick={() => onChoose(choice.act, choice)}
      >
        {choice.label}
      </Button>
    )
  }
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        onChoose(withNumber(choice.act, Number(value)), choice)
      }}
    >
      <Field
        htmlFor={id}
        label={choice.number.label}
        className="min-w-0 flex-1"
      >
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          required
          className="min-h-11"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      <Button
        type="submit"
        variant="outline"
        className={TALL}
        disabled={pending}
      >
        {choice.label}
      </Button>
    </form>
  )
}

/**
 * The one row of buttons: the answers, then the fixed ones, then `children` at
 * the right. What protects something asks in a dialog after the press.
 */
export function CardButtons({
  answers,
  actions,
  children,
}: {
  answers: CardButton[]
  actions: CardButton[]
  children?: React.ReactNode
}) {
  const [asking, setAsking] = useState<Asking | null>(null)
  const { pending, error, press } = usePress()
  const close = () => setAsking(null)

  const go = (act: Act, label: string, confirm?: Confirm) => {
    if (confirm) setAsking({ act, confirm, label })
    else press(act, close)
  }
  const onPress = (button: CardButton) =>
    button.choose
      ? setAsking({ choose: button.choose })
      : go(button.act, button.label, button.confirm)

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:gap-3">
        <Group buttons={answers} blue pending={pending} onPress={onPress} />
        <Group
          buttons={actions}
          blue={false}
          pending={pending}
          onPress={onPress}
        />
        {children}
      </div>
      {!asking && <FormError error={error} />}
      <Dialog open={asking !== null} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          {asking && "choose" in asking ? (
            <>
              <DialogTitle>{asking.choose.title}</DialogTitle>
              <div className="flex flex-col gap-2">
                {asking.choose.options.map((choice) => (
                  <ChoiceRow
                    key={choice.label}
                    choice={choice}
                    pending={pending}
                    onChoose={(act) => go(act, choice.label, choice.confirm)}
                  />
                ))}
              </div>
            </>
          ) : (
            asking && (
              <>
                <DialogTitle>{CONFIRM.title}</DialogTitle>
                <DialogDescription className="wrap-anywhere whitespace-pre-wrap">
                  {asking.confirm.text}
                </DialogDescription>
                {asking.confirm.whole && (
                  <Sent text={asking.confirm.whole} className="max-h-80" />
                )}
              </>
            )
          )}
          <FormError error={error} />
          <DialogFooter>
            <Button variant="outline" className={TALL} onClick={close}>
              {BUTTON.cancel}
            </Button>
            {asking && "confirm" in asking && (
              <Button
                className={TALL}
                disabled={pending}
                onClick={() => press(asking.act, close)}
              >
                {asking.confirm.yes}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
