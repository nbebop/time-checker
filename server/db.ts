import type { D1Database } from '@cloudflare/workers-types'
import type { ExportedJob, ExportedMonth } from '../shared/export.ts'
import type { Entry, Job, JobInput, SavedMonth } from '../shared/money.ts'
import { hashCode, jobContext, monthContext, type Vault } from './vault.ts'

/*
 * Every function takes the ID of the signed-in user, and every query filters by it.
 * Someone else's job behaves like one that does not exist.
 * The data columns are encrypted, so comparing and sorting their content happens here instead of in SQL.
 */

// One user must not be able to fill the free database, which everyone shares.
export const MAX_JOBS = 100
export const MAX_SAVED_MONTHS = 3000

/** A request that is well formed but not possible in the current state. */
export class ConflictError extends Error {}
export class NotFoundError extends Error {}

const missingJob = () => new NotFoundError('This job no longer exists.')

type EntryRow = { job_id: number; month: string; data: string; checked_at: string | null }
type JobRow = { id: number; data: string; archived: number; has_history: number; month_data: string | null; checked_at: string | null }
/** What is encrypted in months.data. */
type EntryData = Omit<Entry, 'checked'>

async function toEntry(vault: Vault, row: EntryRow): Promise<Entry> {
  return { ...(await vault.decrypt<EntryData>(row.data, ...monthContext(row.job_id, row.month))), checked: row.checked_at !== null }
}

const byName = new Intl.Collator('en', { sensitivity: 'base' })

export async function listJobs(db: D1Database, vault: Vault, userId: number, month: string): Promise<Job[]> {
  const { results } = await db
    .prepare(
      `SELECT j.id, j.data, j.archived, EXISTS (SELECT 1 FROM months h WHERE h.job_id = j.id) AS has_history,
              m.data AS month_data, m.checked_at
       FROM jobs j LEFT JOIN months m ON m.job_id = j.id AND m.month = ?
       WHERE j.user_id = ?`,
    )
    .bind(month, userId)
    .all<JobRow>()
  const jobs = await Promise.all(
    results.map(async ({ id, data, archived, has_history, month_data, checked_at }) => ({
      id,
      ...(await vault.decrypt<JobInput>(data, ...jobContext(userId))),
      archived: archived === 1,
      hasHistory: has_history === 1,
      entry: month_data === null ? null : await toEntry(vault, { job_id: id, month, data: month_data, checked_at }),
    })),
  )
  // The database cannot sort by an encrypted name.
  return jobs.sort((a, b) => byName.compare(a.name, b.name) || a.id - b.id)
}

/** Everything the user saved, with the months of each job from old to new. */
export async function exportJobs(db: D1Database, vault: Vault, userId: number): Promise<ExportedJob[]> {
  const [jobs, months] = await db.batch([
    db.prepare('SELECT id, data, archived FROM jobs WHERE user_id = ? ORDER BY id').bind(userId),
    db
      .prepare(
        `SELECT m.job_id, m.month, m.data, m.checked_at FROM months m JOIN jobs j ON j.id = m.job_id
         WHERE j.user_id = ? ORDER BY m.month`,
      )
      .bind(userId),
  ])
  const monthsOf = new Map<number, ExportedMonth[]>()
  for (const row of months.results as EntryRow[]) {
    const list = monthsOf.get(row.job_id) ?? []
    list.push({ month: row.month, entry: await toEntry(vault, row), checkedAt: row.checked_at })
    monthsOf.set(row.job_id, list)
  }
  return Promise.all(
    (jobs.results as Pick<JobRow, 'id' | 'data' | 'archived'>[]).map(async ({ id, data, archived }) => ({
      ...(await vault.decrypt<JobInput>(data, ...jobContext(userId))),
      archived: archived === 1,
      months: monthsOf.get(id) ?? [],
    })),
  )
}

function explainDuplicate(error: unknown, code: string): never {
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed: jobs.user_id, jobs.code_hash')) {
    throw new ConflictError(`The ID ${code} is already used by another job.`)
  }
  throw error
}

