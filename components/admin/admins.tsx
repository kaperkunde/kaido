"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import { CardList } from "@/components/shared/card-list"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  inviteAdminAction,
  removeAdminAction,
  revokeAdminInviteAction,
} from "@/lib/actions/orgs"
import { adminStrings, common } from "@/lib/strings/admin"

import { ConfirmButton } from "./confirm-button"
import { useAction } from "./use-action"

export function Admins({
  me,
  admins,
  invites,
}: {
  me: string
  admins: { id: string; name: string; email: string; createdAt: string }[]
  invites: { id: string; email: string; expired: boolean }[]
}) {
  const invite = useAction(inviteAdminAction)
  const remove = useAction(removeAdminAction)
  const revoke = useAction(revokeAdminInviteAction)
  return (
    <>
      <CardList
        rows={admins}
        rowKey={(admin) => admin.id}
        columns={[
          {
            header: adminStrings.columns.admin,
            cell: (admin) => (
              <>
                {admin.name}{" "}
                {admin.id === me && <Pill>{adminStrings.you}</Pill>}
              </>
            ),
          },
          {
            header: adminStrings.columns.email,
            cell: (admin) => <span className="break-all">{admin.email}</span>,
          },
          {
            header: adminStrings.since,
            cell: (admin) => <RelativeTime date={admin.createdAt} />,
          },
          {
            header: "",
            cell: (admin) =>
              admins.length > 1 && (
                <ConfirmButton
                  label={adminStrings.remove}
                  disabled={remove.pending}
                  onConfirm={() => remove.run({ id: admin.id })}
                />
              ),
          },
        ]}
      />
      <FormError error={remove.error?.error} />
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault()
          const form = event.currentTarget
          invite.run(
            { email: String(new FormData(form).get("email") ?? "") },
            () => form.reset(),
          )
        }}
      >
        <Field
          label={adminStrings.inviteTitle}
          htmlFor="email"
          className="flex-1"
        >
          <Input
            id="email"
            name="email"
            type="email"
            required
            placeholder={common.email}
            className="h-11"
          />
        </Field>
        <Button type="submit" size="lg" disabled={invite.pending}>
          {invite.pending ? adminStrings.inviting : adminStrings.invite}
        </Button>
      </form>
      <FormError error={invite.error?.error} />
      <FormNote
        message={invite.state.status === "ok" ? adminStrings.invited : null}
      />
      {invites.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2>{adminStrings.pending}</h2>
          <CardList
            rows={invites}
            rowKey={(row) => row.id}
            columns={[
              {
                header: common.email,
                cell: (row) => (
                  <>
                    <span className="break-all">{row.email}</span>{" "}
                    {row.expired && (
                      <Pill tone="warning">{adminStrings.expired}</Pill>
                    )}
                  </>
                ),
              },
              {
                header: "",
                cell: (row) => (
                  <ConfirmButton
                    label={common.revoke}
                    disabled={revoke.pending}
                    onConfirm={() => revoke.run({ id: row.id })}
                  />
                ),
              },
            ]}
          />
          <FormError error={revoke.error?.error} />
        </section>
      )}
    </>
  )
}
