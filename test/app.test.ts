import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import { createJob, listJobs, openDb } from '../server/db.ts'
import { amountCents, deductionCents, parseHundredths, payoutCents, sessionHours, type Job } from '../shared/money.ts'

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
  await send('PUT', '/api/jobs/1/months/2026-11', { hours: 4250, rateCents: 3000, deductions: [] })
  assert.equal((await send('PUT', '/api/jobs/1', { ...acme, rateCents: 4000 })).status, 204)
  const [november] = await jobs('2026-11')
  assert.deepEqual(november.entry, {
    hours: 4250,
    sessions: null,
    sessionLength: null,
    rateCents: 3000,
    deductions: [],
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
  await send('PUT', month, { hours: 100, rateCents: 3000, deductions: [] })
  assert.equal((await check()).status, 200)
  await send('PUT', month, { hours: 100, rateCents: 3000, deductions: [] })
  assert.equal(await checked(), true)
  await send('PUT', month, { hours: 200, rateCents: 3000, deductions: [] })
  assert.equal(await checked(), false)
  await check()
  await send('PUT', month, { hours: 200, rateCents: 3100, deductions: [] })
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
  await send('PUT', month, { sessions: 400, sessionLength: 150, rateCents: 3000, deductions: [] })
  const saved = { hours: 600, sessions: 400, sessionLength: 150, rateCents: 3000, deductions: [] }
  assert.deepEqual(await entry(), { ...saved, checked: false })

  await send('PUT', '/api/jobs/1', { ...acme, sessionLength: 200 })
  assert.equal((await jobs('2026-12'))[0].sessionLength, 200)
  assert.deepEqual(await entry(), { ...saved, checked: false })

  // The amount is the same when the calculated hours are typed instead, so the check stays.
  await send('PUT', `${month}/check`, { checked: true })
  await send('PUT', month, { hours: 600, rateCents: 3000, deductions: [] })
  assert.deepEqual(await entry(), { ...saved, sessions: null, sessionLength: null, checked: true })
  await send('PUT', month, { sessions: 400, sessionLength: 200, rateCents: 3000, deductions: [] })
  assert.deepEqual(await entry(), { ...saved, hours: 800, sessionLength: 200, checked: false })
})

const rent = { name: 'Rent', priceCents: 10000, hourly: false, vat: 2100 }

test('deductions are fixed or hourly, include VAT and reduce the payout', () => {
  const desk = { name: 'Desk', priceCents: 250, hourly: true, vat: 0 }
  assert.equal(deductionCents(rent, 4000), 12100)
  assert.equal(deductionCents(desk, 4000), 10000)
  assert.equal(deductionCents({ ...desk, priceCents: 1005, vat: 2100 }, 33), 402) // 3.32 + 0.70
  assert.equal(payoutCents({ hours: 4000, rateCents: 3000, deductions: [rent, desk] }), 97900)
  assert.equal(payoutCents({ hours: 0, rateCents: 3000, deductions: [rent, desk] }), -12100)
})

test('deductions are saved per month, and changing them clears the check', async () => {
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', acme)
  const month = '/api/jobs/1/months/2026-12'
  const entry = async () => (await jobs('2026-12'))[0].entry
  const save = (deductions: unknown) => send('PUT', month, { hours: 100, rateCents: 3000, deductions })
  assert.deepEqual((await (await save([rent])).json()).deductions, [rent])
  await send('PUT', `${month}/check`, { checked: true })
  await save([rent])
  assert.equal((await entry())?.checked, true)
  await save([{ ...rent, vat: 900 }])
  assert.equal((await entry())?.checked, false)

  // An outdated page does not send deductions, and must not erase them.
  assert.equal((await send('PUT', month, { hours: 100, rateCents: 3000 })).status, 400)
  assert.deepEqual((await entry())?.deductions, [{ ...rent, vat: 900 }])
  const invalid = [
    null,
    [null],
    [{ ...rent, name: ' ' }],
    [{ ...rent, priceCents: -1 }],
    [{ ...rent, hourly: 1 }],
    [{ ...rent, vat: 10001 }],
    Array(21).fill(rent),
  ]
  for (const bad of invalid) assert.equal((await save(bad)).status, 400, JSON.stringify(bad))
  await save([])
  assert.deepEqual((await entry())?.deductions, [])
})

