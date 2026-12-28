// Turns the data file of the old local version into SQL for the online database:
// npm run data:export -- <copy of time-checker.db> <your email address>
import { existsSync, writeFileSync } from 'node:fs'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { parseEmail } from './auth.ts'

const OUTPUT = 'import.sql'
const LAST_LOCAL_VERSION = 3

const [path, address] = process.argv.slice(2)
const email = parseEmail(address)
if (!path || !existsSync(path) || !email) {
  console.error('Usage: npm run data:export -- <copy of time-checker.db> <your email address>')
  process.exit(1)
}

const db = new DatabaseSync(path, { readOnly: true })
const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
if (version !== LAST_LOCAL_VERSION) {
  console.error('This file has an older format. Open it once with the last local version of TickMyPay first.')
  process.exit(1)
}

const literal = (value: SQLOutputValue) => (typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value))
const values = (row: Record<string, SQLOutputValue>) => Object.values(row).map(literal).join(', ')

const JOB_COLUMNS = 'code, name, description, rate_cents, session_length, archived'
const MONTH_COLUMNS = 'month, hours_hundredths, sessions_hundredths, session_length, rate_cents, deductions, checked_at'
const user = `(SELECT id FROM users WHERE email = ${literal(email)})`

// Jobs get new numbers online, so months find their job by its ID text, which is unique for each user.
const jobs = db.prepare(`SELECT ${JOB_COLUMNS} FROM jobs ORDER BY id`).all()
const months = db
  .prepare(`SELECT j.code AS job, ${MONTH_COLUMNS.replace(/\w+/g, 'm.$&')} FROM months m JOIN jobs j ON j.id = m.job_id ORDER BY m.job_id, m.month`)
  .all()
const lines = [
  ...jobs.map((job) => `INSERT INTO jobs (user_id, ${JOB_COLUMNS}) VALUES (${user}, ${values(job)});`),
  ...months.map(({ job, ...month }) => {
    const jobId = `(SELECT id FROM jobs WHERE user_id = ${user} AND code = ${literal(job)})`
    return `INSERT INTO months (job_id, ${MONTH_COLUMNS}) VALUES (${jobId}, ${values(month)});`
  }),
]
writeFileSync(OUTPUT, lines.join('\n') + '\n')
console.log(`Wrote ${jobs.length} jobs and ${months.length} months to ${OUTPUT}. Delete that file after the import.`)
