import { RelativeTime } from "@/components/shared/relative-time"
import { messagesOf } from "@/lib/core/chat/messages"
import { aboutOf, type Target } from "@/lib/core/chat/talk"
import { getDb } from "@/lib/db"
import { CHAT } from "@/lib/strings/chat"

/**
 * The conversation on the page of an issue or a pull request: the chat, and
 * the comments from the forge. The page has checked whose it is. Anybody may
 * have written in it: plain text only.
 */
export async function Talk({
  orgId,
  target,
}: {
  orgId: string
  target: Target
}) {
  const db = getDb()
  const found = await aboutOf(db, orgId, target)
  const messages = found.ok ? await messagesOf(db, found.about) : []
  if (messages.length === 0) return null
  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-3 border p-4">
      <h2>{CHAT.conversation}</h2>
      <ol className="flex flex-col gap-3">
        {messages.map(({ id, from, authorName, body, comment, createdAt }) => (
          <li key={id} className="flex flex-col gap-0.5">
            <p className="text-muted-foreground text-xs">
              <bdi className="text-foreground font-semibold">
                {(from === "person" || from === "forge" ? authorName : null) ??
                  CHAT.writers[from]}
              </bdi>
              {from === "forge"
                ? ` · ${CHAT.fromForge}`
                : comment && ` · ${CHAT.comment}`}{" "}
              · <RelativeTime date={createdAt} />
            </p>
            <p className="wrap-anywhere whitespace-pre-wrap">{body}</p>
          </li>
        ))}
      </ol>
    </section>
  )
}
