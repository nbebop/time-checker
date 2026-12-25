// Money is integer cents and hours are integer hundredths, so stored values are exact.
export const MAX_HOURS = 744_00 // a 31-day month
export const MAX_RATE = 100_000_00

export type Entry = { hours: number; rateCents: number; checked: boolean }
export type JobInput = { code: string; name: string; description: string; rateCents: number }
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

export function amountCents(hours: number, rateCents: number): number {
  return Math.round((hours * rateCents) / 100)
}
