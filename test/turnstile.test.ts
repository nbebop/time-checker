import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TURNSTILE_VERIFY_URL, verifyToken } from '../server/turnstile.ts'

const check = { secretKey: 'secret', token: 'token', hostname: 'time.example', action: 'sign-in' }
const passed = { success: true, 'error-codes': [], hostname: 'time.example', action: 'sign-in' }

function answer(body: unknown, status = 200) {
  const calls: [string, unknown][] = []
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push([url, JSON.parse(init.body as string)])
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  }
  return { calls, fetchFn: fetchFn as typeof fetch }
}

test('a token only counts for its own website and form', async () => {
  const { calls, fetchFn } = answer(passed)
  assert.equal(await verifyToken(check, fetchFn), true)
  assert.deepEqual(calls, [[TURNSTILE_VERIFY_URL, { secret: 'secret', response: 'token' }]])
  for (const other of [{ hostname: 'evil.example' }, { action: 'other' }, { hostname: undefined }, { action: undefined }]) {
    assert.equal(await verifyToken(check, answer({ ...passed, ...other }).fetchFn), false)
  }
})

test('missing, wrong and used tokens are rejected', async () => {
  for (const token of [undefined, null, '', 5, 'x'.repeat(2049)]) {
    const { calls, fetchFn } = answer(passed)
    assert.equal(await verifyToken({ ...check, token }, fetchFn), false)
    assert.equal(calls.length, 0)
  }
  for (const code of ['invalid-input-response', 'timeout-or-duplicate']) {
    assert.equal(await verifyToken(check, answer({ success: false, 'error-codes': [code] }).fetchFn), false)
  }
})

test('a check that does not work is an error, and never lets anyone in', async () => {
  await assert.rejects(verifyToken({ ...check, secretKey: '' }, answer(passed).fetchFn), /TURNSTILE_SECRET_KEY is missing/)
  await assert.rejects(verifyToken(check, answer({ success: false, 'error-codes': ['invalid-input-secret'] }).fetchFn), /invalid-input-secret/)
  await assert.rejects(verifyToken(check, answer('<html>', 502).fetchFn), /HTTP 502/)
})
