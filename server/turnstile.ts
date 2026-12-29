/** Checks the token that Cloudflare Turnstile, the bot check on the sign-in form, gave to the browser. */

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const TIMEOUT_MS = 10_000
const MAX_TOKEN_LENGTH = 2048
// The answers that are about this token. Any other error means that the check itself does not work.
const BAD_TOKEN = ['missing-input-response', 'invalid-input-response', 'timeout-or-duplicate']

export type BotCheck = { secretKey: string; token: unknown; hostname: string; action: string }

/** Answers whether the token is valid for this website and form. Throws when that cannot be found out. */
export async function verifyToken({ secretKey, token, hostname, action }: BotCheck, fetchFn: typeof fetch = fetch): Promise<boolean> {
  if (!secretKey) throw new Error('TURNSTILE_SECRET_KEY is missing')
  if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return false
  const response = await fetchFn(TURNSTILE_VERIFY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: secretKey, response: token }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  const result = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (result?.success === true) return result.hostname === hostname && result.action === action
  const errors = Array.isArray(result?.['error-codes']) ? result['error-codes'].map(String) : []
  if (errors.length && errors.every((code) => BAD_TOKEN.includes(code))) return false
  throw new Error(`Turnstile could not check a token (HTTP ${response.status}): ${errors.join(', ') || 'no error details'}`)
}
