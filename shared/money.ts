// Money is integer cents and hours are integer hundredths, so stored values are exact.
export const MAX_HOURS = 744_00 // a 31-day month
export const MAX_RATE = 100_000_00
export const MAX_SESSIONS = 10_000_00

/** Hours are always set. Sessions and their length (in hours) are set together, when hours were derived from them. */
export type Entry = {
  hours: number
  sessions: number | null
  sessionLength: number | null
  rateCents: number
  checked: boolean
}
export type MonthInput = { rateCents: number } & ({ hours: number } | { sessions: number; sessionLength: number })
export type JobInput = {
  code: string
  name: string
  description: string
  rateCents: number
  sessionLength: number | null
}
export type Job = JobInput & {
  id: number
  archived: boolean
  hasHistory: boolean
  entry: Entry | null
}

/** Parses "42.5" or "42,5" into hundredths. Returns null for anything else. */
export function parseHundredths(text: string): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}

export function sessionHours(sessions: number, sessionLength: number): number {
  return Math.round((sessions * sessionLength) / 100)
}

export function amountCents(hours: number, rateCents: number): number {
  return Math.round((hours * rateCents) / 100)
}
