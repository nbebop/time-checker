const euro = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'EUR' })
export const usesComma = new Intl.NumberFormat().format(1.5).includes(',')
const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })

export const formatMoney = (cents: number) => euro.format(cents / 100)

/** Formats hundredths for an input field, such as 4250 as "42.5". */
export function formatInput(hundredths: number): string {
  const text = String(hundredths / 100)
  return usesComma ? text.replace('.', ',') : text
}

function toMonth(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function toDate(month: string): Date {
  const [year, number] = month.split('-').map(Number)
  return new Date(year, number - 1, 1)
}

export const currentMonth = () => toMonth(new Date())
export const formatMonth = (month: string) => monthName.format(toDate(month))
export function shiftMonth(month: string, by: number): string {
  const date = toDate(month)
  date.setMonth(date.getMonth() + by)
  return toMonth(date)
}
