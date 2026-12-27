import { FormError } from "@kaperkunde/ui/form-status"

import { Admins } from "@/components/admin/admins"
import { PasswordForm } from "@/components/admin/password-form"
import { PageHeader } from "@/components/shared/page-header"
import { listAdmins } from "@/lib/core/actions/orgs"
import { hasPassword } from "@/lib/core/auth"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { requireAdmin } from "@/lib/server/session"
import { adminStrings } from "@/lib/strings/admin"

export default async function AdminsPage() {
  const me = await requireAdmin()
  const result = await runQuery(listAdmins, {})
  return (
    <>
      <PageHeader title={adminStrings.title} description={adminStrings.lead} />
      {result.ok ? (
        <Admins me={me.id} admins={result.admins} invites={result.invites} />
      ) : (
        <FormError error={result.message} />
      )}
      <PasswordForm
        email={me.email}
        hasPassword={await hasPassword(getDb(), me.id)}
      />
    </>
  )
}
