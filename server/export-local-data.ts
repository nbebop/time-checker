// Turns the data file of the old local version into SQL for the current database. Import it before signing in for the first time:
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
const values = (...row: SQLOutputValue[]) => row.map(literal).join(', ')

// The same format as migration 0002 leaves behind: the app encrypts it when this address first signs in.
const user = `(SELECT id FROM users WHERE email_hash = ${literal(email)})`

// Jobs get new numbers, so months find their job by its ID text, which is unique for each user.
const jobs = db.prepare('SELECT * FROM jobs ORDER BY id').all()
const months = db.prepare('SELECT j.code, m.* FROM months m JOIN jobs j ON j.id = m.job_id ORDER BY m.job_id, m.month').all()
const lines = [
  `INSERT INTO users (email_hash, email, created_at) VALUES (${values(email, email, Date.now())});`,
  ...jobs.map(({ code, name, description, rate_cents, session_length, archived }) => {
    const data = JSON.stringify({ code, name, description, rateCents: rate_cents, sessionLength: session_length })
    return `INSERT INTO jobs (user_id, code_hash, data, archived) VALUES (${user}, ${values(code, data, archived)});`
  }),
  ...months.map(({ code, month, hours_hundredths, sessions_hundredths, session_length, rate_cents, deductions, checked_at }) => {
    const data = JSON.stringify({
      hours: hours_hundredths,
      sessions: sessions_hundredths,
      sessionLength: session_length,
      rateCents: rate_cents,
      deductions: JSON.parse(deductions as string),
    })
    const jobId = `(SELECT id FROM jobs WHERE user_id = ${user} AND code_hash = ${literal(code)})`
    return `INSERT INTO months (job_id, month, data, checked_at) VALUES (${jobId}, ${values(month, data, checked_at)});`
  }),
]
writeFileSync(OUTPUT, lines.join('\n') + '\n')
console.log(`Wrote ${jobs.length} jobs and ${months.length} months to ${OUTPUT}. Delete that file after the import.`)
