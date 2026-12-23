import Link from "next/link"

import { paths } from "@/lib/core/urls"
import { QUEUE } from "@/lib/strings/review"

/** Why there is no Fix here, and where to switch it on. */
export function FixingOff({ app, name }: { app: string; name: string }) {
  return (
    <p className="text-sm">
      {QUEUE.fixingOff(name)}{" "}
      <Link
        href={paths.app(app, "fix")}
        className="text-primary inline-flex min-h-11 items-center font-medium hover:underline md:min-h-0"
      >
        {QUEUE.fixSetup}
      </Link>
    </p>
  )
}
