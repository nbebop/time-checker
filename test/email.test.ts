import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAILTRAP_SEND_URL, parseSender, sendEmail, type MailtrapConfig } from '../server/email.ts'

const config: MailtrapConfig = {
  apiToken: 'secret-token-123',
  from: { email: 'noreply@tickmypay.com', name: 'Time Checker' },
}
const message = { to: 'someone@example.com', subject: 'Hello', text: 'Body text 42' }

/** A fetch stub that records the call and answers with the given response. */
function stubFetch(status: number, body: string) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    return new Response(body, { status, headers: { 'content-type': 'application/json' } })
  }
  return { fetchFn: fetchFn as typeof fetch, calls }
}

test('posts the message to the Mailtrap endpoint with a bearer token and JSON body', async () => {
  const { fetchFn, calls } = stubFetch(200, JSON.stringify({ success: true, message_ids: ['abc-1'] }))
  const ids = await sendEmail(config, { ...message, category: 'test' }, fetchFn)

  assert.deepEqual(ids, ['abc-1'])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, MAILTRAP_SEND_URL)
  assert.equal(MAILTRAP_SEND_URL, 'https://send.api.eu.mailtrap.io/api/send')
  assert.equal(calls[0].init.method, 'POST')
  const headers = calls[0].init.headers as Record<string, string>
  assert.equal(headers.Authorization, 'Bearer secret-token-123')
  assert.equal(headers['Content-Type'], 'application/json')
  assert.ok(calls[0].init.signal, 'a timeout signal is set')
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    from: { email: 'noreply@tickmypay.com', name: 'Time Checker' },
    to: [{ email: 'someone@example.com' }],
    subject: 'Hello',
    text: 'Body text 42',
    category: 'test',
  })
})

test('throws on an HTTP error with the API errors, without the token or the body', async () => {
  const { fetchFn } = stubFetch(401, JSON.stringify({ success: false, errors: ['Unauthorized'] }))
  await assert.rejects(sendEmail(config, message, fetchFn), (error: Error) => {
    assert.match(error.message, /HTTP 401/)
    assert.match(error.message, /Unauthorized/)
    assert.ok(!error.message.includes('secret-token-123'))
    assert.ok(!error.message.includes('Body text 42'))
    return true
  })
})

test('redacts the token if the API ever echoes it back', async () => {
  const { fetchFn } = stubFetch(403, JSON.stringify({ errors: 'bad token secret-token-123' }))
  await assert.rejects(sendEmail(config, message, fetchFn), (error: Error) => {
    assert.match(error.message, /bad token \[redacted\]/)
    assert.ok(!error.message.includes('secret-token-123'))
    return true
  })
})

test('handles a non-JSON error body without leaking it', async () => {
  const { fetchFn } = stubFetch(502, '<html>Body text 42 secret-token-123</html>')
  await assert.rejects(sendEmail(config, message, fetchFn), (error: Error) => {
    assert.match(error.message, /HTTP 502/)
    assert.ok(!error.message.includes('Body text 42'))
    assert.ok(!error.message.includes('secret-token-123'))
    return true
  })
})

test('throws when a 200 response does not say success', async () => {
  const { fetchFn } = stubFetch(200, JSON.stringify({ success: false, errors: ['nope'] }))
  await assert.rejects(sendEmail(config, message, fetchFn), /unexpected response/)
})

test('reports a network failure without the token', async () => {
  const fetchFn = async () => {
    throw new TypeError('fetch failed')
  }
  await assert.rejects(sendEmail(config, message, fetchFn as typeof fetch), (error: Error) => {
    assert.equal(error.message, 'Could not reach Mailtrap: fetch failed')
    return true
  })
})

test('gives up after the timeout', async () => {
  const fetchFn = (_url: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
    })
  // AbortSignal.timeout's timer does not keep the event loop alive, so hold it open for this test.
  const keepAlive = setTimeout(() => {}, 1000)
  try {
    await assert.rejects(
      sendEmail({ ...config, timeoutMs: 5 }, message, fetchFn as typeof fetch),
      /did not respond within 5 ms/,
    )
  } finally {
    clearTimeout(keepAlive)
  }
})

test('refuses to send without a token or a valid recipient, and makes no request', async () => {
  const { fetchFn, calls } = stubFetch(200, '{}')
  await assert.rejects(sendEmail({ ...config, apiToken: '' }, message, fetchFn), /token is missing/)
  await assert.rejects(sendEmail(config, { ...message, to: 'nobody' }, fetchFn), /not valid/)
  assert.equal(calls.length, 0)
})

test('parses the sender with and without a display name', () => {
  assert.deepEqual(parseSender('Time Checker <noreply@tickmypay.com>'), {
    name: 'Time Checker',
    email: 'noreply@tickmypay.com',
  })
  assert.deepEqual(parseSender('  <noreply@tickmypay.com> '), { email: 'noreply@tickmypay.com' })
  assert.deepEqual(parseSender('noreply@tickmypay.com'), { email: 'noreply@tickmypay.com' })
  assert.throws(() => parseSender('Time Checker'), /Sender must be an address/)
})
