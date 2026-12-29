import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { MAX_USERS, networkOf, parseEmail } from '../server/auth.ts'
import { ANN, BOB, db, ORIGIN, setup } from './helpers.ts'

const acme = { code: 'ACME', name: 'Acme', description: '', rateCents: 3000, sessionLength: null }
const december = { hours: 100, rateCents: 3000, deductions: [] }
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

const DATA_ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/months/2026-12'],
  ['POST', '/api/jobs', acme],
  ['PUT', '/api/jobs/1', { ...acme, name: 'Taken over' }],
  ['PUT', '/api/jobs/1/archived', { archived: true }],
  ['PUT', '/api/jobs/1/months/2026-12', { ...december, hours: 999 }],
  ['PUT', '/api/jobs/1/months/2026-12/check', { checked: true }],
  ['GET', '/api/jobs/1/months/2026-12/previous'],
  ['PUT', '/api/jobs/1/months/2026-12/previous/deductions', { months: ['2026-11'] }],
  ['DELETE', '/api/jobs/1'],
  ['GET', '/api/account'],
  ['GET', '/api/export'],
  ['DELETE', '/api/account'],
]

test('email addresses are normalized, and invalid ones rejected', () => {
  assert.equal(parseEmail(' Ann@Example.COM '), ANN)
  for (const bad of ['', 'ann', 'ann@example', 'a b@example.com', 'a@b@c.com', 'a@b.com,c@d.com', 'A <a@b.com>', 'a@b.com\nBcc: c@d.com', null, [ANN]]) {
    assert.equal(parseEmail(bad), null, String(bad))
  }
})

