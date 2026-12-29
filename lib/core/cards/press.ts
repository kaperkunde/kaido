import type { Act, CardView, Confirm } from "./types"

export type Pressable = {
  id: string
  label: string
  act: Act
  confirm?: Confirm
}

/** Every button of a card, those in a small dialog too. */
export function pressables({ answers, actions }: CardView): Pressable[] {
  const all = [...answers, ...actions].flatMap((button) =>
    button.choose
      ? button.choose.options.map(({ label, act, confirm }) => ({
          label: `${button.label}: ${label}`,
          act,
          confirm,
        }))
      : [{ label: button.label, act: button.act, confirm: button.confirm }],
  )
  return all.map((one, index) => ({ id: `b${index + 1}`, ...one }))
}
