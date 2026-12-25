import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Entry, Job, JobInput, SavedMonth } from '../shared/money.ts'

export const DB_PATH = join(import.meta.dirname, '..', 'data', 'time-checker.db')

const SCHEMA_VERSION = 3

/** A request that is well formed but not possible in the current state. */
export class ConflictError extends Error {}
export class NotFoundError extends Error {}

export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  if (version > SCHEMA_VERSION) {
    db.close()
    throw new Error(`${path} was created by a newer version of Time Checker.`)
  }
  if (version < 1) {
    db.exec(`
      BEGIN;
      CREATE TABLE jobs (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        rate_cents INTEGER NOT NULL CHECK (rate_cents >= 0),
        archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
      ) STRICT;
      CREATE TABLE months (
        job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE RESTRICT,
        month TEXT NOT NULL,
        hours_hundredths INTEGER NOT NULL CHECK (hours_hundredths >= 0),
        rate_cents INTEGER NOT NULL CHECK (rate_cents >= 0),
        checked_at TEXT,
        PRIMARY KEY (job_id, month)
      ) STRICT;
      PRAGMA user_version = 1;
      COMMIT;
    `)
  }
  if (version < 2) {
    db.exec(`
      BEGIN;
      ALTER TABLE jobs ADD COLUMN session_length INTEGER CHECK (session_length > 0);
      ALTER TABLE months ADD COLUMN sessions_hundredths INTEGER CHECK (sessions_hundredths >= 0);
      ALTER TABLE months ADD COLUMN session_length INTEGER
        CHECK (session_length > 0 AND (session_length IS NULL) = (sessions_hundredths IS NULL));
      PRAGMA user_version = 2;
      COMMIT;
    `)
  }
  if (version < 3) {
    db.exec(`
      BEGIN;
      ALTER TABLE months ADD COLUMN deductions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(deductions));
      PRAGMA user_version = 3;
      COMMIT;
    `)
  }
  return db
}

export function listJobs(db: DatabaseSync, month: string): Job[] {
  const rows = db
    .prepare(
      `SELECT j.id, j.code, j.name, j.description, j.rate_cents, j.session_length, j.archived,
              m.hours_hundredths, m.sessions_hundredths, m.session_length AS month_session_length,
              m.rate_cents AS month_rate, m.deductions, m.checked_at,
              EXISTS (SELECT 1 FROM months h WHERE h.job_id = j.id) AS has_history
       FROM jobs j LEFT JOIN months m ON m.job_id = j.id AND m.month = ?
       ORDER BY j.name COLLATE NOCASE, j.id`,
    )
    .all(month) as Record<string, any>[]
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    rateCents: row.rate_cents,
    sessionLength: row.session_length,
    archived: row.archived === 1,
    hasHistory: row.has_history === 1,
    entry:
      row.hours_hundredths === null
        ? null
        : {
            hours: row.hours_hundredths,
            sessions: row.sessions_hundredths,
            sessionLength: row.month_session_length,
            rateCents: row.month_rate,
            deductions: JSON.parse(row.deductions),
            checked: row.checked_at !== null,
          },
  }))
}

function explainDuplicate(error: unknown, code: string): never {
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed: jobs.code')) {
    throw new ConflictError(`The ID ${code} is already used by another job.`)
  }
  throw error
}

export function createJob(db: DatabaseSync, job: JobInput): number {
  try {
    const result = db
      .prepare('INSERT INTO jobs (code, name, description, rate_cents, session_length) VALUES (?, ?, ?, ?, ?)')
      .run(job.code, job.name, job.description, job.rateCents, job.sessionLength)
    return Number(result.lastInsertRowid)
  } catch (error) {
    explainDuplicate(error, job.code)
  }
}

export function updateJob(db: DatabaseSync, id: number, job: JobInput): void {
  try {
    const result = db
      .prepare('UPDATE jobs SET code = ?, name = ?, description = ?, rate_cents = ?, session_length = ? WHERE id = ?')
      .run(job.code, job.name, job.description, job.rateCents, job.sessionLength, id)
    if (!result.changes) throw new NotFoundError('This job no longer exists.')
  } catch (error) {
    explainDuplicate(error, job.code)
  }
}