export async function createJob(db: D1Database, vault: Vault, userId: number, job: JobInput): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO jobs (user_id, code_hash, data)
       SELECT ?1, ?2, ?3 WHERE (SELECT COUNT(*) FROM jobs WHERE user_id = ?1) < ?4
       RETURNING id`,
    )
    .bind(userId, await hashCode(vault, userId, job.code), await vault.encrypt(job, ...jobContext(userId)), MAX_JOBS)
    .first<{ id: number }>()
    .catch((error) => explainDuplicate(error, job.code))
  if (!row) throw new ConflictError(`You can have at most ${MAX_JOBS} jobs.`)
  return row.id
}

export async function updateJob(db: D1Database, vault: Vault, userId: number, id: number, job: JobInput): Promise<void> {
  const row = await db
    .prepare('UPDATE jobs SET code_hash = ?, data = ? WHERE id = ? AND user_id = ? RETURNING id')
    .bind(await hashCode(vault, userId, job.code), await vault.encrypt(job, ...jobContext(userId)), id, userId)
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

const ENTRY_QUERY = `SELECT m.job_id, m.month, m.data, m.checked_at FROM months m JOIN jobs j ON j.id = m.job_id
  WHERE m.job_id = ? AND j.user_id = ?`

function getRow(db: D1Database, userId: number, id: number, month: string): Promise<EntryRow | null> {
  return db.prepare(`${ENTRY_QUERY} AND m.month = ?`).bind(id, userId, month).first<EntryRow>()
}

async function rowsBefore(db: D1Database, userId: number, id: number, month: string): Promise<EntryRow[]> {
  await requireJob(db, userId, id)
  const { results } = await db
    .prepare(`${ENTRY_QUERY} AND m.month < ? ORDER BY m.month DESC`)
    .bind(id, userId, month)
    .all<EntryRow>()
  return results
}

/** The saved months of a job before the given one, newest first. */
export async function listPreviousMonths(
  db: D1Database,
  vault: Vault,
  userId: number,
  id: number,
  month: string,
): Promise<SavedMonth[]> {
  const rows = await rowsBefore(db, userId, id, month)
  return Promise.all(rows.map(async (row) => ({ month: row.month, entry: await toEntry(vault, row) })))
}

/** A check confirms one specific amount, so it only survives a change that keeps the hours, rate and deductions. */
function sameAmount(a: EntryData, b: EntryData): boolean {
  return a.hours === b.hours && a.rateCents === b.rateCents && JSON.stringify(a.deductions) === JSON.stringify(b.deductions)
}

/** Replaces the deductions of earlier saved months with those of the given month. All months change, or none. */
export async function copyDeductions(
  db: D1Database,
  vault: Vault,
  userId: number,
  id: number,
  month: string,
  targets: string[],
): Promise<void> {
  const previous = new Map((await rowsBefore(db, userId, id, month)).map((row) => [row.month, row]))
  const source = await getRow(db, userId, id, month)
  if (!source) throw new ConflictError('Save the hours before applying the deductions.')
  const rows = [...new Set(targets)].map((target) => previous.get(target))
  if (!rows.every((row) => row !== undefined)) {
    throw new ConflictError('Deductions can only be applied to earlier months with saved hours.')
  }
  const { deductions } = await toEntry(vault, source)
  const changes = await Promise.all(
    rows.map(async (row) => {
      const { checked: _, ...old } = await toEntry(vault, row)
      const entry: EntryData = { ...old, deductions }
      const data = await vault.encrypt(entry, ...monthContext(id, row.month))
      return { month: row.month, old: row.data, data, keepCheck: sameAmount(old, entry) }
    }),
  )
  // Each new value was made from the old one, so a month that was saved again in the meantime stops the whole change.
  const { meta } = await db
    .prepare(
      `UPDATE months SET
         checked_at = CASE WHEN new.value ->> 'keepCheck' THEN checked_at END,
         data = new.value ->> 'data'
       FROM json_each(?1) AS new
       WHERE job_id = (SELECT id FROM jobs WHERE id = ?2 AND user_id = ?3) AND month = new.value ->> 'month'
         AND (SELECT COUNT(*) FROM json_each(?1) AS n JOIN months m
              ON m.job_id = ?2 AND m.month = n.value ->> 'month' AND m.data = n.value ->> 'old') = ?4`,
    )
    .bind(JSON.stringify(changes), id, userId, changes.length)
    .run()
  if (!meta.changes) throw new ConflictError('One of these months was just changed. Please try again.')
}

export async function saveMonth(
  db: D1Database,
  vault: Vault,
  userId: number,
  id: number,
  month: string,
  entry: EntryData,
): Promise<Entry> {
  const job = await requireJob(db, userId, id)
  const old = await getRow(db, userId, id, month)
  if (!old) {
    if (job.archived) throw new ConflictError('This job is archived. Restore it to add hours.')
    const saved = await db
      .prepare('SELECT COUNT(*) AS count FROM months m JOIN jobs j ON j.id = m.job_id WHERE j.user_id = ?')
      .bind(userId)
      .first<{ count: number }>()
    if (saved!.count >= MAX_SAVED_MONTHS) throw new ConflictError(`You can save at most ${MAX_SAVED_MONTHS} months.`)
  }
  // Comparing with the value that was read here also clears the check when another save came in between.
  const keepCheckOf = old && sameAmount(await toEntry(vault, old), entry) ? old.data : null
  const row = await db
    .prepare(
      `INSERT INTO months (job_id, month, data) SELECT id, ?3, ?4 FROM jobs WHERE id = ?1 AND user_id = ?2
       ON CONFLICT (job_id, month) DO UPDATE SET
         checked_at = CASE WHEN data = ?5 THEN checked_at END,
         data = excluded.data
       RETURNING checked_at`,
    )
    .bind(id, userId, month, await vault.encrypt(entry, ...monthContext(id, month)), keepCheckOf)
    .first<{ checked_at: string | null }>()
  if (!row) throw missingJob()
  return { ...entry, checked: row.checked_at !== null }
}

export async function setChecked(
  db: D1Database,
  vault: Vault,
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
  const row = await getRow(db, userId, id, month)
  if (!row) throw new ConflictError('Save the hours before checking the payment.')
  return toEntry(vault, row)
}
