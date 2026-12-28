import type { D1Database } from '@cloudflare/workers-types'
import type { Entry, Job, JobInput, SavedMonth } from '../shared/money.ts'

/*
 * Every function takes the ID of the signed-in user, and every query filters by it.
 * Someone else's job behaves like one that does not exist.
 */

// One user must not be able to fill the free database, which everyone shares.
export const MAX_JOBS = 100
export const MAX_SAVED_MONTHS = 3000

/** A request that is well formed but not possible in the current state. */
export class ConflictError extends Error {}
export class NotFoundError extends Error {}

const missingJob = () => new NotFoundError('This job no longer exists.')

type EntryRow = {
  hours_hundredths: number
  sessions_hundredths: number | null
  session_length: number | null
  rate_cents: number
  deductions: string
  checked_at: string | null
}
type JobRow = {
  id: number
  code: string
  name: string
  description: string
  job_rate: number
  job_session_length: number | null
  archived: number
  has_history: number
} & (EntryRow | { [column in keyof EntryRow]: null })

const ENTRY_COLUMNS = `m.hours_hundredths, m.sessions_hundredths, m.session_length, m.rate_cents, m.deductions, m.checked_at`

function toEntry(row: EntryRow): Entry {
  return {
    hours: row.hours_hundredths,
    sessions: row.sessions_hundredths,
    sessionLength: row.session_length,
    rateCents: row.rate_cents,
    deductions: JSON.parse(row.deductions),
    checked: row.checked_at !== null,
  }
}

export async function listJobs(db: D1Database, userId: number, month: string): Promise<Job[]> {
  const { results } = await db
    .prepare(
      `SELECT j.id, j.code, j.name, j.description, j.rate_cents AS job_rate, j.session_length AS job_session_length,
              j.archived, EXISTS (SELECT 1 FROM months h WHERE h.job_id = j.id) AS has_history, ${ENTRY_COLUMNS}
       FROM jobs j LEFT JOIN months m ON m.job_id = j.id AND m.month = ?
       WHERE j.user_id = ?
       ORDER BY j.name COLLATE NOCASE, j.id`,
    )
    .bind(month, userId)
    .all<JobRow>()
  return results.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    rateCents: row.job_rate,
    sessionLength: row.job_session_length,
    archived: row.archived === 1,
    hasHistory: row.has_history === 1,
    entry: row.hours_hundredths === null ? null : toEntry(row),
  }))
}

function explainDuplicate(error: unknown, code: string): never {
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed: jobs.user_id, jobs.code')) {
    throw new ConflictError(`The ID ${code} is already used by another job.`)
  }
  throw error
}