export function setArchived(db: DatabaseSync, id: number, archived: boolean): void {
  const result = db.prepare('UPDATE jobs SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id)
  if (!result.changes) throw new NotFoundError('This job no longer exists.')
}

export function deleteJob(db: DatabaseSync, id: number): void {
  if (db.prepare('SELECT 1 FROM months WHERE job_id = ? LIMIT 1').get(id)) {
    throw new ConflictError('This job has saved months. Archive it instead.')
  }
  const result = db.prepare('DELETE FROM jobs WHERE id = ?').run(id)
  if (!result.changes) throw new NotFoundError('This job no longer exists.')
}

const ENTRY_COLUMNS = 'hours_hundredths, sessions_hundredths, session_length, rate_cents, deductions, checked_at'

function toEntry(row: Record<string, any>): Entry {
  return {
    hours: row.hours_hundredths,
    sessions: row.sessions_hundredths,
    sessionLength: row.session_length,
    rateCents: row.rate_cents,
    deductions: JSON.parse(row.deductions),
    checked: row.checked_at !== null,
  }
}

function getEntry(db: DatabaseSync, id: number, month: string): Entry | null {
  const row = db.prepare(`SELECT ${ENTRY_COLUMNS} FROM months WHERE job_id = ? AND month = ?`).get(id, month)
  return row ? toEntry(row) : null
}

/** The saved months of a job before the given one, newest first. */
export function listPreviousMonths(db: DatabaseSync, id: number, month: string): SavedMonth[] {
  const rows = db
    .prepare(`SELECT month, ${ENTRY_COLUMNS} FROM months WHERE job_id = ? AND month < ? ORDER BY month DESC`)
    .all(id, month) as Record<string, any>[]
  return rows.map((row) => ({ month: row.month, entry: toEntry(row) }))
}

/** Replaces the deductions of earlier saved months with those of the given month. All months change, or none. */
export function copyDeductions(db: DatabaseSync, id: number, month: string, targets: string[]): void {
  const source = getEntry(db, id, month)
  if (!source) throw new ConflictError('Save the hours before applying the deductions.')
  const previous = new Set(listPreviousMonths(db, id, month).map((saved) => saved.month))
  if (!targets.every((target) => previous.has(target))) {
    throw new ConflictError('Deductions can only be applied to earlier months with saved hours.')
  }
  // As in saveMonth, a check only survives when the amount it confirms stays the same.
  db.prepare(
    `UPDATE months SET
       checked_at = CASE WHEN deductions = :deductions THEN checked_at END,
       deductions = :deductions
     WHERE job_id = :id AND month IN (SELECT value FROM json_each(:targets))`,
  ).run({ deductions: JSON.stringify(source.deductions), id, targets: JSON.stringify(targets) })
}

export function saveMonth(db: DatabaseSync, id: number, month: string, entry: Omit<Entry, 'checked'>): Entry {
  const job = db.prepare('SELECT archived FROM jobs WHERE id = ?').get(id) as { archived: number } | undefined
  if (!job) throw new NotFoundError('This job no longer exists.')
  if (job.archived && !getEntry(db, id, month)) {
    throw new ConflictError('This job is archived. Restore it to add hours.')
  }
  // The check confirms one specific amount, so it only survives a save with the same hours, rate and deductions.
  db.prepare(
    `INSERT INTO months (job_id, month, hours_hundredths, sessions_hundredths, session_length, rate_cents, deductions)
     VALUES (?, ?, ?, ?, ?, ?, ?)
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
  ).run(id, month, entry.hours, entry.sessions, entry.sessionLength, entry.rateCents, JSON.stringify(entry.deductions))
  return getEntry(db, id, month)!
}

export function setChecked(db: DatabaseSync, id: number, month: string, checked: boolean): Entry {
  const result = db
    .prepare('UPDATE months SET checked_at = ? WHERE job_id = ? AND month = ?')
    .run(checked ? new Date().toISOString() : null, id, month)
  if (!result.changes) throw new ConflictError('Save the hours before checking the payment.')
  return getEntry(db, id, month)!
}
