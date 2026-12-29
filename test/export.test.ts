import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toCsv, type ExportedJob } from '../shared/export.ts'
import { ANN, BOB, setup } from './helpers.ts'

const lessons = { code: 'GUITAR', name: 'Guitar lessons', description: 'Müllerstraße 12\n"Back door"; ring twice', rateCents: 3500, sessionLength: 75 }
const rent = { name: 'Room rent', priceCents: 5000, hourly: false, vat: 2100 }

test('the export holds everything of the user, and nothing of others', async () => {
  const { as } = await setup()
  const [ann, bob] = [await as(ANN), await as(BOB)]
  await ann.send('POST', '/api/jobs', lessons)
  await ann.send('POST', '/api/jobs', { ...lessons, code: 'EMPTY' })
  await ann.send('PUT', '/api/jobs/1/months/2026-12', { sessions: 400, sessionLength: 75, rateCents: 3500, deductions: [] })
  await ann.send('PUT', '/api/jobs/1/months/2026-11', { hours: 1800, rateCents: 3000, deductions: [rent] })
  await ann.send('PUT', '/api/jobs/1/months/2026-11/check', { checked: true })
  await ann.send('PUT', '/api/jobs/1/archived', { archived: true })

  const jobs = (await (await ann.send('GET', '/api/export')).json()) as ExportedJob[]
  const checkedAt = jobs[0].months[0].checkedAt
  assert.match(checkedAt ?? '', /^\d{4}-\d\d-\d\dT/)
  assert.deepEqual(jobs, [
    {
      ...lessons,
      archived: true,
      months: [
        { month: '2026-11', checkedAt, entry: { hours: 1800, sessions: null, sessionLength: null, rateCents: 3000, deductions: [rent], checked: true } },
        { month: '2026-12', checkedAt: null, entry: { hours: 300, sessions: 400, sessionLength: 75, rateCents: 3500, deductions: [], checked: false } },
      ],
    },
    { ...lessons, code: 'EMPTY', archived: false, months: [] },
  ])
  assert.deepEqual(await (await bob.send('GET', '/api/export')).json(), [])
})

test('the file has one row per month, in the notation of the country', () => {
  const entry = { hours: 1800, sessions: null, sessionLength: null, rateCents: 3000, deductions: [rent, { ...rent, name: 'Fee', hourly: true, vat: 0 }], checked: true }
  const job = { ...lessons, archived: false, months: [{ month: '2026-11', entry, checkedAt: '2026-12-01T09:00:00.000Z' }] }
  const [mark, header, month, empty] = toCsv([{ ...job, description: '' }, { ...job, code: 'EMPTY', description: 'a "b"', months: [] }], false)
    .replace('\uFEFF', '\uFEFF\r\n')
    .split('\r\n')
  assert.equal(mark, '\uFEFF')
  assert.equal(header.split(',').length, 16)
  assert.equal(
    month,
    'GUITAR,Guitar lessons,,no,35.00,0.75,2026-11,18.00,,,30.00,Room rent: 50.00 + 21.00% VAT | Fee: 50.00 per hour,960.50,-420.50,yes,2026-12-01',
  )
  assert.equal(empty, 'EMPTY,Guitar lessons,"a ""b""",no,35.00,0.75,,,,,,,,,,')
  const comma = toCsv([job], true)
  assert.ok(comma.includes(';"Müllerstraße 12\n""Back door""; ring twice";no;35,00;0,75;2026-11;18,00;'))
})