export async function createJob(db: D1Database, userId: number, job: JobInput): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO jobs (user_id, code, name, description, rate_cents, session_length)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM jobs WHERE user_id = ?1) < ?7
       RETURNING id`,
    )
    .bind(userId, job.code, job.name, job.description, job.rateCents, job.sessionLength, MAX_JOBS)
    .first<{ id: number }>()
    .catch((error) => explainDuplicate(error, job.code))
  if (!row) throw new ConflictError(`You can have at most ${MAX_JOBS} jobs.`)
  return row.id
}

export async function updateJob(db: D1Database, userId: number, id: number, job: JobInput): Promise<void> {
  const row = await db
    .prepare(
      `UPDATE jobs SET code = ?, name = ?, description = ?, rate_cents = ?, session_length = ?
       WHERE id = ? AND user_id = ? RETURNING id`,
    )
    .bind(job.code, job.name, job.description, job.rateCents, job.sessionLength, id, userId)
    .first()
    .catch((error) => explainDuplicate(error, job.code))
  if (!row) throw missingJob()
}

export async function setArchived(db: D1Database, userId: number, id: number, archived: boolean): Promise<void> {
  const row = await db
    .prepare('UPDATE jobs SET archived = ? WHERE id = ? AND user_id = ? RETURNING id')
    .bind(archived ? 1 : 0, id, userId)
    .first()
  if (!row) throw missingJob()
}

async function requireJob(db: D1Database, userId: number, id: number): Promise<{ archived: number }> {
  const job = await db
    .prepare('SELECT archived FROM jobs WHERE id = ? AND user_id = ?')
    .bind(id, userId)
    .first<{ archived: number }>()
  if (!job) throw missingJob()
  return job
}

export async function deleteJob(db: D1Database, userId: number, id: number): Promise<void> {
  const row = await db
    .prepare(
      `DELETE FROM jobs WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM months WHERE job_id = jobs.id)
       RETURNING id`,
    )
    .bind(id, userId)
    .first()
  if (row) return
  await requireJob(db, userId, id)
  throw new ConflictError('This job has saved months. Archive it instead.')
}

async function getEntry(db: D1Database, userId: number, id: number, month: string): Promise<Entry | null> {
  const row = await db
    .prepare(
      `SELECT ${ENTRY_COLUMNS} FROM months m JOIN jobs j ON j.id = m.job_id
       WHERE m.job_id = ? AND m.month = ? AND j.user_id = ?`,
    )
    .bind(id, month, userId)
    .first<EntryRow>()
  return row && toEntry(row)
}

/** The saved months of a job before the given one, newest first. */
export async function listPreviousMonths(
  db: D1Database,
  userId: number,
  id: number,
  month: string,
): Promise<SavedMonth[]> {
  await requireJob(db, userId, id)
  const { results } = await db
    .prepare(
      `SELECT m.month, ${ENTRY_COLUMNS} FROM months m JOIN jobs j ON j.id = m.job_id
       WHERE m.job_id = ? AND m.month < ? AND j.user_id = ? ORDER BY m.month DESC`,
    )
    .bind(id, month, userId)
    .all<EntryRow & { month: string }>()
  return results.map((row) => ({ month: row.month, entry: toEntry(row) }))
}

/** Replaces the deductions of earlier saved months with those of the given month. All months change, or none. */
export async function copyDeductions(
  db: D1Database,
  userId: number,
  id: number,
  month: string,
  targets: string[],
): Promise<void> {
  const previous = new Set((await listPreviousMonths(db, userId, id, month)).map((saved) => saved.month))
  const source = await getEntry(db, userId, id, month)
  if (!source) throw new ConflictError('Save the hours before applying the deductions.')
  if (!targets.every((target) => previous.has(target))) {
    throw new ConflictError('Deductions can only be applied to earlier months with saved hours.')
  }
  // As in saveMonth, a check only survives when the amount it confirms stays the same.
  await db
    .prepare(
      `UPDATE months SET
         checked_at = CASE WHEN deductions = ?1 THEN checked_at END,
         deductions = ?1
       WHERE job_id = (SELECT id FROM jobs WHERE id = ?2 AND user_id = ?3)
         AND month IN (SELECT value FROM json_each(?4))`,
    )
    .bind(JSON.stringify(source.deductions), id, userId, JSON.stringify(targets))
    .run()
}

export async function saveMonth(
  db: D1Database,
  userId: number,
  id: number,
  month: string,
  entry: Omit<Entry, 'checked'>,
): Promise<Entry> {
  const job = await requireJob(db, userId, id)
  if (!(await getEntry(db, userId, id, month))) {
    if (job.archived) throw new ConflictError('This job is archived. Restore it to add hours.')
    const saved = await db
      .prepare('SELECT COUNT(*) AS count FROM months m JOIN jobs j ON j.id = m.job_id WHERE j.user_id = ?')
      .bind(userId)
      .first<{ count: number }>()
    if (saved!.count >= MAX_SAVED_MONTHS) throw new ConflictError(`You can save at most ${MAX_SAVED_MONTHS} months.`)
  }
  // The check confirms one specific amount, so it only survives a save with the same hours, rate and deductions.
  await db
    .prepare(
      `INSERT INTO months (job_id, month, hours_hundredths, sessions_hundredths, session_length, rate_cents, deductions)
       SELECT id, ?3, ?4, ?5, ?6, ?7, ?8 FROM jobs WHERE id = ?1 AND user_id = ?2
       ON CONFLICT (job_id, month) DO UPDATE SET
         checked_at = CASE
           WHEN hours_hundredths = excluded.hours_hundredths AND rate_cents = excluded.rate_cents
             AND deductions = excluded.deductions
           THEN checked_at END,
         hours_hundredths = excluded.hours_hundredths,
         sessions_hundredths = excluded.sessions_hundredths,
         session_length = excluded.session_length,
         rate_cents = excluded.rate_cents,
         deductions = excluded.deductions`,
    )
    .bind(id, userId, month, entry.hours, entry.sessions, entry.sessionLength, entry.rateCents, JSON.stringify(entry.deductions))
    .run()
  const result = await getEntry(db, userId, id, month)
  if (!result) throw missingJob()
  return result
}

export async function setChecked(
  db: D1Database,
  userId: number,
  id: number,
  month: string,
  checked: boolean,
): Promise<Entry> {
  await requireJob(db, userId, id)
  await db
    .prepare(
      `UPDATE months SET checked_at = ?1
       WHERE month = ?2 AND job_id = (SELECT id FROM jobs WHERE id = ?3 AND user_id = ?4)`,
    )
    .bind(checked ? new Date().toISOString() : null, month, id, userId)
    .run()
  const entry = await getEntry(db, userId, id, month)
  if (!entry) throw new ConflictError('Save the hours before checking the payment.')
  return entry
}
