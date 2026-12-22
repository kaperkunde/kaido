import { timeAgo } from "@kaperkunde/next-kit"

/** "2 min ago", with the exact time on hover. */
export function RelativeTime({ date }: { date: Date | string }) {
  const value = new Date(date)
  return (
    <time
      dateTime={value.toISOString()}
      title={value.toUTCString()}
      suppressHydrationWarning
    >
      {timeAgo(value)}
    </time>
  )
}
