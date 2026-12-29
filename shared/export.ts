import { deductionCents, payoutCents, type Deduction, type Entry, type JobInput } from './money.ts'

export type ExportedMonth = { month: string; entry: Entry; checkedAt: string | null }
export type ExportedJob = JobInput & { archived: boolean; months: ExportedMonth[] }

const HEADER = [
  'Job ID',
  'Job name',
  'Description',
  'Archived',
  'Current hourly rate (EUR)',
  'Current hours per session',
  'Month',
  'Hours',
  'Sessions',
  'Hours per session',
  'Hourly rate (EUR)',
  'Deductions',
  'Deductions total (EUR)',
  'Expected pay (EUR)',
  'Received in bank',
  'Checked on',
]

/**
 * A spreadsheet file with one row per saved month, and one for each job without months.
 * Spreadsheet programs in countries with a decimal comma expect semicolons between the columns.
 */
export function toCsv(jobs: ExportedJob[], decimalComma: boolean): string {
  const number = (hundredths: number | null) => {
    if (hundredths === null) return ''
    const text = (hundredths / 100).toFixed(2)
    return decimalComma ? text.replace('.', ',') : text
  }
  const yesNo = (value: boolean) => (value ? 'yes' : 'no')
  const describe = ({ name, priceCents, hourly, vat }: Deduction) =>
    `${name}: ${number(priceCents)}${hourly ? ' per hour' : ''}${vat ? ` + ${number(vat)}% VAT` : ''}`
  const separator = decimalComma ? ';' : ','
  const quote = (value: string) => (/["\r\n]/.test(value) || value.includes(separator) ? `"${value.replaceAll('"', '""')}"` : value)

  const rows = [HEADER]
  for (const job of jobs) {
    const about = [job.code, job.name, job.description, yesNo(job.archived), number(job.rateCents), number(job.sessionLength)]
    if (!job.months.length) rows.push([...about, ...HEADER.slice(about.length).map(() => '')])
    for (const { month, entry, checkedAt } of job.months) {
      rows.push([
        ...about,
        month,
        number(entry.hours),
        number(entry.sessions),
        number(entry.sessionLength),
        number(entry.rateCents),
        entry.deductions.map(describe).join(' | '),
        number(entry.deductions.reduce((sum, deduction) => sum + deductionCents(deduction, entry.hours), 0)),
        number(payoutCents(entry)),
        yesNo(entry.checked),
        checkedAt?.slice(0, 10) ?? '',
      ])
    }
  }
  // Without the mark at the start, Excel shows letters such as é wrongly.
  return '\uFEFF' + rows.map((row) => row.map(quote).join(separator)).join('\r\n') + '\r\n'
}