test('addresses of one IPv6 network count together', () => {
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7')
  assert.equal(networkOf('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2')
  assert.equal(networkOf('2001:0db8:1:2::9'), '2001:db8:1:2')
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0')
  assert.equal(networkOf('::1'), '0:0:0:0')
})

test('every data route needs a session', async () => {
  const { send, as } = await setup()
  const ann = await as(ANN)
  await ann.send('POST', '/api/jobs', acme)
  await ann.send('PUT', '/api/jobs/1/months/2026-12', december)
  for (const cookie of [undefined, '__Host-session=', '__Host-session=made-up', ann.cookie.replace('__Host-', '')]) {
    for (const [method, path, body] of DATA_ROUTES) {
      assert.equal((await send(method, path, body, { cookie })).status, 401, `${method} ${path} with ${cookie}`)
    }
  }
  assert.equal((await ann.jobs('2026-12'))[0].entry?.hours, 100)
})

test("one user cannot see or change another user's data", async () => {
  const { as } = await setup()
  const ann = await as(ANN)
  const bob = await as(BOB)
  await ann.send('POST', '/api/jobs', acme)
  await ann.send('PUT', '/api/jobs/1/months/2026-11', { ...december, deductions: [{ name: 'Rent', priceCents: 1, hourly: false, vat: 0 }] })
  await ann.send('PUT', '/api/jobs/1/months/2026-12', december)
  await ann.send('POST', '/api/jobs', { ...acme, code: 'EMPTY' })
  const before = [await ann.jobs('2026-11'), await ann.jobs('2026-12')]

  assert.deepEqual(await bob.jobs('2026-12'), [])
  for (const [method, path, body] of DATA_ROUTES.filter(([, path]) => path.startsWith('/api/jobs/'))) {
    assert.equal((await bob.send(method, path, body)).status, 404, `${method} ${path}`)
  }
  assert.equal((await bob.send('DELETE', '/api/jobs/2')).status, 404) // Without saved months, so nothing else protects it.
  assert.equal((await bob.send('POST', '/api/jobs', { ...acme, user_id: 1, userId: 1 })).status, 201) // The same ID, in his own list.
  assert.equal((await bob.jobs('2026-12')).length, 1)
  assert.deepEqual([await ann.jobs('2026-11'), await ann.jobs('2026-12')], before)
})

test('deleting an account removes only its own data', async () => {
  const { as } = await setup()
  const ann = await as(ANN)
  const annsPhone = await as(ANN)
  const bob = await as(BOB)
  for (const user of [ann, bob]) await user.send('POST', '/api/jobs', acme)
  await ann.send('PUT', '/api/jobs/1/months/2026-12', december)
  await bob.send('PUT', '/api/jobs/2/months/2026-12', december)

  assert.equal((await ann.send('DELETE', '/api/account')).status, 204)
  for (const device of [ann, annsPhone]) assert.equal((await device.send('GET', '/api/account')).status, 401)
  assert.equal((await bob.jobs('2026-12'))[0].entry?.hours, 100)
  for (const table of ['users', 'sessions', 'jobs', 'months']) assert.equal(await count(table), 1, table)
  assert.deepEqual(await (await as(ANN)).jobs('2026-12'), [])
})

test('signing in sets a protected cookie, and signing out ends the session', async () => {
  const { send, sent, as } = await setup()
  await send('POST', '/api/auth/code', { email: ' ANN@example.com' })
  assert.equal(sent[0].email, ANN)
  assert.match(sent[0].code, /^\d{6}$/)
  const response = await send('POST', '/api/auth/session', { email: ANN, code: ` ${sent[0].code.slice(0, 3)} ${sent[0].code.slice(3)}` })
  assert.deepEqual(await response.json(), { email: ANN })
  const [cookie] = response.headers.getSetCookie()
  assert.match(cookie, /^__Host-session=[\w-]{43};/)
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(cookie.includes(flag), flag)

  const phone = await as(ANN)
  assert.equal(await count('users'), 1)
  assert.equal((await phone.send('DELETE', '/api/auth/session')).status, 204)
  assert.equal((await phone.send('GET', '/api/account')).status, 401)
  assert.equal((await send('GET', '/api/account', undefined, { cookie: cookie.split(';')[0] })).status, 200) // The other device.
})

test('a code works once, for its own address, and only the newest one', async () => {
  const { send, sent } = await setup()
  const request = (email: string) => send('POST', '/api/auth/code', { email })
  const signIn = async (email: string, code: string) => (await send('POST', '/api/auth/session', { email, code })).status
  await request(ANN)
  await request(ANN)
  await request(BOB)
  const [old, current] = sent.map(({ code }) => code)
  if (old !== current) assert.equal(await signIn(ANN, old), 400)
  assert.equal(await signIn('carol@example.com', current), 400)
  assert.equal(await signIn(ANN, current), 200)
  assert.equal(await signIn(ANN, current), 400)
})

test('a code stops working after three wrong attempts, even simultaneous ones', async () => {
  const { send, sent } = await setup()
  await send('POST', '/api/auth/code', { email: ANN })
  const { code } = sent[0]
  const attempt = async (code: string) => (await send('POST', '/api/auth/session', { email: ANN, code })).status
  await Promise.all([1, 2, 3].map(() => attempt(wrongCode(code))))
  assert.equal(await attempt(code), 400)
  await send('POST', '/api/auth/code', { email: ANN })
  assert.equal(await attempt(sent[1].code), 200)
})

test('codes and sessions expire, and expired rows are removed', async () => {
  const { send, sent, as } = await setup()
  const ann = await as(ANN)
  await send('POST', '/api/auth/code', { email: ANN })
  const start = Date.now()
  mock.timers.enable({ apis: ['Date'], now: start + 11 * 60_000 })
  try {
    assert.equal((await send('POST', '/api/auth/session', { email: ANN, code: sent[1].code })).status, 400)
    assert.equal((await ann.send('GET', '/api/account')).status, 200)
    mock.timers.setTime(start + 31 * 24 * 60 * 60_000)
    assert.equal((await ann.send('GET', '/api/account')).status, 401)
    await send('POST', '/api/auth/code', { email: BOB })
    assert.equal(await count('sessions'), 0)
    assert.equal(await count('sign_in_codes'), 1)
    assert.equal(await count('rate_limits'), 2)
  } finally {
    mock.timers.reset()
  }
})

/** Fills places until only the given number is free. */
async function leavePlaces(free: number) {
  const { count: used } = (await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>())!
  const rows = Array.from({ length: MAX_USERS - used - free }, (_, i) => `filler-${i}`)
  await db.prepare(`INSERT INTO users (email_hash, email, created_at) SELECT value, 'filler', 0 FROM json_each(?)`).bind(JSON.stringify(rows)).run()
}

test('when every place is taken, only people with an account get a code, and nobody else can tell', async () => {
  const { send, sent, as } = await setup()
  const form = async () => (await send('GET', '/api/auth/form')).json()
  const ann = await as(ANN)
  await leavePlaces(1)
  assert.deepEqual(await form(), { siteKey: null, full: false })
  await as(BOB)
  assert.equal(await count('users'), MAX_USERS)
  assert.deepEqual(await form(), { siteKey: null, full: true })

  sent.length = 0
  for (const email of [ANN, 'carol@example.com']) {
    const answer = await send('POST', '/api/auth/code', { email })
    assert.equal(answer.status, 200)
    assert.deepEqual(await answer.json(), { full: true })
  }
  assert.deepEqual(sent.map(({ email }) => email), [ANN])
  await as(ANN)
  assert.equal(await count('users'), MAX_USERS)

  await ann.send('DELETE', '/api/account')
  await as('carol@example.com') // The free place goes to the next person.
  assert.equal(await count('users'), MAX_USERS)
})

test('simultaneous sign-ups cannot go over the limit', async () => {
  const { send, sent } = await setup()
  const emails = [1, 2, 3, 4].map((i) => `user${i}@example.com`)
  for (const email of emails) await send('POST', '/api/auth/code', { email })
  await leavePlaces(2)
  const answers = await Promise.all(sent.map((code) => send('POST', '/api/auth/session', code)))
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 200, 403, 403])
  assert.equal(await count('users'), MAX_USERS)
  assert.equal(await count('sessions'), 2)
  for (const answer of answers) assert.equal(answer.headers.getSetCookie().length, answer.status === 200 ? 1 : 0)
})

