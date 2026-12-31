/** The log files that came with a report. */

export function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return kb < 1000 ? `${Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`
}

export const LOGS = {
  none: "That log file is not here. It may have been deleted since.",
  download: "Download",
  kept: (days: number) =>
    `Only your team sees these. Deleted after ${days} days.`,
} as const
