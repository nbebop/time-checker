import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { copyDeductions, saveMonth } from '../server/db.ts'
import { openVault } from '../server/vault.ts'
import { ANN, BOB, DATA_KEY, db, migrate, setup } from './helpers.ts'

const lessons = { code: 'GUITAR', name: 'Guitar lessons', description: 'Müllerstraße 12', rateCents: 3517, sessionLength: 75 }
const rent = { name: 'Room rent', priceCents: 6053, hourly: true, vat: 2100 }
const december = { hours: 1789, rateCents: 3517, deductions: [rent] }
const TABLES = ['users', 'jobs', 'months', 'sessions', 'sign_in_codes', 'rate_limits']

const dump = async () =>
  JSON.stringify(await Promise.all(TABLES.map(async (table) => (await db.prepare(`SELECT * FROM ${table}`).all()).results)))
async function assertUnreadable() {
  const stored = (await dump()).toLowerCase()
  // Encrypted text can contain any digits, but no colon. Readable numbers always follow one.
  for (const value of [ANN, BOB, 'guitar', 'müller', 'room rent', ':3517', ':1789', ':6053', 'ratecents']) {
    assert.ok(!stored.includes(value), value)
  }
}

test('a dump of the database shows no personal data', async () => {
  const ann = await (await setup()).as(ANN)
  await ann.send('POST', '/api/jobs', lessons)
  await ann.send('PUT', '/api/jobs/1/months/2026-12', december)
  await ann.send('PUT', '/api/jobs/1', { ...lessons, archived: true })
  await assertUnreadable()
  const [job] = await ann.jobs('2026-12')
  assert.deepEqual(job, {
    id: 1,
    ...lessons,
    archived: false,
    hasHistory: true,
    entry: { ...december, sessions: null, sessionLength: null, checked: false },
  })
  assert.deepEqual(await (await ann.send('GET', '/api/account')).json(), { email: ANN })
})

test('equal values are stored differently, and only open with their key and place', async () => {
  const vault = await openVault(DATA_KEY)
  const [a, b] = [await vault.encrypt(lessons, 'job', 1), await vault.encrypt(lessons, 'job', 1)]
  assert.notEqual(a, b)
  assert.deepEqual(await vault.decrypt(a, 'job', 1), lessons)
  await assert.rejects(vault.decrypt(a, 'job', 2))
  await assert.rejects((await openVault(btoa('y'.repeat(32)))).decrypt(a, 'job', 1))
  await assert.rejects(vault.decrypt((a[0] === 'A' ? 'B' : 'A') + a.slice(1), 'job', 1))
})

test('jobs are sorted by name', async () => {
  const ann = await (await setup()).as(ANN)
  for (const name of ['cafe', 'Zoo', 'Bar', 'art']) await ann.send('POST', '/api/jobs', { ...lessons, code: name, name })
  assert.deepEqual((await ann.jobs('2026-12')).map(({ name }) => name), ['art', 'Bar', 'cafe', 'Zoo'])
})

const userIds = async () => (await db.prepare('SELECT id FROM users ORDER BY id').all<{ id: number }>()).results.map(({ id }) => id)

/** Brings the tables back to how they were before encryption, with rows of both users. */
async function oldDatabase() {
  const app = await setup()
  const [ann, bob] = [await app.as(ANN), await app.as(BOB)]
  const [annId, bobId] = await userIds()
  await db.batch(['months', 'jobs', 'sessions', 'users', 'sign_in_codes', 'rate_limits'].map((table) => db.prepare(`ALTER TABLE ${table} RENAME TO new_${table}`)))
  await db.prepare('DROP INDEX sessions_user').run()
  await migrate('0001_initial.sql')
  await db.batch([
    db.prepare('INSERT INTO users (id, email, created_at) SELECT id, CASE id WHEN ? THEN ? ELSE ? END, created_at FROM new_users').bind(annId, ANN, BOB),
    db.prepare('INSERT INTO sessions SELECT * FROM new_sessions'),
    ...[annId, bobId].map((user) =>
      db
        .prepare('INSERT INTO jobs (user_id, code, name, description, rate_cents, session_length, archived) VALUES (?, ?, ?, ?, ?, ?, 1)')
        .bind(user, lessons.code, lessons.name, lessons.description, lessons.rateCents, lessons.sessionLength),
    ),
    db
      .prepare(`INSERT INTO months VALUES (1, '2026-11', 1789, NULL, NULL, 3517, ?1, '2026-12-01'), (1, '2026-12', 300, 400, 75, 3517, '[]', NULL)`)
      .bind(JSON.stringify([rent])),
    ...['months', 'jobs', 'sessions', 'users', 'sign_in_codes', 'rate_limits'].map((table) => db.prepare(`DROP TABLE new_${table}`)),
  ])
  await migrate('0002_encrypt_data.sql')
  return { app, ann, bob }
}