test('without passing the bot check no code is made, and the address is not counted', async () => {
  const checked: unknown[] = []
  const { send, sent } = await setup({ TURNSTILE_SITE_KEY: 'site-key' }, {
    checkBot: async (_, token, hostname) => {
      checked.push([token, hostname])
      return token === 'good'
    },
  })
  assert.deepEqual(await (await send('GET', '/api/auth/form')).json(), { siteKey: 'site-key', full: false })
  const request = async (botToken?: string, ip = '203.0.113.1') =>
    (await send('POST', '/api/auth/code', { email: ANN, botToken }, { 'cf-connecting-ip': ip })).status
  for (let i = 0; i < 12; i++) assert.equal(await request(i ? 'bad' : undefined), 403)
  assert.equal(sent.length, 0)
  assert.equal(await count('sign_in_codes'), 0)
  assert.equal(await request('good'), 200)
  assert.equal(sent.length, 1)
  assert.deepEqual([checked[0], checked.at(-1)], [[undefined, 'time.example'], ['good', 'time.example']])
})

test('requests are limited per address and per network', async () => {
  const { send, sent } = await setup()
  const request = async (email: string, ip: string) =>
    (await send('POST', '/api/auth/code', { email }, { 'cf-connecting-ip': ip })).status
  for (let i = 0; i < 10; i++) assert.equal(await request(ANN, `203.0.113.${i}`), 200)
  assert.equal(await request(ANN, '203.0.113.99'), 429)
  assert.equal(sent.length, 10)
  for (let i = 0; i < 20; i++) assert.equal(await request(`user${i}@example.com`, `2001:db8::${i}`), 200)
  assert.equal(await request(BOB, '2001:db8::ffff'), 429)
  assert.equal(await request(BOB, '2001:db8:0:1::1'), 200)

  const guess = async () =>
    (await send('POST', '/api/auth/session', { email: BOB, code: '000000' }, { 'cf-connecting-ip': '198.51.100.1' })).status
  for (let i = 0; i < 30; i++) assert.equal(await guess(), 400)
  assert.equal(await guess(), 429)
})

test('the database never holds a code, a session token or a counted address', async () => {
  const { send, sent, signIn } = await setup()
  const token = (await signIn(ANN)).split('=')[1]
  await send('POST', '/api/auth/code', { email: BOB }, { 'cf-connecting-ip': '203.0.113.7' })
  const stored = JSON.stringify(
    await Promise.all(['sessions', 'sign_in_codes', 'rate_limits'].map((table) => db.prepare(`SELECT * FROM ${table}`).all().then((r) => r.results))),
  )
  for (const value of [token, sent[1].code + '"', BOB, ANN, '203.0.113.7']) assert.ok(!stored.includes(value), value)
})

test('failures are logged without addresses, and without the secrets nobody can sign in', async () => {
  const log = mock.method(console, 'error', () => {})
  try {
    const { send } = await setup({}, {
      sendCode: async () => {
        throw new Error(`Mailtrap rejected the email: ${ANN} is blocked`)
      },
    })
    assert.equal((await send('POST', '/api/auth/code', { email: ANN })).status, 200)
    assert.deepEqual(log.mock.calls[0].arguments, ['Code not sent: Mailtrap rejected the email: [address] is blocked'])

    for (const secret of [undefined, 'short']) {
      const { send } = await setup({ AUTH_SECRET: secret })
      assert.equal((await send('POST', '/api/auth/code', { email: ANN })).status, 500)
      assert.equal((await send('GET', '/api/account', undefined, { cookie: '__Host-session=x' })).status, 500)
    }
    for (const key of [undefined, '', 'short', btoa('x'.repeat(31))]) {
      await assert.rejects((await setup({ DATA_KEY: key })).as(ANN), /500/)
      assert.equal(await count('users'), 0)
    }
  } finally {
    log.mock.restore()
  }
})

test('writes must be JSON and come from the app itself', async () => {
  const { send, as } = await setup()
  const ann = await as(ANN)
  for (const origin of [undefined, 'null', 'https://evil.example', 'https://tickmypay.example', ORIGIN.replace('https', 'http')]) {
    for (const [method, path, body] of DATA_ROUTES.filter(([method]) => method !== 'GET')) {
      assert.equal((await ann.send(method, path, body, { origin })).status, 403, `${method} ${path} from ${origin}`)
    }
    assert.equal((await send('POST', '/api/auth/code', { email: ANN }, { origin })).status, 403)
    assert.equal((await ann.send('DELETE', '/api/auth/session', undefined, { origin })).status, 403)
  }
  assert.equal((await ann.send('POST', '/api/jobs', acme, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await ann.send('POST', '/api/jobs', '{')).status, 400)
  assert.equal((await ann.send('GET', '/api/unknown')).status, 404)
})

test('answers are never cached, and cannot be shown in a frame', async () => {
  const { headers } = await (await (await setup()).as(ANN)).send('GET', '/api/months/2026-12')
  assert.equal(headers.get('cache-control'), 'no-store')
  assert.equal(headers.get('x-frame-options'), 'DENY')
  assert.match(headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
  assert.match(headers.get('strict-transport-security') ?? '', /max-age=31536000/)
})
