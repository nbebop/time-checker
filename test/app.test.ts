import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import { createJob, listJobs, openDb } from '../server/db.ts'
import { amountCents, parseHundredths, sessionHours, type Job } from '../shared/money.ts'

const acme = { code: 'ACME', name: 'Acme', description: 'Support', rateCents: 3000, sessionLength: null }

function setup() {
  const app = createApp(openDb(':memory:'))
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { host: 'localhost:3000', 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const jobs = async (month: string) => (await (await send('GET', `/api/months/${month}`)).json()) as Job[]
  return { send, jobs }
}

test('parses decimal points and commas, and rejects ambiguous input', () => {
  assert.equal(parseHundredths('42.5'), 4250)
  assert.equal(parseHundredths(' 42,05 '), 4205)
  assert.equal(parseHundredths('0'), 0)
  for (const bad of ['', '-1', '1.275', '1e3', 'abc', '1.', '.5']) assert.equal(parseHundredths(bad), null, bad)
})

test('rounds the amount once to the nearest cent', () => {
  assert.equal(amountCents(4250, 3000), 127500)
  assert.equal(amountCents(33, 1005), 332) // 3.3165
  assert.equal(amountCents(50, 1001), 501) // 5.005
})

test('months keep their own rate and are independent', async () => {
  const { send, jobs } = setup()
  assert.equal((await send('POST', '/api/jobs', acme)).status, 201)
  await send('PUT', '/api/jobs/1/months/2026-11', { hours: 4250, rateCents: 3000 })
  assert.equal((await send('PUT', '/api/jobs/1', { ...acme, rateCents: 4000 })).status, 204)
  const [november] = await jobs('2026-11')
  assert.deepEqual(november.entry, {
    hours: 4250,
    sessions: null,
    sessionLength: null,
    rateCents: 3000,
    checked: false,
  })
  const [december] = await jobs('2026-12')
  assert.equal(december.entry, null)
  assert.equal(december.rateCents, 4000)
})

test('the check needs hours, survives an identical save and clears on any change', async () => {
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', acme)
  const month = '/api/jobs/1/months/2026-12'
  const check = () => send('PUT', `${month}/check`, { checked: true })
  const checked = async () => (await jobs('2026-12'))[0].entry?.checked

  assert.equal((await check()).status, 409)
  await send('PUT', month, { hours: 100, rateCents: 3000 })
  assert.equal((await check()).status, 200)
  await send('PUT', month, { hours: 100, rateCents: 3000 })
  assert.equal(await checked(), true)
  await send('PUT', month, { hours: 200, rateCents: 3000 })
  assert.equal(await checked(), false)
  await check()
  await send('PUT', month, { hours: 200, rateCents: 3100 })
  assert.equal(await checked(), false)
  await check()
  await send('PUT', `${month}/check`, { checked: false })
  assert.equal(await checked(), false)
})

test('sessions set the hours, and each month keeps its session length', async () => {
  assert.equal(sessionHours(333, 75), 250) // 2.4975
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', { ...acme, sessionLength: 150 })
  const month = '/api/jobs/1/months/2026-12'
  const entry = async () => (await jobs('2026-12'))[0].entry
  await send('PUT', month, { sessions: 400, sessionLength: 150, rateCents: 3000 })
  const saved = { hours: 600, sessions: 400, sessionLength: 150, rateCents: 3000 }
  assert.deepEqual(await entry(), { ...saved, checked: false })

  await send('PUT', '/api/jobs/1', { ...acme, sessionLength: 200 })
  assert.equal((await jobs('2026-12'))[0].sessionLength, 200)
  assert.deepEqual(await entry(), { ...saved, checked: false })

  // The amount is the same when the calculated hours are typed instead, so the check stays.
  await send('PUT', `${month}/check`, { checked: true })
  await send('PUT', month, { hours: 600, rateCents: 3000 })
  assert.deepEqual(await entry(), { ...saved, sessions: null, sessionLength: null, checked: true })
  await send('PUT', month, { sessions: 400, sessionLength: 200, rateCents: 3000 })
  assert.deepEqual(await entry(), { ...saved, hours: 800, sessionLength: 200, checked: false })
})

test('jobs with history are archived, not deleted', async () => {
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', acme)
  await send('POST', '/api/jobs', { ...acme, code: 'TEMP', name: 'Temp' })
  await send('PUT', '/api/jobs/1/months/2026-11', { hours: 100, rateCents: 3000 })
  assert.equal((await send('DELETE', '/api/jobs/1')).status, 409)
  assert.equal((await send('DELETE', '/api/jobs/2')).status, 204)
  assert.equal((await send('DELETE', '/api/jobs/2')).status, 404)

  await send('PUT', '/api/jobs/1/archived', { archived: true })
  const [job] = await jobs('2026-11')
  assert.equal(job.archived, true)
  assert.equal(job.hasHistory, true)
  const add = () => send('PUT', '/api/jobs/1/months/2026-12', { hours: 100, rateCents: 3000 })
  assert.equal((await add()).status, 409)
  assert.equal((await send('PUT', '/api/jobs/1/months/2026-11', { hours: 200, rateCents: 3000 })).status, 200)
  await send('PUT', '/api/jobs/1/archived', { archived: false })
  assert.equal((await add()).status, 200)
})

test('IDs are unique regardless of case', async () => {
  const { send } = setup()
  await send('POST', '/api/jobs', acme)
  await send('POST', '/api/jobs', { ...acme, code: 'OTHER' })
  assert.equal((await send('POST', '/api/jobs', { ...acme, code: 'acme' })).status, 409)
  assert.equal((await send('PUT', '/api/jobs/2', { ...acme, code: 'Acme' })).status, 409)
  assert.equal((await send('PUT', '/api/jobs/1', { ...acme, code: 'acme' })).status, 204)
})

test('rejects invalid input', async () => {
  const { send } = setup()
  await send('POST', '/api/jobs', acme)
  const cases: [string, string, unknown][] = [
    ['POST', '/api/jobs', { ...acme, name: '  ' }],
    ['POST', '/api/jobs', { ...acme, code: 'A B' }],
    ['POST', '/api/jobs', { ...acme, rateCents: -1 }],
    ['POST', '/api/jobs', { ...acme, rateCents: 10.5 }],
    ['POST', '/api/jobs', [acme]],
    ['PUT', '/api/jobs/x', acme],
    ['PUT', '/api/jobs/1/months/2026-13', { hours: 1, rateCents: 1 }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: 74401, rateCents: 1 }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: '1', rateCents: 1 }],
    ['PUT', '/api/jobs/1/archived', { archived: 1 }],
    ['POST', '/api/jobs', { ...acme, sessionLength: 0 }],
    ['POST', '/api/jobs', { ...acme, sessionLength: undefined }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 100, rateCents: 1 }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 100, sessionLength: 0, rateCents: 1 }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: 100, sessions: 100, sessionLength: 100, rateCents: 1 }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 74500, sessionLength: 100, rateCents: 1 }],
  ]
  for (const [method, path, body] of cases) {
    assert.equal((await send(method, path, body)).status, 400, `${method} ${path} ${JSON.stringify(body)}`)
  }
  assert.equal((await send('PUT', '/api/jobs/9/months/2026-12', { hours: 1, rateCents: 1 })).status, 404)
})

