import type { D1Database } from '@cloudflare/workers-types'
import type { JobInput } from '../shared/money.ts'
import { emailContext, hashCode, hashEmail, jobContext, monthContext, type Vault } from './vault.ts'

/*
 * Encrypts what was saved before the database was encrypted. Migration 0002 leaves those rows readable.
 * Once no such rows are left online, this file and its two callers can go.
 */

type OldUser = { id: number; email: string }
type OldJob = { id: number; user_id: number; data: string }
type OldMonth = { job_id: number; month: string; data: string }

/** Encrypted values are base64, which has no @. */
export const isOldEmail = (email: string) => email.includes('@')

/** Encrypts the old rows of all users. All of them change, or none. */
export async function encryptOldData(db: D1Database, vault: Vault): Promise<void> {
  const oldUsers = '(SELECT id FROM users WHERE email = email_hash)'
  const [users, jobs, months] = await db.batch([
    db.prepare('SELECT id, email FROM users WHERE email = email_hash'),
    db.prepare(`SELECT id, user_id, data FROM jobs WHERE user_id IN ${oldUsers}`),
    db.prepare(`SELECT m.job_id, m.month, m.data FROM months m JOIN jobs j ON j.id = m.job_id WHERE j.user_id IN ${oldUsers}`),
  ])

  const newUsers = (users.results as OldUser[]).map(async ({ id, email }) => {
    const hash = await hashEmail(vault, email)
    return { id, old: email, hash, email: await vault.encrypt(email, ...emailContext(hash)) }
  })
  const newJobs = (jobs.results as OldJob[]).map(async ({ id, user_id, data }) => {
    const job = JSON.parse(data) as JobInput
    return { id, old: data, hash: await hashCode(vault, user_id, job.code), data: await vault.encrypt(job, ...jobContext(user_id)) }
  })
  const newMonths = (months.results as OldMonth[]).map(async ({ job_id, month, data }) => {
    return { id: job_id, month, old: data, data: await vault.encrypt(JSON.parse(data), ...monthContext(job_id, month)) }
  })

  // Two requests can get here at once. Comparing with the old value keeps the second from undoing newer changes.
  const update = async (sql: string, rows: Promise<unknown>[]) => db.prepare(sql).bind(JSON.stringify(await Promise.all(rows)))
  await db.batch([
    await update(
      `UPDATE jobs SET code_hash = new.value ->> 'hash', data = new.value ->> 'data' FROM json_each(?) AS new
       WHERE jobs.id = new.value ->> 'id' AND jobs.data = new.value ->> 'old'`,
      newJobs,
    ),
    await update(
      `UPDATE months SET data = new.value ->> 'data' FROM json_each(?) AS new
       WHERE job_id = new.value ->> 'id' AND month = new.value ->> 'month' AND months.data = new.value ->> 'old'`,
      newMonths,
    ),
    await update(
      `UPDATE users SET email_hash = new.value ->> 'hash', email = new.value ->> 'email' FROM json_each(?) AS new
       WHERE users.id = new.value ->> 'id' AND users.email = new.value ->> 'old'`,
      newUsers,
    ),
  ])
}
