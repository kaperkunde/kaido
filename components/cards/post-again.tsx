"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { postCommentAgainAction } from "@/lib/actions/chat"
import { COMMENT_BOX } from "@/lib/strings/cards"
import { COMMENT_SAID } from "@/lib/strings/chat"

/** For a comment that the forge did not take. */
export function PostAgain({ id, forge }: { id: string; forge: string }) {
  const router = useRouter()
  const [said, setSaid] = useState<string | null>(null)
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        className={`${TARGET} self-start`}
        disabled={pending}
        onClick={() =>
          run(
            () => postCommentAgainAction({ id }),
            ({ posted }) => {
              if (posted === "failed") setSaid(COMMENT_BOX.failed(forge))
              router.refresh()
            },
          )
        }
      >
        {pending ? COMMENT_SAID.postingAgain : COMMENT_SAID.postAgain}
      </Button>
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
      <FormError error={error} />
    </div>
  )
}