test('deductions can be applied to selected previous months', async () => {
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', acme)
  await send('POST', '/api/jobs', { ...acme, code: 'OTHER', name: 'Other' })
  const save = (id: number, month: string, deductions: unknown[]) =>
    send('PUT', `/api/jobs/${id}/months/${month}`, { hours: 100, rateCents: 3000, deductions })
  const phone = { ...rent, name: 'Phone' }
  await save(1, '2026-08', [])
  await save(1, '2026-09', [rent])
  await save(1, '2026-10', [phone])
  await save(1, '2026-11', [rent])
  await save(1, '2026-12', [])
  await save(2, '2026-10', [])
  for (const month of ['2026-08', '2026-09', '2026-10']) {
    await send('PUT', `/api/jobs/1/months/${month}/check`, { checked: true })
  }
  const entry = async (month: string, job = 0) => (await jobs(month))[job].entry
  const path = '/api/jobs/1/months/2026-11/previous'
  const apply = (months: unknown) => send('PUT', `${path}/deductions`, { months })

  const previous = (await (await send('GET', path)).json()) as { month: string }[]
  assert.deepEqual(previous.map(({ month }) => month), ['2026-10', '2026-09', '2026-08'])

  // Nothing changes when one of the months is not an earlier saved month.
  for (const bad of ['2026-07', '2026-11', '2026-12']) assert.equal((await apply(['2026-10', bad])).status, 409, bad)
  for (const bad of [undefined, [], '2026-10', ['2026-13'], [1]]) assert.equal((await apply(bad)).status, 400)
  assert.deepEqual((await entry('2026-10'))?.deductions, [phone])

  assert.equal((await apply(['2026-10', '2026-09'])).status, 204)
  const october = await entry('2026-10')
  assert.deepEqual(october?.deductions, [rent])
  assert.equal(october?.checked, false)
  assert.equal(october?.hours, 100)
  assert.equal((await entry('2026-09'))?.checked, true) // same deductions, same amount
  const august = await entry('2026-08')
  assert.deepEqual(august?.deductions, [])
  assert.equal(august?.checked, true)
  assert.deepEqual((await entry('2026-12'))?.deductions, [])
  assert.deepEqual((await entry('2026-10', 1))?.deductions, [])
})

test('jobs with history are archived, not deleted', async () => {
  const { send, jobs } = setup()
  await send('POST', '/api/jobs', acme)
  await send('POST', '/api/jobs', { ...acme, code: 'TEMP', name: 'Temp' })
  await send('PUT', '/api/jobs/1/months/2026-11', { hours: 100, rateCents: 3000, deductions: [] })
  assert.equal((await send('DELETE', '/api/jobs/1')).status, 409)
  assert.equal((await send('DELETE', '/api/jobs/2')).status, 204)
  assert.equal((await send('DELETE', '/api/jobs/2')).status, 404)

  await send('PUT', '/api/jobs/1/archived', { archived: true })
  const [job] = await jobs('2026-11')
  assert.equal(job.archived, true)
  assert.equal(job.hasHistory, true)
  const add = () => send('PUT', '/api/jobs/1/months/2026-12', { hours: 100, rateCents: 3000, deductions: [] })
  assert.equal((await add()).status, 409)
  assert.equal((await send('PUT', '/api/jobs/1/months/2026-11', { hours: 200, rateCents: 3000, deductions: [] })).status, 200)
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
    ['PUT', '/api/jobs/1/months/2026-13', { hours: 1, rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: 74401, rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: '1', rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/archived', { archived: 1 }],
    ['POST', '/api/jobs', { ...acme, sessionLength: 0 }],
    ['POST', '/api/jobs', { ...acme, sessionLength: undefined }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 100, rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 100, sessionLength: 0, rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/months/2026-12', { hours: 100, sessions: 100, sessionLength: 100, rateCents: 1, deductions: [] }],
    ['PUT', '/api/jobs/1/months/2026-12', { sessions: 74500, sessionLength: 100, rateCents: 1, deductions: [] }],
  ]
  for (const [method, path, body] of cases) {
    assert.equal((await send(method, path, body)).status, 400, `${method} ${path} ${JSON.stringify(body)}`)
  }
  assert.equal((await send('PUT', '/api/jobs/9/months/2026-12', { hours: 1, rateCents: 1, deductions: [] })).status, 404)
})

test('rejects foreign hosts and non-JSON writes', async () => {
  const { send } = setup()
  assert.equal((await send('GET', '/api/months/2026-12', undefined, { host: 'evil.example:3000' })).status, 403)
  assert.equal((await send('GET', '/api/months/2026-12', undefined, { host: '127.0.0.1:3000' })).status, 200)
  assert.equal((await send('POST', '/api/jobs', acme, { 'content-type': 'text/plain' })).status, 415)
})

test('other websites cannot show the app in a frame', async () => {
  const { send } = setup()
  const { headers } = await send('GET', '/api/months/2026-12')
  assert.equal(headers.get('x-frame-options'), 'DENY')
  assert.match(headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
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
    assert.deepEqual(job.entry, {
      hours: 4250,
      sessions: null,
      sessionLength: null,
      rateCents: 3000,
      deductions: [],
      checked: true,
    })
    db.close()
  } finally {
    rmSync(dir, { recursive: true })
  }
})

test('a version 2 file is upgraded with its data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'time-checker-'))
  try {
    const path = join(dir, 'test.db')
    const old = openDb(path)
    createJob(old, acme)
    old.exec(`
      ALTER TABLE months DROP COLUMN deductions;
      INSERT INTO months VALUES (1, '2026-12', 600, 3000, '2026-12-24T00:00:00.000Z', 400, 150);
      PRAGMA user_version = 2;
    `)
    old.close()
    const db = openDb(path)
    assert.deepEqual(listJobs(db, '2026-12')[0].entry, {
      hours: 600,
      sessions: 400,
      sessionLength: 150,
      rateCents: 3000,
      deductions: [],
      checked: true,
    })
    db.close()
  } finally {
    rmSync(dir, { recursive: true })
  }
})
