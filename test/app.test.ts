import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../server/app.ts'
import { createJob, listJobs, openDb } from '../server/db.ts'
import { amountCents, parseHundredths, type Job } from '../shared/money.ts'

const acme = { code: 'ACME', name: 'Acme', description: 'Support', rateCents: 3000 }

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
  assert.deepEqual(november.entry, { hours: 4250, rateCents: 3000, checked: false })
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