test('rejects foreign hosts and non-JSON writes', async () => {
  const { send } = setup()
  assert.equal((await send('GET', '/api/months/2026-12', undefined, { host: 'evil.example:3000' })).status, 403)
  assert.equal((await send('GET', '/api/months/2026-12', undefined, { host: '127.0.0.1:3000' })).status, 200)
  assert.equal((await send('POST', '/api/jobs', acme, { 'content-type': 'text/plain' })).status, 415)
})

test('data survives reopening the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'time-checker-'))
  try {
    const path = join(dir, 'nested', 'test.db')
    const first = openDb(path)
    createJob(first, acme)
    first.close()
    const second = openDb(path)
    assert.equal(listJobs(second, '2026-12')[0].code, 'ACME')
    second.close()
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('a version 1 file is upgraded with its data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'time-checker-'))
  try {
    const path = join(dir, 'test.db')
    const old = new DatabaseSync(path)
    old.exec(`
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
      INSERT INTO jobs VALUES (1, 'ACME', 'Acme', '', 3000, 0);
      INSERT INTO months VALUES (1, '2026-12', 4250, 3000, '2026-12-24T00:00:00.000Z');
      PRAGMA user_version = 1;
    `)
    old.close()
    const db = openDb(path)
    const [job] = listJobs(db, '2026-12')
    assert.equal(job.sessionLength, null)
    assert.deepEqual(job.entry, { hours: 4250, sessions: null, sessionLength: null, rateCents: 3000, checked: true })
    db.close()
  } finally {
    rmSync(dir, { recursive: true })
  }
})