test('the first visit encrypts what every user saved before, without changing it', async () => {
  const { ann, bob, app } = await oldDatabase()
  assert.ok((await dump()).includes(lessons.name))
  // The page loads several things at once.
  const [november, decemberJobs, account] = await Promise.all([ann.jobs('2026-11'), ann.jobs('2026-12'), ann.send('GET', '/api/account')])
  await assertUnreadable()
  const job = { id: 1, ...lessons, archived: true, hasHistory: true }
  assert.deepEqual(november, [{ ...job, entry: { ...december, sessions: null, sessionLength: null, checked: true } }])
  assert.deepEqual(decemberJobs, [
    { ...job, entry: { hours: 300, sessions: 400, sessionLength: 75, rateCents: 3517, deductions: [], checked: false } },
  ])
  assert.deepEqual(await account.json(), { email: ANN })
  assert.deepEqual(await bob.jobs('2026-12'), [{ ...job, id: 2, hasHistory: false, entry: null }])

  // The check of an old month still survives an identical save, and its ID is still taken.
  await ann.send('PUT', '/api/jobs/1/months/2026-11', december)
  assert.equal((await ann.jobs('2026-11'))[0].entry?.checked, true)
  assert.equal((await ann.send('POST', '/api/jobs', { ...lessons, code: 'guitar' })).status, 409)
  assert.equal((await (await app.as(ANN)).jobs('2026-11')).length, 1)
})

test('signing in to an old account keeps its data', async () => {
  const { app } = await oldDatabase()
  await db.prepare('DELETE FROM sessions').run()
  assert.equal((await (await app.as(BOB)).jobs('2026-12'))[0].name, lessons.name)
  await assertUnreadable()
  assert.equal((await (await app.as(ANN)).jobs('2026-12'))[0].entry?.hours, 300)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())!.n, 2)
})

test('with the wrong key nothing is shown, and nothing changes', async () => {
  const { app, ann } = await oldDatabase()
  await ann.jobs('2026-12')
  const before = await dump()
  const log = mock.method(console, 'error', () => {})
  try {
    app.env.DATA_KEY = btoa('z'.repeat(32))
    for (const path of ['/api/account', '/api/months/2026-12']) assert.equal((await ann.send('GET', path)).status, 500)
    assert.equal((await ann.send('PUT', '/api/jobs/1/months/2026-12', december)).status, 500)
  } finally {
    log.mock.restore()
  }
  assert.equal(await dump(), before)
})

test('a month that changes while it is being processed loses its check, and is not overwritten by copied deductions', async () => {
  const ann = await (await setup()).as(ANN)
  const vault = await openVault(DATA_KEY)
  const [user] = await userIds()
  await ann.send('POST', '/api/jobs', lessons)
  const entry = (hours: number) => ({ hours, sessions: null, sessionLength: null, rateCents: 1, deductions: [] })
  for (const month of ['2026-10', '2026-11', '2026-12']) await saveMonth(db, vault, user, 1, month, entry(100))
  const check = () => ann.send('PUT', '/api/jobs/1/months/2026-11/check', { checked: true })
  const november = async () => (await ann.jobs('2026-11'))[0].entry

  /** Saves November in between, at the first time the vault encrypts something. */
  const interrupted = () => {
    let done = false
    const encrypt: typeof vault.encrypt = async (...args) => {
      if (!done) {
        done = true
        await saveMonth(db, vault, user, 1, '2026-11', entry(200))
        await check()
      }
      return vault.encrypt(...args)
    }
    return { ...vault, encrypt }
  }
  await check()
  assert.equal((await saveMonth(db, interrupted(), user, 1, '2026-11', entry(100))).checked, false)
  await assert.rejects(copyDeductions(db, interrupted(), user, 1, '2026-12', ['2026-10', '2026-11']), /just changed/)
  assert.equal((await november())?.hours, 200)
  assert.equal((await november())?.checked, true)
})
