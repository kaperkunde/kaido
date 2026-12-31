/** Of the log files with a report. The browser may read these too. */

export const LOGS_MAX = 5
/** Of one report together, in UTF-8. */
export const LOGS_MAX_BYTES = 1024 * 1024
export const LOG_NAME_MAX = 100
export const LOGS_KEPT_DAYS = 30

export const bytesOf = (text: string) => new TextEncoder().encode(text).length
